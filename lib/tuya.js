// Smart Life / Tuya Smart connector over the official Tuya Cloud OpenAPI.
// One iCOOL cloud project (iot.tuya.com, "Smart Home" PaaS): TUYA_ACCESS_ID, TUYA_ACCESS_SECRET, TUYA_REGION (eu|us|cn|in|weu|eus).
// Each customer's Smart Life account is linked to that project (Devices → Link Tuya App Account → QR scanned from
// the Smart Life app), then attached to one system here: settings "tuya_acct:<sid>" = { uid, linkedAt }.
// The platform only ever reads/controls the devices of the app account attached to the system.
import crypto from "node:crypto";
import { rpc } from "./db.js";

const HOSTS = { eu: "https://openapi.tuyaeu.com", weu: "https://openapi-weaz.tuyaeu.com", us: "https://openapi.tuyaus.com", eus: "https://openapi-ueaz.tuyaus.com", cn: "https://openapi.tuyacn.com", in: "https://openapi.tuyain.com" };
const ID = () => process.env.TUYA_ACCESS_ID || "", SECRET = () => process.env.TUYA_ACCESS_SECRET || "";
const HOST = () => HOSTS[(process.env.TUYA_REGION || "eu").toLowerCase()] || HOSTS.eu;
export const configured = () => !!(ID() && SECRET());
export class TuyaError extends Error {}
const sha256 = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const hmac = (s) => crypto.createHmac("sha256", SECRET()).update(s, "utf8").digest("hex").toUpperCase();
const validUid = (u) => typeof u === "string" && /^[A-Za-z0-9]{8,64}$/.test(u);
const sidOf = (sid) => { const v = String(sid ?? "").trim(); if (!/^\d+$/.test(v)) throw new TuyaError("رقم النظام مطلوب"); return v; };

function sortedUrl(path, query) {
  const q = Object.entries(query || {}).filter(([, v]) => v !== undefined && v !== null && v !== "").sort(([a], [b]) => a.localeCompare(b));
  return q.length ? `${path}?${q.map(([k, v]) => `${k}=${v}`).join("&")}` : path;
}
async function raw(method, path, { query, body, token } = {}) {
  if (!configured()) { const e = new TuyaError("TUYA_ACCESS_ID / TUYA_ACCESS_SECRET غير مضافة بعد في Vercel"); e.code = "CONFIG"; throw e; }
  const url = sortedUrl(path, query), t = String(Date.now()), nonce = crypto.randomUUID().replace(/-/g, "");
  const b = body === undefined ? "" : JSON.stringify(body);
  const stringToSign = [method, sha256(b), "", url].join("\n");
  const sign = hmac(ID() + (token || "") + t + nonce + stringToSign);
  const headers = { client_id: ID(), sign, t, nonce, sign_method: "HMAC-SHA256", "content-type": "application/json" };
  if (token) headers.access_token = token;
  const r = await fetch(HOST() + url, { method, headers, body: b || undefined, signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  return j;
}
// Project token, cached in memory and settings ("tuya_tok").
let tok = null;
async function token(force = false) {
  if (!force && tok && Date.now() < tok.exp) return tok.at;
  if (!force && !tok) { const s = await rpc("get_setting", { k: "tuya_tok" }).catch(() => null); if (s?.at && Date.now() < s.exp && s.id === ID()) { tok = s; return s.at; } }
  const j = await raw("GET", "/v1.0/token", { query: { grant_type: 1 } });
  if (!j.success) throw new TuyaError(`Tuya: ${j.msg || "فشل الحصول على التوكن"} (${j.code || "?"})`);
  tok = { id: ID(), at: j.result.access_token, exp: Date.now() + (j.result.expire_time - 120) * 1000 };
  await rpc("set_setting", { k: "tuya_tok", v: tok }).catch(() => {});
  return tok.at;
}
async function api(method, path, opts = {}) {
  let j = await raw(method, path, { ...opts, token: await token() });
  if (!j.success && [1010, 1011, 1012].includes(j.code)) j = await raw(method, path, { ...opts, token: await token(true) });
  if (!j.success) throw new TuyaError(`Tuya ${path}: ${j.msg || "خطأ"} (${j.code || "?"})`);
  return j.result;
}

// ---------- project: linked Smart Life accounts ----------
// All devices of the cloud project (every linked app account), grouped by the account (uid) they belong to.
async function projectDevices() {
  const out = []; let last = "";
  for (let p = 0; p < 50; p++) {
    const r = await api("GET", "/v2.0/cloud/thing/device", { query: { page_size: 20, last_id: last || undefined } });
    const list = Array.isArray(r) ? r : r?.list || [];
    out.push(...list);
    if (list.length < 20) break;
    last = list[list.length - 1].id;
  }
  return out;
}
// App accounts linked to the project: the associated-users list when the project offers it, otherwise the
// owners (uid) of the project's devices.
async function associatedUids() {
  try {
    const out = []; let key = "";
    for (let p = 0; p < 20; p++) {
      const r = await api("GET", "/v1.0/iot-01/associated-users/actions/batch-pull", { query: { last_row_key: key || undefined, size: 50 } });
      const list = r?.list || r?.users || [];
      for (const u of list) out.push({ uid: u.uid || u.user_id, name: u.username || u.nick_name || u.mobile || u.email || "" });
      if (!r?.has_more || !list.length) break;
      key = r.last_row_key || "";
    }
    return out.length ? out : null;
  } catch { return null; }
}
export async function linkedAccounts() {
  let accts = await associatedUids();
  const byUid = {};
  if (accts) for (const a of accts) byUid[a.uid] = { uid: a.uid, name: a.name, devices: [] };
  if (accts) {
    for (const a of Object.values(byUid)) { try { a.devices = ((await api("GET", `/v1.0/users/${a.uid}/devices`)) || []).map((d) => d.name); } catch {} }
  } else {
    // the project device list carries no owner: read it from each device's details
    for (const d of await projectDevices()) {
      let uid = d.uid || d.user_id || d.owner_id;
      if (!validUid(uid)) { try { uid = (await api("GET", `/v1.0/devices/${d.id}`))?.uid; } catch {} }
      if (!validUid(uid)) continue;
      (byUid[uid] ||= { uid, name: "", devices: [] }).devices.push(d.name || d.customName || d.id);
    }
  }
  const taken = {};
  const all = (await rpc("get_setting", { k: "tuya_map" }).catch(() => null)) || {};
  for (const [sid, uid] of Object.entries(all)) if (uid) taken[uid] = sid;
  return Object.values(byUid).map((a) => ({ uid: a.uid, name: a.name, count: a.devices.length, sample: a.devices.slice(0, 4), system: taken[a.uid] || null }));
}

// ---------- per-system account ----------
export async function account(sid) {
  const a = await rpc("get_setting", { k: `tuya_acct:${sidOf(sid)}` }).catch(() => null);
  return validUid(a?.uid) ? a : null; // a "?" saved by the old version counts as not linked
}
export const hasAccount = async (sid) => configured() && !!(await account(sid).catch(() => null));
export async function link(sid, uid) {
  sid = sidOf(sid); uid = String(uid || "").trim();
  if (!validUid(uid)) throw new TuyaError("رقم حساب Smart Life غير صالح");
  const accts = await linkedAccounts();
  const a = accts.find((x) => x.uid === uid);
  if (!a) throw new TuyaError("هذا الحساب غير مربوط بمشروع Tuya");
  if (a.system && a.system !== sid) throw new TuyaError(`هذا الحساب مربوط بنظام آخر (${a.system})`);
  await rpc("set_setting", { k: `tuya_acct:${sid}`, v: { uid, linkedAt: new Date().toISOString() } });
  const map = (await rpc("get_setting", { k: "tuya_map" }).catch(() => null)) || {};
  map[sid] = uid; await rpc("set_setting", { k: "tuya_map", v: map });
  return { uid, devices: a.count };
}
export async function unlink(sid) {
  sid = sidOf(sid);
  await rpc("set_setting", { k: `tuya_acct:${sid}`, v: {} });
  const map = (await rpc("get_setting", { k: "tuya_map" }).catch(() => null)) || {};
  delete map[sid]; await rpc("set_setting", { k: "tuya_map", v: map });
}
export async function status(sid) {
  if (!configured()) return { configured: false, linked: false };
  const a = await account(sid).catch(() => null);
  return { configured: true, linked: !!a, uid: a?.uid || null, linkedAt: a?.linkedAt || null };
}

// Devices of the system's Smart Life account, with their switch channels (switch, switch_1…, switch_led…).
const SWITCH = /^(switch(_\d+)?|switch_led(_\d+)?|switch_usb\d*)$/;
export async function devices(sid) {
  const a = await account(sid);
  if (!a) throw new TuyaError("لا يوجد حساب Smart Life مربوط بهذا النظام");
  const list = await api("GET", `/v1.0/users/${a.uid}/devices`);
  return (list || []).map((d) => {
    const st = Array.isArray(d.status) ? d.status : [];
    const ch = st.filter((x) => SWITCH.test(x.code) && typeof x.value === "boolean").map((x) => ({ code: x.code, on: x.value }));
    const pw = st.find((x) => x.code === "cur_power");
    return { id: d.id, name: d.name, online: !!d.online, category: d.category, product: d.product_name || "", channels: ch, powerW: pw ? Number(pw.value) / 10 : null };
  });
}
async function owned(sid, devId) {
  const a = await account(sid);
  if (!a) throw new TuyaError("لا يوجد حساب Smart Life مربوط بهذا النظام");
  const d = await api("GET", `/v1.0/devices/${devId}`);
  if (d.uid && d.uid !== a.uid) throw new TuyaError("هذا الجهاز ليس من حساب هذا النظام");
  return d;
}
export async function setSwitch(sid, devId, on, code = "switch_1") {
  const d = await owned(sid, devId);
  const codes = (d.status || []).map((x) => x.code);
  const c = code && codes.includes(code) ? code : codes.find((x) => SWITCH.test(x)) || code || "switch_1";
  await api("POST", `/v1.0/devices/${devId}/commands`, { body: { commands: [{ code: c, value: !!on }] } });
  return { code: c };
}

// Diagnosis: owner and online state of one device as the cloud reports them.
export async function rawDevice(devId) {
  const d = await api("GET", `/v1.0/devices/${String(devId)}`);
  return { id: d.id, name: d.name, uid: d.uid, owner_id: d.owner_id, online: d.online, category: d.category, product: d.product_name, status: d.status };
}

// ---------- climate sensors (temperature / humidity) ----------
const T_CODES = ["va_temperature", "temp_current", "temp_indoor", "temperature"], H_CODES = ["va_humidity", "humidity_value", "humidity_indoor", "humidity"];
async function scales(devId) {
  const k = `tuya_scale:${devId}`, c = await rpc("get_setting", { k }).catch(() => null);
  if (c && c.at) return c.s || {};
  const s = {};
  try {
    const sp = await api("GET", `/v1.0/devices/${devId}/specifications`);
    for (const x of sp?.status || []) { try { const v = JSON.parse(x.values || "{}"); if (Number.isFinite(v.scale)) s[x.code] = v.scale; } catch {} }
  } catch {}
  await rpc("set_setting", { k, v: { at: new Date().toISOString(), s } }).catch(() => {});
  return s;
}
const scaled = (v, sc, code) => { const n = Number(v); if (!Number.isFinite(n)) return null; const k = sc !== undefined ? sc : (/va_|temp_current/.test(code) && Math.abs(n) > 99 ? 1 : 0); return Math.round((n / 10 ** k) * 10) / 10; };
function readClimate(d, sc) {
  const st = Array.isArray(d.status) ? d.status : [];
  const g = (codes) => { const x = st.find((y) => codes.includes(y.code)); return x ? scaled(x.value, sc[x.code], x.code) : null; };
  const bp = st.find((x) => x.code === "battery_percentage"), bs = st.find((x) => x.code === "battery_state");
  return { temp: g(T_CODES), hum: g(H_CODES), battery: bp ? Number(bp.value) : bs ? String(bs.value) : null };
}
const isClimate = (d) => (Array.isArray(d.status) ? d.status : []).some((x) => T_CODES.includes(x.code) || H_CODES.includes(x.code));
// all temperature/humidity sensors of the account attached to a system
export async function climateDevices(sid) {
  const a = await account(sid); if (!a) return [];
  const list = ((await api("GET", `/v1.0/users/${a.uid}/devices`)) || []).filter(isClimate);
  const out = [];
  for (const d of list) out.push({ id: d.id, name: d.name, online: !!d.online, product: d.product_name || "", ...readClimate(d, await scales(d.id)) });
  return out;
}
// current reading of chosen sensors (any linked account)
export async function climateRead(devIds) {
  const out = {};
  for (const id of devIds) {
    try { const d = await api("GET", `/v1.0/devices/${id}`); out[id] = { online: !!d.online, upd: d.update_time ? Number(d.update_time) * 1000 : null, ...readClimate(d, await scales(id)) }; }
    catch (e) { out[id] = { error: e.message }; }
  }
  return out;
}
