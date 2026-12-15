// Gree+ cloud connector (Gree / Tosot / Cooper&Hunter… ACs on the Gree+ app). No hardware at the customer:
// the iCOOL Gree+ account logs in to the regional Gree cloud (REST), then every status/command travels over
// the cloud MQTT broker (modules V3.2+) or the legacy TLS gateway (older modules), AES-encrypted with the
// AC's own key. One short connection per request, so it runs inside a Vercel function.
// Protocol: reverse-engineered by github.com/davo22/homeassistant-gree-cloud (greeclimate-davo22).
// One Gree+ account per system (station): linked from the system page, stored in Supabase with the password
// AES-GCM encrypted under DB_SECRET. The env account (GREE_USER/GREE_PASS[/GREE_REGION]) belongs to the system
// OWNER_STATION only (AMN Solar).
import crypto from "node:crypto";
import tls from "node:tls";
import net from "node:net";
import mqtt from "mqtt";
import { rpc } from "./db.js";

export const REGIONS = {
  "Middle East": ["https://megrih.gree.com", "mqtt-me.gree.com"],
  Europe: ["https://eugrih.gree.com", "mqtt-eu.gree.com"],
  "East South Asia": ["https://hkgrih.gree.com", "mqtt-hk.gree.com"],
  India: ["https://ingrih.gree.com", "mqtt-in.gree.com"],
  "North American": ["https://nagrih.gree.com", "mqtt-na.gree.com"],
  "South American": ["https://sagrih.gree.com", "mqtt-sa.gree.com"],
  Australia: ["https://augrih.gree.com", "mqtt-au.gree.com"],
  Russia: ["https://rugrih.gree.com", "mqtt-ru.gree.com"],
  "China Mainland": ["https://grih.gree.com", "mqtt.gree.com"],
};
const APP_ID = "4920681951525131286", APP_HASH = "0fa513124aa97781d1f3f40d61ca1a89";
const API_KEY = Buffer.from("#G$&^jgfujy6ujxt");
const GCM_NONCE = Buffer.from([0x54, 0x40, 0x78, 0x44, 0x49, 0x67, 0x5a, 0x51, 0x6c, 0x5e, 0x63, 0x13]);
const GCM_AAD = Buffer.from("qualcomm-test");
const MQTT_PORT = 1984;

const md5 = (s) => crypto.createHash("md5").update(s, "utf8").digest("hex");
export class GreeError extends Error {}

// ---------- ciphers ----------
function ecbEnc(key, text) { const c = crypto.createCipheriv("aes-128-ecb", key, null); return Buffer.concat([c.update(text, "utf8"), c.final()]).toString("base64"); }
function ecbDecRaw(key, b64) { const d = crypto.createDecipheriv("aes-128-ecb", key, null); d.setAutoPadding(false); return Buffer.concat([d.update(Buffer.from(b64, "base64")), d.final()]).toString("utf8"); }
const cut = (s) => s.slice(0, s.lastIndexOf("}") + 1);
export const packEnc = (key, obj) => ecbEnc(Buffer.from(key), JSON.stringify(obj));
export function packDec(key, b64, tag) {
  if (tag) { // AES-128-GCM pack (some newer modules)
    const d = crypto.createDecipheriv("aes-128-gcm", Buffer.from(key), GCM_NONCE); d.setAAD(GCM_AAD); d.setAuthTag(Buffer.from(tag, "base64"));
    return JSON.parse(cut(Buffer.concat([d.update(Buffer.from(b64, "base64")), d.final()]).toString("utf8")));
  }
  return JSON.parse(cut(ecbDecRaw(Buffer.from(key), b64)));
}

// ---------- REST (account, homes, devices) ----------
function body(payload, hashProps) {
  const now = new Date(), t = now.toISOString().slice(0, 19).replace("T", " "), r = Math.floor(now.getTime() / 1000);
  const props = hashProps.map((p) => (Array.isArray(payload[p]) ? payload[p].join("_") : String(payload[p])));
  return { api: { appId: APP_ID, r, t, vc: md5(`${APP_ID}_${APP_HASH}_${t}_${r}`) }, datVc: md5(`${APP_HASH}_${props.join("_")}`), ...payload };
}
async function call(base, path, payload, hashProps) {
  const enc = ecbEnc(API_KEY, JSON.stringify(body(payload, hashProps)));
  const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", Gaen1: "5ac2bdf935bcca70", Charset: "utf-8" }, body: enc, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new GreeError(`Gree ${path}: HTTP ${r.status}`);
  const j = await r.json();
  if (!j.enRes) throw new GreeError(`Gree ${path}: ${JSON.stringify(j).slice(0, 150)}`);
  return JSON.parse(cut(ecbDecRaw(API_KEY, j.enRes)));
}
async function loginAt(region, user, pass) {
  const t = new Date().toISOString().slice(0, 19).replace("T", " ");
  const psw = md5(md5(md5(pass) + pass) + t);
  const d = await call(REGIONS[region][0], "/App/UserLoginV2", { psw, t, user }, ["user", "psw", "t"]);
  if (d.r && d.r !== 200) throw new GreeError(`دخول Gree+ (${region}) فشل: ${d.msg || d.r}`);
  const uid = d.uid ?? d.data?.uid, token = d.token ?? d.data?.token;
  if (!uid || !token) throw new GreeError(`دخول Gree+ (${region}): رد غير متوقع`);
  return { region, uid, token, at: Date.now() };
}
// ---------- per-system accounts ----------
const vkey = () => crypto.createHash("sha256").update("gree-acct:" + (process.env.DB_SECRET || "")).digest();
function seal(text) { const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", vkey(), iv); const e = Buffer.concat([c.update(text, "utf8"), c.final()]); return [iv, c.getAuthTag(), e].map((b) => b.toString("base64")).join("."); }
function unseal(s) { const [iv, tag, e] = s.split(".").map((x) => Buffer.from(x, "base64")); const d = crypto.createDecipheriv("aes-256-gcm", vkey(), iv); d.setAuthTag(tag); return Buffer.concat([d.update(e), d.final()]).toString("utf8"); }
const envStation = () => String(process.env.OWNER_STATION || process.env.GREE_STATION || "");
const sidOf = (sid) => { const v = String(sid ?? "").trim(); if (!/^\d+$/.test(v)) throw new GreeError("رقم النظام مطلوب"); return v; };
// The account linked to a system: { user, pass, region?, source: "env"|"linked" } or null.
export async function account(sid) {
  sid = sidOf(sid);
  const a = await rpc("get_setting", { k: `gree_acct:${sid}` }).catch(() => null);
  if (a?.user && a.pass) return { user: a.user, pass: unseal(a.pass), region: a.region || null, source: "linked", linkedAt: a.linkedAt };
  if (sid === envStation() && process.env.GREE_USER && process.env.GREE_PASS) return { user: process.env.GREE_USER, pass: process.env.GREE_PASS, region: process.env.GREE_REGION || null, source: "env" };
  return null;
}
export const hasAccount = async (sid) => !!(await account(sid).catch(() => null));
async function loginAny(user, pass, wanted) {
  const order = wanted && REGIONS[wanted] ? [wanted] : ["Middle East", "Europe", ...Object.keys(REGIONS).filter((k) => k !== "Middle East" && k !== "Europe")];
  let last;
  for (const region of order) { try { return await loginAt(region, user, pass); } catch (e) { last = e; } }
  throw last;
}
// Link a Gree+ account to a system: the login is tested first, nothing is saved if it fails.
export async function link(sid, user, pass, region) {
  sid = sidOf(sid); user = String(user || "").trim(); pass = String(pass || "");
  if (!user || !pass) throw new GreeError("الإيميل وكلمة السر مطلوبان");
  const s = await loginAny(user, pass, REGIONS[region] ? region : null);
  await rpc("set_setting", { k: `gree_acct:${sid}`, v: { user, pass: seal(pass), region: s.region, linkedAt: new Date().toISOString() } });
  await rpc("set_setting", { k: `gree:${sid}`, v: { ...s, user } }).catch(() => {});
  await rpc("set_setting", { k: `gree_devs:${sid}`, v: {} }).catch(() => {});
  mem.delete(sid);
  return { region: s.region };
}
export async function unlink(sid) {
  sid = sidOf(sid);
  for (const k of [`gree_acct:${sid}`, `gree:${sid}`, `gree_devs:${sid}`]) await rpc("set_setting", { k, v: {} }).catch(() => {});
  mem.delete(sid);
}
// Session per system, cached in settings ("gree:<sid>"); refreshed every 12 h or after a failure.
// Gree keeps one token per account (a new login cancels the previous one), so logins are single-flight:
// parallel requests of the same system share one login.
const mem = new Map(), inflight = new Map();
export async function session(sid, force = false) {
  sid = sidOf(sid);
  const acct = await account(sid);
  if (!acct) { const e = new GreeError("لا يوجد حساب Gree+ مربوط بهذا النظام"); e.code = "CONFIG"; throw e; }
  const m = mem.get(sid);
  if (!force && m && m.user === acct.user && Date.now() - m.at < 12 * 3600e3) return m;
  if (inflight.has(sid)) return inflight.get(sid);
  const p = (async () => {
    const saved = force ? null : await rpc("get_setting", { k: `gree:${sid}` }).catch(() => null);
    if (saved?.token && saved.user === acct.user && Date.now() - saved.at < 12 * 3600e3) { const v = { ...saved, sid }; mem.set(sid, v); return v; }
    const v = { ...(await loginAny(acct.user, acct.pass, acct.region || saved?.region)), user: acct.user, sid };
    mem.set(sid, v); await rpc("set_setting", { k: `gree:${sid}`, v }).catch(() => {});
    return v;
  })().finally(() => inflight.delete(sid));
  inflight.set(sid, p);
  return p;
}
const tokenErr = (d) => d.r && d.r !== 200 && /token|login|401|402/i.test(`${d.msg} ${d.r}`);
async function authed(s, path, extra, props) {
  let d = await call(REGIONS[s.region][0], path, { token: s.token, uid: s.uid, ...extra }, props);
  if (tokenErr(d)) {
    // another request may already have logged in again: use its token, otherwise log in once
    const cur = mem.get(s.sid);
    const n = cur && cur.token !== s.token ? cur : await session(s.sid, true);
    Object.assign(s, n);
    d = await call(REGIONS[s.region][0], path, { token: s.token, uid: s.uid, ...extra }, props);
  }
  if (d.r && d.r !== 200) throw new GreeError(`Gree ${path}: ${d.msg || d.r}`);
  return d;
}
const verNum = (v) => { const m = String(v || "").match(/(\d+)\.(\d+)/); return m ? +m[1] + +m[2] / 100 : null; };

// All ACs on the system's account. Module records that other units name as parent are dropped.
export async function devices(sid) {
  const s = await session(sid);
  const homes = (await authed(s, "/App/GetHomes", {}, ["token", "uid"])).home || [];
  const all = [];
  for (const h of homes) {
    const d = await authed(s, "/App/GetDevsInRoomsOfHomeV2", { homeId: h.id }, ["token", "uid", "homeId"]);
    for (const room of d.rooms || []) for (const x of room.devs || []) all.push({
      mac: String(x.mac).trim(), name: String(x.name || x.mac).trim(), key: String(x.key).trim(), home: String(h.name || "").trim(), room: String(room.name || "").trim(),
      model: x.model || "", ver: x.ver || "", online: x.online === undefined ? true : !!Number(x.online), pmac: String(x.pmac || "").trim() || null, mid: x.mid ?? null,
    });
  }
  const parents = new Set(all.map((x) => x.pmac).filter(Boolean));
  const out = all.filter((x) => !parents.has(x.mac));
  for (const x of out) x.mqtt = (verNum(x.ver) ?? 99) >= 3.02;
  await rpc("set_setting", { k: `gree_devs:${s.sid}`, v: { at: Date.now(), region: s.region, list: out } }).catch(() => {});
  return out;
}
async function device(sid, mac) {
  const c = await rpc("get_setting", { k: `gree_devs:${sidOf(sid)}` }).catch(() => null);
  let d = c?.list?.find((x) => x.mac === mac);
  if (!d || Date.now() - (c.at || 0) > 7 * 86400e3) d = (await devices(sid)).find((x) => x.mac === mac);
  if (!d) throw new GreeError(`مكيف Gree ${mac} غير موجود على حساب هذا النظام`);
  return d;
}
const parentOf = (d) => d.pmac || (d.mac.length > 12 && d.mac.endsWith("00") ? d.mac.slice(0, -2) : d.mac);

// ---------- transport ----------
// MQTT: connect, subscribe to the module topics, publish each request and wait for its reply, disconnect.
async function mqttRequests(s, d, commands, timeoutMs = 10000) {
  const parent = parentOf(d);
  const client = mqtt.connect(`mqtts://${REGIONS[s.region][1]}:${MQTT_PORT}`, {
    username: String(s.uid), password: s.token, clientId: "app_" + crypto.randomBytes(8).toString("hex"),
    protocolVersion: 4, clean: true, keepalive: 30, reconnectPeriod: 0, connectTimeout: 15000, rejectUnauthorized: false,
  });
  let waiter = null;
  client.on("message", (topic, buf) => {
    if (!waiter || topic.startsWith("connect/")) return;
    let m; try { m = JSON.parse(buf.toString()); } catch { return; }
    let pack = null;
    if (m.pack) { try { pack = packDec(d.key, m.pack, m.tag); } catch { return; } }
    if (pack && pack.mac && pack.mac !== d.mac && pack.mac !== parent && pack.cid !== d.mac) return; // reply for a sibling head
    if (topic.startsWith("response/") || pack) waiter(pack);
  });
  try {
    await new Promise((ok, no) => { client.once("connect", ok); client.once("error", no); setTimeout(() => no(new GreeError("Gree MQTT: انتهت مهلة الاتصال")), 16000); });
    await client.subscribeAsync([`response/${parent}/#`, `status/${parent}/#`], { qos: 1 });
    const out = [];
    for (const cmd of commands) {
      const reply = new Promise((ok) => { waiter = ok; setTimeout(() => ok(undefined), timeoutMs); });
      await client.publishAsync(`request/${parent}`, JSON.stringify({ cid: String(1e9 + Math.floor(Math.random() * 9e9)), i: 0, pack: packEnc(d.key, cmd), t: "pack", tcid: d.mac, uid: s.uid }), { qos: 1 });
      out.push(await reply); waiter = null;
    }
    return out;
  } finally { client.end(true); }
}
// Legacy gateway (modules older than V3.2): ask which gateway holds the AC, then one TLS line per request.
// As the Gree+ app does: status packs name the unit ("mac"), commands to a standalone module are bare;
// one request at a time with a short pause. A request that goes unanswered yields undefined.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function gatewayLine(host, port, ssl, line, timeoutMs) {
  return new Promise((ok) => {
    let done = false, buf = "";
    const end = (v) => { if (done) return; done = true; clearTimeout(t); try { sock.destroy(); } catch {} ok(v); };
    const sock = ssl ? tls.connect({ host, port, rejectUnauthorized: false }, () => sock.write(line)) : net.connect({ host, port }, () => sock.write(line));
    const t = setTimeout(() => end(undefined), timeoutMs);
    sock.setEncoding("utf8");
    sock.on("data", (c) => { buf += c; const n = buf.indexOf("\n"); if (n >= 0) end(buf.slice(0, n)); });
    sock.on("error", () => end(undefined));
    sock.on("close", () => end(buf.trim() || undefined));
  });
}
async function gatewayRequests(s, d, commands, timeoutMs = 8000) {
  const parent = parentOf(d);
  const on = await authed(s, "/App/QueryOnline", { macs: [parent] }, ["token", "uid", "macs"]);
  const e = (on.online || []).find((x) => x.mac === parent);
  if (!e?.svr) throw new GreeError(`${d.name}: المكيف غير متصل بسحابة Gree الآن`);
  const i = e.svr.lastIndexOf(":"), host = e.svr.slice(0, i), port = +e.svr.slice(i + 1), ssl = !!e.isSSL && e.isSSL !== "0";
  const out = [];
  out.gw = { svr: e.svr, ssl };
  for (const [n, cmd] of commands.entries()) {
    if (n) await sleep(500);
    const pack = cmd.t === "status" || d.pmac ? { ...cmd, mac: d.mac } : cmd;
    const raw = await gatewayLine(host, port, ssl, JSON.stringify({ cid: "app", i: 0, pack: packEnc(d.key, pack), t: "pack", tcid: d.mac, uid: s.uid }) + "\n", timeoutMs);
    if (!raw) { out.push(undefined); continue; }
    let m; try { m = JSON.parse(raw); } catch { out.push({ t: "bad", raw: raw.slice(0, 200) }); continue; }
    let p; try { p = m.pack ? packDec(d.key, m.pack) : m; } catch { p = { t: "undecryptable" }; }
    if (p?.r === 404 && /not online/i.test(p.msg || "")) throw new GreeError(`${d.name}: البوابة تقول المكيف غير متصل`);
    out.push(p);
  }
  return out;
}
async function requests(sid, mac, commands) {
  const d = await device(sid, mac), s = await session(sid);
  return { d, replies: await (d.mqtt ? mqttRequests(s, d, commands) : gatewayRequests(s, d, commands)) };
}

// ---------- AC state & control ----------
export const MODES = { 0: "auto", 1: "cool", 2: "dry", 3: "fan", 4: "heat" };
export const MODE_AR = { auto: "أوتو", cool: "تبريد", dry: "تجفيف", fan: "مروحة", heat: "تدفئة" };
const COLS = ["Pow", "Mod", "SetTem", "TemSen", "TemUn", "WdSpd", "Quiet", "Tur", "SvSt", "Lig", "SwUpDn", "SwingLfRig", "SwhSlp", "Blo", "Health", "OutEnvTem", "ElcEn", "DwatSen", "Hum"];
const dat = (p) => (p?.t === "dat" && Array.isArray(p.cols) && Array.isArray(p.dat) ? Object.fromEntries(p.cols.map((c, i) => [c, p.dat[i]])) : null);
const num = (v) => (v === "" || v === null || v === undefined || isNaN(+v) ? null : +v);
export function shape(mac, raw) {
  const room = num(raw.TemSen ?? raw.InTem), out = num(raw.OutEnvTem);
  return {
    mac, on: num(raw.Pow) === 1, mode: MODES[num(raw.Mod)] ?? null, setC: num(raw.SetTem),
    roomC: room === null || room === 0 ? null : room >= 40 ? room - 40 : room, outC: out === null || out === 0 ? null : out >= 40 ? out - 40 : out,
    fan: num(raw.WdSpd), quiet: num(raw.Quiet) === 1, turbo: num(raw.Tur) === 1, eco: num(raw.SvSt) === 1,
    // remote extras (null when not read): light, swing up/down and left/right, sleep, X-FAN (Blo), health
    light: raw.Lig === undefined ? null : num(raw.Lig) === 1, swingV: raw.SwUpDn === undefined ? null : num(raw.SwUpDn) > 0,
    swingH: raw.SwingLfRig === undefined ? null : num(raw.SwingLfRig) > 0, sleep: raw.SwhSlp === undefined ? null : num(raw.SwhSlp) === 1,
    xfan: raw.Blo === undefined ? null : num(raw.Blo) === 1, health: raw.Health === undefined ? null : num(raw.Health) === 1, raw,
  };
}
const PROBE = ["Pow", "Mod", "SetTem", "TemSen", "WdSpd"];
export async function state(sid, mac) {
  const d = await device(sid, mac), s = await session(sid);
  let replies;
  if (d.mqtt) replies = await mqttRequests(s, d, [{ t: "status", cols: COLS }]);
  else { // old modules answer short requests only: the probe first, then the rest in fives
    const rest = COLS.filter((c) => !PROBE.includes(c)), chunks = [PROBE];
    for (let i = 0; i < rest.length; i += 5) chunks.push(rest.slice(i, i + 5));
    replies = await gatewayRequests(s, d, chunks.map((cols) => ({ t: "status", cols })));
  }
  const raw = Object.assign({}, ...replies.map(dat).filter(Boolean));
  if (!dat(replies[0])) throw new GreeError(replies[0] === undefined ? `${d.name}: المكيف لم يرد (غير متصل أو مفصول عن الكهرباء؟)` : `${d.name}: رد غير متوقع: ${JSON.stringify(replies[0]).slice(0, 160)}`);
  return shape(mac, raw);
}
// Quick read (power, mode, setpoint, room temperature, fan) in one short request: for maps and lists.
export async function stateLite(sid, mac) {
  const d = await device(sid, mac), s = await session(sid);
  const EXTRA = [["Tur", "Lig", "SwUpDn", "SwingLfRig", "Quiet"], ["SwhSlp", "Blo", "Health"]]; // what the remote shows
  const r = d.mqtt ? await mqttRequests(s, d, [{ t: "status", cols: [...PROBE, ...EXTRA.flat()] }], 7000)
    : await gatewayRequests(s, d, [PROBE, ...EXTRA].map((cols) => ({ t: "status", cols })), 6000);
  if (!dat(r[0])) throw new GreeError(`${d.name}: لم يرد`);
  const raw = Object.assign({}, ...r.map(dat).filter(Boolean));
  const { raw: _r, ...st } = shape(mac, raw);
  return st;
}
// set({ on, mode: "cool"|"heat"|…, setC, fan: 0..5, quiet, turbo }) — mode first, then temperature, others, power last (Gree order).
export async function set(sid, mac, want) {
  const cmds = [];
  const modeId = want.mode !== undefined ? Number(Object.keys(MODES).find((k) => MODES[k] === want.mode)) : undefined;
  if (modeId !== undefined && !isNaN(modeId)) cmds.push({ opt: ["Mod"], p: [modeId] });
  if (want.setC !== undefined && want.setC !== null) { const c = Math.max(16, Math.min(30, Math.round(+want.setC))); cmds.push({ opt: ["SetTem", "TemUn"], p: [c, 0] }); }
  if (want.fan !== undefined) cmds.push({ opt: ["WdSpd"], p: [Math.max(0, Math.min(5, +want.fan))] });
  if (want.quiet !== undefined) cmds.push({ opt: ["Quiet"], p: [want.quiet ? 1 : 0] });
  if (want.turbo !== undefined) cmds.push({ opt: ["Tur"], p: [want.turbo ? 1 : 0] });
  if (want.light !== undefined) cmds.push({ opt: ["Lig"], p: [want.light ? 1 : 0] });
  if (want.swingV !== undefined) cmds.push({ opt: ["SwUpDn"], p: [want.swingV ? 1 : 0] }); // 1 = full swing, 0 = fixed
  if (want.swingH !== undefined) cmds.push({ opt: ["SwingLfRig"], p: [want.swingH ? 1 : 0] });
  if (want.sleep !== undefined) cmds.push({ opt: ["SwhSlp", "SlpMod"], p: [want.sleep ? 1 : 0, want.sleep ? 1 : 0] });
  if (want.xfan !== undefined) cmds.push({ opt: ["Blo"], p: [want.xfan ? 1 : 0] });
  if (want.health !== undefined) cmds.push({ opt: ["Health"], p: [want.health ? 1 : 0] });
  if (want.on !== undefined) cmds.push({ opt: ["Pow"], p: [want.on ? 1 : 0] });
  if (!cmds.length) throw new GreeError("لا يوجد أمر");
  const { replies } = await requests(sid, mac, cmds.map((c) => ({ t: "cmd", ...c })));
  const bad = replies.find((r) => r && r.r && r.r !== 200);
  if (bad) throw new GreeError(`رفض المكيف الأمر: ${bad.msg || bad.r}`);
  return { sent: cmds.length, acked: replies.filter((r) => r?.t === "res").length };
}
export const setPower = (sid, mac, on) => set(sid, mac, { on });

export async function status(sid) {
  const acct = await account(sid).catch(() => null);
  if (!acct) return { linked: false };
  const ss = await rpc("get_setting", { k: `gree:${sidOf(sid)}` }).catch(() => null);
  const c = await rpc("get_setting", { k: `gree_devs:${sidOf(sid)}` }).catch(() => null);
  return { linked: true, source: acct.source, user: acct.user, region: ss?.region || acct.region || null, devices: c?.list?.length ?? null };
}
// Diagnosis: raw replies to the short status request (no secrets in the output).
export async function probe(sid, mac) {
  const d = await device(sid, mac), s = await session(sid);
  const replies = d.mqtt ? await mqttRequests(s, d, [{ t: "status", cols: PROBE }]) : await gatewayRequests(s, d, [{ t: "status", cols: PROBE }]);
  return { name: d.name, ver: d.ver, transport: d.mqtt ? "mqtt" : "gateway", region: s.region, gateway: replies.gw, replies };
}
