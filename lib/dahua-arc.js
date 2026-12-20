// Dahua DoLynk Open ARC — iCOOL as the "service provider" (ARC). Customers keep their NVR/VTO in DMSS and
// entrust them (DMSS → device → Entrust) to the iCOOL ARC account; the platform then reads them here.
// Env: DAHUA_ARC_ACCESS_KEY, DAHUA_ARC_SECRET_KEY, DAHUA_ARC_PRODUCT_ID (default 121379352), DAHUA_HOST.
// Settings: "dahua_arc_acct" = { email, pass (AES-GCM under DB_SECRET), registeredAt } ; tokens cached in memory + settings.
import crypto from "node:crypto";
import { rpc } from "./db.js";
import { signOf } from "./dahua.js";

const AK = () => (process.env.DAHUA_ARC_ACCESS_KEY || "").trim(), SK = () => (process.env.DAHUA_ARC_SECRET_KEY || "").trim();
const PID = () => (process.env.DAHUA_ARC_PRODUCT_ID || "121379352").trim();
const HOST = () => (process.env.DAHUA_HOST || "https://open-api-fk.dolynkcloud.com").replace(/\/+$/, "");
export const configured = () => !!(AK() && SK());
export class ArcError extends Error {}
const okCode = (j) => j && (j.code === "200" || j.code === 200 || j.success === true);
const fail = (j, what) => new ArcError(`DoLynk: ${what}: ${j.msg || j.message || "خطأ"} (${j.code ?? j.http})`);
export const ARC_EMAIL = "info.icool.lb@gmail.com";

async function raw(path, body, { app, user } = {}) {
  if (!configured()) { const e = new ArcError("DAHUA_ARC_ACCESS_KEY / DAHUA_ARC_SECRET_KEY غير مضافة في Vercel"); e.code = "CONFIG"; throw e; }
  const ts = String(Date.now()), nonce = crypto.randomUUID().replace(/-/g, "");
  const b = body === undefined ? "" : JSON.stringify(body);
  const headers = {
    "Content-Type": "application/json", "Accept-Language": "en-US", Version: "v1", AccessKey: AK(), Timestamp: ts, Nonce: nonce,
    Sign: signOf({ ak: AK(), sk: SK(), token: (app || "") + (user || ""), ts, nonce, method: "POST", body: b }),
    "X-TraceId-Header": crypto.randomUUID().replace(/-/g, ""), ProductId: PID(),
  };
  if (app) headers.AppAccessToken = app;
  if (user) headers.UserAccessToken = user;
  const r = await fetch(HOST() + "/open-api" + path, { method: "POST", headers, body: b || undefined, signal: AbortSignal.timeout(15000) });
  const text = await r.text();
  let j; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 300) }; }
  return { http: r.status, ...j };
}

// ---- app token (product level) ----
let appTok = null;
async function appToken(force = false) {
  if (!force && appTok && Date.now() < appTok.exp) return appTok.at;
  if (!force && !appTok) { const s = await rpc("get_setting", { k: "dahua_arc_tok" }).catch(() => null); if (s?.at && Date.now() < s.exp && s.ak === AK()) { appTok = s; return s.at; } }
  const j = await raw("/api-base/auth/getAppAccessToken");
  if (!okCode(j) || !j.data?.appAccessToken) throw fail(j, "التوكن");
  appTok = { ak: AK(), at: j.data.appAccessToken, exp: Date.now() + (Number(j.data.validitySeconds || 7200) - 120) * 1000 };
  await rpc("set_setting", { k: "dahua_arc_tok", v: appTok }).catch(() => {});
  return appTok.at;
}
// Call before the ARC user logs in (registration, codes, areas). Retries once with a fresh token.
async function pre(path, body) {
  let j = await raw(path, body, { app: await appToken() });
  if (!okCode(j) && /token/i.test(String(j.msg || ""))) j = await raw(path, body, { app: await appToken(true) });
  return j;
}

// ---- account storage ----
const vkey = () => crypto.createHash("sha256").update("dahua-arc:" + (process.env.DB_SECRET || "")).digest();
function seal(t) { const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", vkey(), iv); const e = Buffer.concat([c.update(t, "utf8"), c.final()]); return [iv, c.getAuthTag(), e].map((x) => x.toString("base64")).join("."); }
function unseal(s) { const [iv, tag, e] = s.split(".").map((x) => Buffer.from(x, "base64")); const d = crypto.createDecipheriv("aes-256-gcm", vkey(), iv); d.setAuthTag(tag); return Buffer.concat([d.update(e), d.final()]).toString("utf8"); }
async function acct() { return await rpc("get_setting", { k: "dahua_arc_acct" }).catch(() => null); }

// ---- registration ----
export async function areas(type, code) {
  const body = { type: Number(type) };
  if (type == 2) body.countryCode = code; if (type == 3) body.stateCode = code;
  const j = await pre("/api-converter/user/v2/getAreaInfo", body);
  if (!okCode(j)) throw fail(j, "المناطق");
  return (j.data || []).map((a) => ({ code: a.countryCode || a.stateCode || a.cityCode, name: a.countryEn || a.stateEn || a.cityEn }));
}
export async function sendCode() {
  const j = await pre("/api-converter/user/getEmailCode", { accountEmail: ARC_EMAIL, handleType: "1", languageCode: "en-US" });
  if (!okCode(j)) throw fail(j, "إرسال الرمز");
  return { sent: true, email: ARC_EMAIL };
}
async function rsa(password) {
  const j = await pre("/api-converter/user/getPublicKey", {});
  if (!okCode(j) || !j.data?.publicKey) throw fail(j, "المفتاح العام");
  const pem = "-----BEGIN PUBLIC KEY-----\n" + j.data.publicKey.replace(/\s+/g, "").match(/.{1,64}/g).join("\n") + "\n-----END PUBLIC KEY-----\n";
  return crypto.publicEncrypt({ key: pem, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(password, "utf8")).toString("base64");
}
export async function register({ code, password, country, state, city, address }) {
  if (!/^\d{4,8}$/.test(String(code || "").trim())) throw new ArcError("رمز التحقق غير صالح");
  if (!password || String(password).length < 8) throw new ArcError("كلمة السر 8 أحرف على الأقل");
  if (!country || !state || !city) throw new ArcError("اختر الدولة والمحافظة والمدينة");
  const body = {
    accountEmail: ARC_EMAIL, password: await rsa(String(password)), companyName: "iCOOL Trading and Contracting",
    companyAddress: (String(address || "").replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim() || "Nabatieh Lebanon").slice(0, 120), countryCode: country, stateCode: state, cityCode: city,
    languageCode: "en-US", msgCode: String(code).trim(), username: "icool_lb",
    businessCoverageAreas: [{ countryCodeBiz: country, stateCodeBiz: state, cityCodeBiz: city }],
    testFlag: 0,
  };
  const j = await pre("/api-converter/user/register", body);
  if (!okCode(j)) {
    const e = fail(j, "التسجيل");
    const extra = j.data ? JSON.stringify(j.data).slice(0, 200) : "";
    if (extra && extra !== "null") e.message += " — " + extra;
    throw e;
  }
  await rpc("set_setting", { k: "dahua_arc_acct", v: { email: ARC_EMAIL, pass: seal(String(password)), registeredAt: new Date().toISOString() } });
  return { registered: true, email: ARC_EMAIL };
}
// Save the password of an account registered elsewhere (e.g. after a reset), without registering.
export async function savePassword(password, email) {
  if (!password) throw new ArcError("كلمة السر مطلوبة");
  const a = (await acct()) || {};
  const em = String(email || a.email || ARC_EMAIL).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) throw new ArcError("الإيميل غير صالح");
  await rpc("set_setting", { k: "dahua_arc_acct", v: { ...a, email: em, pass: seal(String(password)), linkedAt: new Date().toISOString() } });
  userTok = null; await rpc("set_setting", { k: "dahua_arc_user", v: null }).catch(() => {});
  return { saved: true };
}

// Forget the saved ARC account here (does not touch the account at Dahua).
export async function forgetAccount() {
  await rpc("set_setting", { k: "dahua_arc_acct", v: null }); await rpc("set_setting", { k: "dahua_arc_user", v: null }).catch(() => {});
  userTok = null; return { forgotten: true };
}
// ---- login (user token) ----
let userTok = null;
const hmacHex = (key, data) => crypto.createHmac("sha512", key).update(data, "utf8").digest("hex");
async function userToken(force = false) {
  if (!force && userTok && Date.now() < userTok.exp) return userTok.at;
  if (!force && !userTok) { const s = await rpc("get_setting", { k: "dahua_arc_user" }).catch(() => null); if (s?.at && Date.now() < s.exp) { userTok = s; return s.at; } }
  const a = await acct();
  if (!a?.pass) throw new ArcError("حساب iCOOL ARC غير مسجّل في المنصة بعد");
  const pass = unseal(a.pass);
  const s = await pre("/api-converter/user/getSalt", { accountEmail: a.email, saltType: 2 });
  const tries = [];
  if (okCode(s) && s.data?.salt) tries.push(hmacHex(s.data.random, hmacHex(s.data.salt, pass.trim())));
  tries.push(pass); // the FAQ says login may also take the plain password
  let j;
  for (const pw of tries) { j = await pre("/api-converter/user/login", { accountEmail: a.email, password: pw }); if (okCode(j)) break; }
  if (!okCode(j) || !j.data?.userAccessToken) {
    if (/audit/i.test(String(j.msg || ""))) throw new ArcError("حساب iCOOL ARC بانتظار موافقة فريق Dahua في المنطقة (Account not audited)");
    throw fail(j, "تسجيل الدخول");
  }
  userTok = { at: j.data.userAccessToken, exp: Date.now() + (Number(j.data.validitySeconds || 7200) - 120) * 1000 };
  await rpc("set_setting", { k: "dahua_arc_user", v: userTok }).catch(() => {});
  return userTok.at;
}
async function call(path, body) {
  let j = await raw(path, body, { app: await appToken(), user: await userToken() });
  if (!okCode(j) && /token/i.test(String(j.msg || ""))) j = await raw(path, body, { app: await appToken(true), user: await userToken(true) });
  if (!okCode(j)) throw fail(j, path.split("/").pop());
  return j.data;
}

// ---- status & devices ----
export async function status() {
  if (!configured()) return { configured: false };
  const a = await acct();
  const out = { configured: true, email: a?.email || ARC_EMAIL, registered: !!a?.pass, registeredAt: a?.registeredAt || a?.linkedAt || null };
  if (!a?.pass) return out;
  try { await userToken(); out.login = true; } catch (e) { out.login = false; out.error = e.message; }
  return out;
}
export async function devices() {
  const d = await call("/api-converter/device/getDeviceList", { deviceTypes: [1, 2], syncDeviceName: 1 });
  return (d || []).map((x) => ({ sn: x.deviceId, name: x.name, online: x.status === 1, status: x.status, active: x.activationStatus === 1, account: x.account || null, bindTime: x.bindTime }));
}
export async function activate(sns, on = true) {
  await call("/api-converter/device/setActivationStatus", { deviceIds: sns, activationStatus: on ? 1 : 0 });
  return { done: true };
}
export async function snapshot(sn, channel = 0) {
  const d = await call("/api-converter/device/setDeviceSnapEnhanced", { deviceId: String(sn), channelId: String(channel) });
  return { url: d?.url || null };
}
export async function messages(sns, hours = 24) {
  const end = Date.now();
  const d = await call("/api-message/converter/getMessage", { deviceIdList: sns, beginTime: end - hours * 3600e3, endTime: end, pageNum: 1, pageSize: 50 });
  return d?.pageData || [];
}

// Diagnosis with a fake code: tells parameter errors apart from a wrong code, without creating anything.
export async function regProbe() {
  const pw = await rsa("Probe1234x");
  const base = { accountEmail: ARC_EMAIL, password: pw, companyName: "iCOOL", companyAddress: "Nabatieh Lebanon", countryCode: "LB", stateCode: "LB_006", cityCode: "LB_006_0001",
    languageCode: "en-US", msgCode: "000000", username: "icool_lb", businessCoverageAreas: [{ countryCodeBiz: "LB", stateCodeBiz: "LB_006", cityCodeBiz: "LB_006_0001" }] };
  const variants = {
    base, withTestFlag: { ...base, testFlag: 0 }, longName: { ...base, companyName: "iCOOL Trading and Contracting" },
    user2: { ...base, username: "icool.lb2026" }, lang2: { ...base, languageCode: "ar-SA" },
  };
  const out = {};
  for (const [k, b] of Object.entries(variants)) { const j = await pre("/api-converter/user/register", b); out[k] = `${j.code} ${j.msg}`; }
  return out;
}
