// Dahua DoLynk Developer (open.dolynkcloud.com) Open IoT connector — NVR / VTO.
// Env: DAHUA_ACCESS_KEY, DAHUA_SECRET_KEY, DAHUA_PRODUCT_ID (default 1470482712), DAHUA_HOST (default Frankfurt).
// Signing (from DoLynk "Code Demo"):
//   auth API:     HMAC-SHA512( AK + timestamp + nonce + METHOD [+ "\n" + sha512(body without whitespace)], SK ).toUpperCase()
//   business API: HMAC-SHA512( AK + appAccessToken + timestamp + nonce + METHOD [+ "\n" + sha512(body)], SK ).toUpperCase()
import crypto from "node:crypto";
import { rpc } from "./db.js";

const AK = () => (process.env.DAHUA_ACCESS_KEY || "").trim(), SK = () => (process.env.DAHUA_SECRET_KEY || "").trim();
const PID = () => process.env.DAHUA_PRODUCT_ID || "1470482712";
const HOST = () => (process.env.DAHUA_HOST || "https://open-api-fk.dolynkcloud.com").replace(/\/+$/, "");
export const configured = () => !!(AK() && SK());
export class DahuaError extends Error {}

const sha512 = (s) => crypto.createHash("sha512").update(s, "utf8").digest("hex");
export function signOf({ ak, sk, token, ts, nonce, method, body }) {
  let s = ak + (token || "") + ts + nonce;
  const lines = [method];
  if (body) lines.push(sha512(String(body).replace(/\s+/g, "")));
  s += lines.join("\n");
  return crypto.createHmac("sha512", sk).update(s, "utf8").digest("hex").toUpperCase();
}

async function raw(method, path, { body, token, bodyText } = {}) {
  if (!configured()) { const e = new DahuaError("DAHUA_ACCESS_KEY / DAHUA_SECRET_KEY غير مضافة في Vercel"); e.code = "CONFIG"; throw e; }
  const ts = String(Date.now()), nonce = crypto.randomUUID().replace(/-/g, "");
  const b = bodyText !== undefined ? bodyText : body === undefined ? "" : JSON.stringify(body);
  const headers = {
    "Content-Type": "application/json", Version: "v1", AccessKey: AK(), Timestamp: ts, Nonce: nonce,
    Sign: signOf({ ak: AK(), sk: SK(), token, ts, nonce, method, body: b }),
    "X-TraceId-Header": crypto.randomUUID().replace(/-/g, ""), ProductId: PID(),
  };
  if (token) headers.AppAccessToken = token;
  const r = await fetch(HOST() + path, { method, headers, body: b || undefined, signal: AbortSignal.timeout(15000) });
  const text = await r.text();
  let j; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 300) }; }
  return { http: r.status, ...j };
}

const okCode = (j) => j && (j.code === "200" || j.code === 200 || j.success === true);
const pickToken = (d) => d && (d.appAccessToken || d.accessToken || d.token);

let tok = null;
export async function token(force = false) {
  if (!force && tok && Date.now() < tok.exp) return tok.at;
  if (!force && !tok) {
    const s = await rpc("get_setting", { k: "dahua_tok" }).catch(() => null);
    if (s?.at && Date.now() < s.exp && s.ak === AK()) { tok = s; return s.at; }
  }
  const j = await raw("POST", "/open-api/api-base/auth/getAppAccessToken");
  const at = pickToken(j.data);
  if (!okCode(j) || !at) throw new DahuaError(`DoLynk: ${j.msg || j.message || "فشل الحصول على التوكن"} (${j.code ?? j.http})`);
  const ttl = Number(j.data.validitySeconds || j.data.expireTime || j.data.expiresIn || 7200);
  const exp = ttl > 1e12 ? ttl - 120000 : Date.now() + (ttl > 1e9 ? ttl * 1000 - Date.now() : ttl * 1000) - 120000;
  tok = { ak: AK(), at, exp };
  await rpc("set_setting", { k: "dahua_tok", v: tok }).catch(() => {});
  return at;
}

// Key facts without revealing them: lengths and whether the stored values carried spaces/newlines.
export function keyShape() {
  const a = process.env.DAHUA_ACCESS_KEY || "", s = process.env.DAHUA_SECRET_KEY || "";
  return { akLen: a.trim().length, skLen: s.trim().length, akPadded: a !== a.trim(), skPadded: s !== s.trim(), akDigits: /^\d+$/.test(a.trim()), same: a.trim() === s.trim() };
}
export async function pingVariants() {
  const out = {};
  for (const [name, bt] of [["noBody", ""], ["emptyJson", "{}"]]) {
    const j = await raw("POST", "/open-api/api-base/auth/getAppAccessToken", { bodyText: bt });
    out[name] = { code: j.code ?? j.http, msg: j.msg || j.message || null, ok: okCode(j) };
  }
  return out;
}
// Diagnosis: call the token API and report the shape of the reply, never the token itself.
export async function ping() {
  const j = await raw("POST", "/open-api/api-base/auth/getAppAccessToken");
  const d = j.data && typeof j.data === "object" ? j.data : null;
  return {
    host: HOST(), productId: PID(), http: j.http, code: j.code ?? null, msg: j.msg || j.message || null,
    ok: okCode(j) && !!pickToken(d), dataKeys: d ? Object.keys(d) : null,
    expire: d ? (d.expireTime ?? d.expiresIn ?? null) : null, raw: j.raw || null,
  };
}

// Business call with the cached token; retries once on a token error.
export async function call(method, path, body) {
  let j = await raw(method, path, { body, token: await token() });
  if (!okCode(j) && /token/i.test(String(j.msg || j.message || ""))) j = await raw(method, path, { body, token: await token(true) });
  return j;
}

// Read-only: is this device bound to an account, and does DoLynk know it?
export async function bindInfo(sn) {
  const deviceId = String(sn || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{8,32}$/.test(deviceId)) throw new DahuaError("SN غير صالح");
  const j = await call("POST", "/open-api/api-iot/device/checkDeviceBindInfo", { deviceId });
  return { sn: deviceId, ok: okCode(j), code: j.code ?? j.http, msg: j.msg || null, ...(j.data || {}) };
}

// Device password for addDevice — DoLynk "Method 2": Base64(AES-256-CBC/PKCS7(pwd)),
// key = first 32 chars of UPPER(MD5(UPPER(SK))), IV = "86E2DB6D77B5E9CD".
export function encDevPassword(pwd, sk = SK()) {
  const key = Buffer.from(crypto.createHash("md5").update(sk.toUpperCase(), "utf8").digest("hex").toUpperCase().slice(0, 32), "utf8");
  const c = crypto.createCipheriv("aes-256-cbc", key, Buffer.from("86E2DB6D77B5E9CD", "utf8"));
  return Buffer.concat([c.update(String(pwd), "utf8"), c.final()]).toString("base64");
}

// Devices attached to one system: settings "dahua_devs:<sid>" = [{ sn, cat, name, addedAt }]. Passwords are never stored.
const sidOf = (sid) => { const v = String(sid ?? "").trim(); if (!/^\d+$/.test(v)) throw new DahuaError("رقم النظام مطلوب"); return v; };
async function saved(sid) { const v = await rpc("get_setting", { k: `dahua_devs:${sidOf(sid)}` }).catch(() => null); return Array.isArray(v) ? v : []; }
async function save(sid, list) { await rpc("set_setting", { k: `dahua_devs:${sidOf(sid)}`, v: list }); }

export async function list(sid) {
  const devs = await saved(sid);
  const info = await Promise.all(devs.map((d) => bindInfo(d.sn).catch((e) => ({ error: e.message }))));
  return devs.map((d, i) => ({ ...d, bindStatus: info[i].bindStatus || null, deviceExist: info[i].deviceExist || null, error: info[i].error || null }));
}

export async function add(sid, { sn, cat, name, password, account }) {
  const deviceId = String(sn || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{8,32}$/.test(deviceId)) throw new DahuaError("SN غير صالح");
  if (!password) throw new DahuaError("كلمة سر الجهاز مطلوبة");
  const body = { deviceId, devCode: encDevPassword(password) };
  if (cat) body.categoryCode = String(cat).toUpperCase();
  if (account) body.devAccount = String(account);
  const j = await call("POST", "/open-api/api-iot/device/addDevice", body);
  if (!okCode(j)) throw new DahuaError(`DoLynk رفض الإضافة: ${j.msg || "خطأ"} (${j.code ?? j.http})`);
  const devs = (await saved(sid)).filter((d) => d.sn !== deviceId);
  devs.push({ sn: deviceId, cat: body.categoryCode || null, name: String(name || "").slice(0, 40) || deviceId, addedAt: Date.now() });
  await save(sid, devs);
  return { sn: deviceId, added: true };
}

// Forget it here only (does not delete it from DoLynk).
export async function forget(sid, sn) {
  const s = String(sn || "").toUpperCase();
  await save(sid, (await saved(sid)).filter((d) => d.sn !== s));
  return { sn: s, forgotten: true };
}

// Read-only: devices visible to the Open IoT product (bound or shared).
export async function productDevices() {
  const j = await call("POST", "/open-api/api-iot/device/getDeviceList", { pageNum: 1, pageSize: "50" });
  const list = (j.data?.pageData || []).flatMap((p) => p.deviceList || []);
  return { code: j.code ?? j.http, msg: j.msg || null, devices: list.map((d) => ({ sn: d.deviceId, name: d.deviceName, model: d.deviceModel, status: d.deviceStatus, source: d.source,
    channels: (d.channels || []).map((c) => ({ id: String(c.channelId), name: c.channelName || `CH${Number(c.channelId) + 1}`, status: c.channelStatus || null, pic: c.channelPicUrl || null })) })) };
}

// DMSS H5 page where the device owner logs in with his DMSS account and shares devices with this product.
export async function shareUrl(sid, language = "en-US") {
  const j = await call("POST", "/open-api/api-iot/device/getShareUrl", { customInfo: String(sid || "icool"), language });
  if (!(j.code === "200" || j.success === true) || !j.data) throw new DahuaError(`DoLynk: ${j.msg || "تعذّر إنشاء رابط المشاركة"} (${j.code ?? j.http})`);
  return { url: typeof j.data === "string" ? j.data : j.data.url || j.data.shareUrl || null };
}

const okIot = (j) => j && (j.code === "200" || j.success === true);
const snSafe = (sn) => { const v = String(sn || "").trim().toUpperCase(); if (!/^[A-Z0-9]{8,32}$/.test(v)) throw new DahuaError("SN غير صالح"); return v; };
const chSafe = (ch) => { const v = String(ch ?? "0"); if (!/^\d{1,3}$/.test(v)) throw new DahuaError("قناة غير صالحة"); return v; };

// Snapshot of one channel (Dahua: at least 3 s between calls; URL valid ~1 day).
export async function snap(sn, ch) {
  const t0 = Date.now();
  const j = await call("POST", "/open-api/api-iot/device/setDeviceSnapEnhanced", { deviceId: snSafe(sn), channelId: chSafe(ch) });
  if (!okIot(j) || !j.data?.url) throw new DahuaError(`DoLynk: ${j.msg || "تعذّر التقاط الصورة"} (${j.code ?? j.http})`);
  return { url: j.data.url, ms: Date.now() - t0 };
}

// HLS live address for a channel: reuse an existing one, else create it (permanent until deleted).
function pickHls(rows, st) {
  for (const r of rows || []) for (const x of r.streamList || []) if (String(x.streamType) === String(st) && /^https:/.test(x.hls || "")) return { hls: x.hls, cover: /^https:/.test(x.coverUrl || "") ? x.coverUrl : null, status: r.liveStatus };
  return null;
}
export async function hls(sn, ch, st = 1) {
  const deviceId = snSafe(sn), channelId = chSafe(ch), streamType = Number(st) === 0 ? 0 : 1;
  const key = `dahua_hls:${deviceId}:${channelId}:${streamType}`, t0 = Date.now();
  const cached = await rpc("get_setting", { k: key }).catch(() => null);
  if (cached?.hls) return { ...cached, cached: true, ms: Date.now() - t0 }; // HLS addresses are permanent until deleted
  const q = await call("POST", "/open-api/api-iot/device/getHlsLiveList", { deviceId, channelId });
  let got = okIot(q) ? pickHls(q.data, streamType) : null;
  if (!got) {
    const c = await call("POST", "/open-api/api-iot/device/createDeviceHlsLive", { deviceId, channelId, streamType });
    if (!okIot(c)) throw new DahuaError(`DoLynk: ${c.msg || "تعذّر إنشاء البث"} (${c.code ?? c.http})`);
    got = pickHls([c.data], streamType) || pickHls([c.data], streamType === 1 ? 0 : 1);
  }
  if (!got) throw new DahuaError("لم يصل رابط بث HLS");
  await rpc("set_setting", { k: key, v: got }).catch(() => {});
  return { ...got, ms: Date.now() - t0 };
}

// Unbind a device from the Open IoT product (it can then be added back to DMSS).
export async function unbind(sn) {
  const j = await call("POST", "/open-api/api-iot/device/deleteDevice", { deviceId: snSafe(sn) });
  if (!okIot(j)) throw new DahuaError(`DoLynk: ${j.msg || "تعذّر فك الجهاز"} (${j.code ?? j.http})`);
  return { sn: snSafe(sn), unbound: true };
}
