// eWeLink (Sonoff) cloud v2 connector, one linked eWeLink account per system (station): OAuth login from the system
// page, tokens in settings "ewelink:<sid>". The older single link ("ewelink") belongs to OWNER_STATION (AMN Solar).
// Device list and on/off control. Needs EWELINK_APPID / EWELINK_SECRET from dev.ewelink.cc.
import crypto from "node:crypto";
import { rpc } from "./db.js";

const APPID = () => process.env.EWELINK_APPID || "";
const SECRET = () => process.env.EWELINK_SECRET || "";
export const BASE_URL = process.env.PUBLIC_URL || "https://icool-deye-monitor.vercel.app";
export const REDIRECT = `${BASE_URL}/api/ewelink-cb`;
export const configured = () => !!(APPID() && SECRET());
const sign = (msg) => crypto.createHmac("sha256", SECRET()).update(typeof msg === "string" ? msg : JSON.stringify(msg)).digest("base64");
const nonce = () => Math.random().toString(36).slice(-8);
const host = (region) => `https://${region || "eu"}-apia.coolkit.${["cn", "test"].includes(region) ? "cn" : "cc"}`;
const mac16 = (sid) => crypto.createHmac("sha256", process.env.DB_SECRET || "x").update("ewelink-state:" + sid).digest("hex").slice(0, 16);
export const stateTok = (sid) => `${sid}.${mac16(sid)}`;
export function stateSid(state) { const [sid, m] = String(state || "").split("."); return /^\d+$/.test(sid || "") && m === mac16(sid) ? sid : null; }
const ownerSid = () => String(process.env.OWNER_STATION || process.env.GREE_STATION || "");
const keyOf = async (sid) => {
  const own = await rpc("get_setting", { k: `ewelink:${sid}` }).catch(() => null);
  if (own?.at) return [`ewelink:${sid}`, own];
  if (String(sid) === ownerSid()) { const g = await rpc("get_setting", { k: "ewelink" }).catch(() => null); if (g?.at) return ["ewelink", g]; }
  return [null, null];
};

export function loginUrl(sid) {
  const seq = String(Date.now());
  const p = { clientId: APPID(), redirectUrl: REDIRECT, grantType: "authorization_code", state: stateTok(sid), nonce: nonce(), seq, authorization: sign(`${APPID()}_${seq}`) };
  return "https://c2ccdn.coolkit.cc/oauth/index.html?" + Object.entries(p).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
}

async function post(region, path, body, auth) {
  const r = await fetch(host(region) + path, { method: "POST", headers: { "content-type": "application/json", "X-CK-Appid": APPID(), "X-CK-Nonce": nonce(), Authorization: auth || `Sign ${sign(body)}` }, body: JSON.stringify(body) });
  return r.json();
}

export async function exchange(code, region, sid) {
  const j = await post(region, "/v2/user/oauth/token", { redirectUrl: REDIRECT, code, grantType: "authorization_code" });
  if (j.error) throw new Error(`eWeLink: ${j.msg || j.error}`);
  const tok = { region, at: j.data.accessToken, rt: j.data.refreshToken, atExp: j.data.atExpiredTime, rtExp: j.data.rtExpiredTime, linkedAt: new Date().toISOString() };
  await rpc("set_setting", { k: `ewelink:${sid}`, v: tok });
  return tok;
}

async function token(sid) {
  const [k, t] = await keyOf(sid);
  if (!t?.at) throw new Error("لا يوجد حساب eWeLink مربوط بهذا النظام");
  if (t.atExp && Date.now() > Number(t.atExp) - 3 * 86400e3) {
    const j = await post(t.region, "/v2/user/refresh", { rt: t.rt });
    if (!j.error) { Object.assign(t, { at: j.data.at, rt: j.data.rt, atExp: Date.now() + 29 * 86400e3 }); await rpc("set_setting", { k, v: t }); }
  }
  return t;
}

async function api(sid, method, path, body) {
  const t = await token(sid);
  const url = host(t.region) + path + (method === "GET" && body ? "?" + new URLSearchParams(body) : "");
  const r = await fetch(url, { method, headers: { "content-type": "application/json", "X-CK-Appid": APPID(), "X-CK-Nonce": nonce(), Authorization: `Bearer ${t.at}` }, body: method === "GET" ? undefined : JSON.stringify(body) });
  const j = await r.json();
  if (j.error) throw new Error(`eWeLink: ${j.msg || j.error}`);
  return j.data;
}

export async function status(sid) {
  const [k, t] = await keyOf(sid);
  return { configured: configured(), linked: !!t?.at, region: t?.region || null, linkedAt: t?.linkedAt || null, source: k === "ewelink" ? "owner" : k ? "linked" : null };
}
export const hasLink = async (sid) => configured() && !!(await keyOf(sid))[1]?.at;
export async function unlink(sid) {
  const [k] = await keyOf(sid);
  if (k) await rpc("set_setting", { k, v: {} });
}

// Temperature / humidity reported by Zigbee and Wi-Fi sensors (SNZB-02, TH10/16, THR316…), in °C and %.
function sensorOf(p) {
  if (!p) return null;
  const num = (v) => (v === undefined || v === null || v === "" || v === "unavailable" || isNaN(+v) ? null : +v);
  let t = num(p.currentTemperature ?? p.temperature), h = num(p.currentHumidity ?? p.humidity);
  if (t !== null && Math.abs(t) > 100) t = t / 100; // SNZB-02 style: 2350 = 23.50 °C
  if (h !== null && h > 100) h = h / 100;
  const bat = num(p.battery);
  return t === null && h === null ? null : { tempC: t, hum: h, battery: bat };
}
export async function devices(sid) {
  const out = []; let beginIndex = -9999999;
  for (let p = 0; p < 20; p++) {
    const d = await api(sid, "GET", "/v2/device/thing", { num: 30, beginIndex });
    const list = d.thingList || [];
    for (const it of list) {
      if (it.itemType !== 1 && it.itemType !== 2) continue;
      const x = it.itemData || {};
      const ch = Array.isArray(x.params?.switches) ? x.params.switches.map((s) => ({ outlet: s.outlet, on: s.switch === "on" })) : null;
      out.push({ id: x.deviceid, name: x.name, online: !!x.online, model: x.productModel || x.extra?.model || "", channels: ch, on: x.params?.switch ? x.params.switch === "on" : null, power: Number(x.params?.power ?? x.params?.actPow_00 ?? NaN) || null, ...(sensorOf(x.params) || {}) });
    }
    if (list.length < 30) break;
    beginIndex = list[list.length - 1]?.index ?? beginIndex + 30;
  }
  return out;
}

export async function setSwitch(sid, id, on, outlet = null) {
  const params = outlet === null || outlet === undefined || outlet === "" ? { switch: on ? "on" : "off" } : { switches: [{ switch: on ? "on" : "off", outlet: Number(outlet) }] };
  return api(sid, "POST", "/v2/device/thing/status", { type: 1, id, params });
}
