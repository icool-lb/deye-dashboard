// Group pages: one page for a customer with several sites (e.g. Yasine Chicken farms), protected by link token + PIN,
// with an access log (who entered, when, from where) and farm alerts (EDL cut, generator on/off, inverter fault,
// overheating, inverter output lost) on Telegram.
import crypto from "node:crypto";
import { rpc } from "./db.js";
import { call } from "./deye.js";
import { esc } from "./tg.js";

const SECRET = () => process.env.DB_SECRET || process.env.ACCESS_CODE || "x";
const hmac = (s) => crypto.createHmac("sha256", SECRET()).update(s).digest("base64url");

// Built-in groups (sites can be overridden in settings `group:<slug>`).
export const GROUPS = {
  yasine: {
    name: "Yasine Chicken", title: "ياسين تشيكن", sub: "مزارع الدواجن والمفقس",
    sites: [
      { id: 63204307, label: "عدشيت", note: "تسمين · أمهات · مفقس وحضانة", room: "/rooms/adshit.html" },
      { id: 61121061, label: "الصنوبر — كفور", note: "مزرعة الصنوبر", noGrid: true, room: "/rooms/snoubar.html" },
      { id: 61121703, label: "شمالي جنوبي — كفور", note: "هنغاران شمالي وجنوبي", noGrid: true },
    ],
    alerts: { grid: true, gen: true, offline: true, runtime: true, battLevels: [30, 20], quiet: false, farm: true, invTemp: 75, battTemp: 45, storm: true },
    fuel: { price: 1.0, lPerKwh: 0.3 },
  },
};

export async function groupCfg(g) {
  const base = GROUPS[g]; if (!base) return null;
  const st = (await rpc("get_setting", { k: `group:${g}` }).catch(() => null)) || {};
  return { slug: g, ...base, ...(st.sites ? { sites: st.sites } : {}), alerts: { ...base.alerts, ...(st.alerts || {}) }, sensors: st.sensors || [], layout: st.layout || {}, fuel: { ...(base.fuel || {}), ...(st.fuel || {}) }, pin: st.pin || null, ver: st.ver || 1 };
}
export async function saveCfg(g, patch) {
  const st = (await rpc("get_setting", { k: `group:${g}` }).catch(() => null)) || {};
  await rpc("set_setting", { k: `group:${g}`, v: { ...st, ...patch } });
}
// station id → { slug, label } for every group (used by the alert cron)
export async function groupOfStations() {
  const out = {};
  for (const g of Object.keys(GROUPS)) { const c = await groupCfg(g); for (const s of c.sites) out[String(s.id)] = { slug: g, label: s.label, title: c.title, alerts: s.noGrid ? { ...c.alerts, grid: false } : c.alerts }; }
  return out;
}

// Stations of a group (e.g. Yasine) open only through the group page with its PIN session: no customer portal,
// no tokenised report links, no Telegram "my system page" link. Owner (ACCESS_CODE) always allowed.
export async function groupAccessOk(id, ses, req) {
  const g = (await groupOfStations())[String(id)]; if (!g) return true;
  const code = process.env.ACCESS_CODE, given = String(req?.headers?.["x-access-code"] || req?.query?.k || "");
  if (code && given && given.length === code.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(code))) return true;
  return !!readSession(await groupCfg(g.slug), ses);
}
export const groupToken = (g) => hmac(`group:${g}`).slice(0, 22);
export function linkOk(g, t) {
  if (!GROUPS[g] || !t) return false;
  const a = Buffer.from(groupToken(g)), b = Buffer.from(String(t));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
export const groupTgPayload = (g) => `g${g}_${groupToken(g).replace(/[^A-Za-z0-9]/g, "").slice(0, 12)}`;
export function parseGroupTg(p) { const m = /^g([a-z]+)_([A-Za-z0-9]{12})$/.exec(p || ""); return m && GROUPS[m[1]] && groupTgPayload(m[1]) === p ? m[1] : null; }

// ---- PIN ----
const hashPin = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString("base64url");
export async function setPin(g, pin) {
  if (!/^\d{4,8}$/.test(String(pin || ""))) throw new Error("الرقم السري من 4 إلى 8 أرقام");
  const c = await groupCfg(g); const salt = crypto.randomBytes(12).toString("base64url");
  await saveCfg(g, { pin: { salt, h: hashPin(pin, salt), at: new Date().toISOString() }, ver: (c.ver || 1) + 1 }); // ver++ logs everyone out
  return { set: true };
}
function pinOk(cfg, pin) {
  if (!cfg.pin) return false;
  const a = Buffer.from(hashPin(String(pin || ""), cfg.pin.salt)), b = Buffer.from(cfg.pin.h);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- sessions (30 days, signed; changing the PIN invalidates them) ----
export function makeSession(cfg, name) {
  const p = Buffer.from(JSON.stringify({ g: cfg.slug, n: name, v: cfg.ver, e: Date.now() + 30 * 864e5 })).toString("base64url");
  return `${p}.${hmac(`gs:${p}`).slice(0, 32)}`;
}
export function readSession(cfg, tok) {
  const [p, s] = String(tok || "").split(".");
  if (!p || !s || hmac(`gs:${p}`).slice(0, 32) !== s) return null;
  try { const o = JSON.parse(Buffer.from(p, "base64url").toString()); return o.g === cfg.slug && o.v === cfg.ver && o.e > Date.now() ? o : null; } catch (e) { return null; }
}

// ---- who is visiting ----
export function visitor(req) {
  const h = req.headers || {}, d = (x) => { try { return decodeURIComponent(x || ""); } catch (e) { return x || ""; } };
  const ua = String(h["user-agent"] || "");
  const dev = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? (/Mobile/.test(ua) ? "Android" : "Android tablet") : /Windows/.test(ua) ? "Windows" : /Macintosh/.test(ua) ? "Mac" : "جهاز آخر";
  const br = /TelegramBot|Telegram/.test(ua) ? "Telegram" : /WhatsApp/.test(ua) ? "WhatsApp" : /CriOS|Chrome/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : /Firefox/.test(ua) ? "Firefox" : "";
  return { ip: String(h["x-forwarded-for"] || h["x-real-ip"] || "").split(",")[0].trim(), city: d(h["x-vercel-ip-city"]), country: h["x-vercel-ip-country"] || "", dev, br };
}
export async function logAccess(g, entry) {
  const k = `glog:${g}`, log = (await rpc("get_setting", { k }).catch(() => null)) || [];
  log.unshift({ at: new Date().toISOString(), ...entry });
  await rpc("set_setting", { k, v: log.slice(0, 300) });
}
export async function accessLog(g) { return ((await rpc("get_setting", { k: `glog:${g}` }).catch(() => null)) || []).map(({ ip, ...r }) => ({ ...r, ip: ip ? ip.replace(/\.\d+$/, ".x").replace(/:[^:]+$/, ":x") : "" })); }

// brute-force guard: 6 wrong PINs from one IP → locked 15 minutes
export async function tryLogin(cfg, req, name, pin) {
  const v = visitor(req), k = `glock:${cfg.slug}`;
  const locks = (await rpc("get_setting", { k }).catch(() => null)) || {};
  const L = locks[v.ip] || { n: 0, t: 0 };
  if (L.n >= 6 && Date.now() - L.t < 15 * 60e3) throw Object.assign(new Error("محاولات خاطئة كثيرة — حاول بعد 15 دقيقة"), { code: 429 });
  if (!cfg.pin) throw Object.assign(new Error("لم يُضبط الرقم السري بعد — تواصل مع iCOOL"), { code: 403 });
  const nm = String(name || "").replace(/[<>]/g, "").trim().slice(0, 40);
  if (nm.length < 2) throw Object.assign(new Error("اكتب اسمك"), { code: 400 });
  if (!pinOk(cfg, pin)) {
    locks[v.ip] = { n: (Date.now() - L.t > 15 * 60e3 ? 0 : L.n) + 1, t: Date.now() };
    await rpc("set_setting", { k, v: locks }).catch(() => {});
    await logAccess(cfg.slug, { kind: "fail", name: nm, ...v });
    return { ok: false, fails: locks[v.ip].n };
  }
  if (locks[v.ip]) { delete locks[v.ip]; await rpc("set_setting", { k, v: locks }).catch(() => {}); }
  await logAccess(cfg.slug, { kind: "login", name: nm, ...v });
  return { ok: true, name: nm, session: makeSession(cfg, nm), v };
}
export const where = (v) => [v.city, v.country].filter(Boolean).join("، ") || "موقع غير معروف";

// ---- events shown on the page ----
export async function addEvents(g, items) {
  if (!items.length) return;
  const k = `gev:${g}`, ev = (await rpc("get_setting", { k }).catch(() => null)) || [];
  await rpc("set_setting", { k, v: [...items.map((x) => ({ at: new Date().toISOString(), ...x })), ...ev].slice(0, 200) });
}
export async function events(g) { return (await rpc("get_setting", { k: `gev:${g}` }).catch(() => null)) || []; }
export const plain = (html) => String(html).replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

// ---- farm checks: inverter fault (Deye alarms), overheating, inverter output lost ----
export async function activeFaults(id) {
  const now = Math.floor(Date.now() / 1000);
  const j = await call("/v1.0/station/alertList", { stationId: Number(id), page: 1, size: 50, startTimestamp: now - 6 * 3600, endTimestamp: now });
  return (j.stationAlertItems || []).filter((a) => !a.alertEndTime).map((a) => ({ key: `${a.deviceSn || ""}:${a.alertId || a.alertCode || a.alertName}`, name: a.alertName || "Alarm", sn: a.deviceSn || "", type: a.deviceType || "" }));
}
export function farmDiff(name, live, prev, cfgAlerts, faults) {
  const f = live.flow, N = `<b>${esc(name)}</b>\n`, msgs = [], st = {};
  const fresh = f.ts && (Date.now() / 1000 - f.ts) < 40 * 60;
  // faults
  if (faults) {
    const was = new Set(prev.faults || []), now = new Set(faults.map((x) => x.key));
    for (const x of faults) if (!was.has(x.key)) msgs.push({ sev: "bad", text: `${N}🔴 <b>عطل في ${/batt|bms/i.test(x.type) ? "البطارية" : "الانفرتر"}</b>: ${esc(x.name)}${x.sn ? ` <code>${esc(x.sn)}</code>` : ""}\nيرجى التواصل مع iCOOL: 03 715 512` });
    for (const k of was) if (!now.has(k)) msgs.push({ sev: "ok", text: `${N}✅ زال العطل${(prev.faultNames || {})[k] ? `: ${esc(prev.faultNames[k])}` : ""}.` });
    st.faults = [...now]; st.faultNames = Object.fromEntries(faults.map((x) => [x.key, x.name]));
  }
  if (!fresh) return { msgs, state: st };
  // overheating (inverter heat sink / battery), re-armed 5° below the limit
  const invT = Math.max(-99, ...(f.devices || []).map((d) => Math.max(d.acTemp ?? -99, d.dcTemp ?? -99)));
  const batT = f.battTemp ?? -99, lim = cfgAlerts.invTemp || 75, blim = cfgAlerts.battTemp || 45;
  st.hotInv = prev.hotInv ? invT > lim - 5 : invT >= lim;
  st.hotBat = prev.hotBat ? batT > blim - 5 : batT >= blim;
  if (st.hotInv && !prev.hotInv) msgs.push({ sev: "bad", text: `${N}🌡️ <b>حرارة زائدة في الانفرتر</b>: ${invT}°C (الحد ${lim}°C)\nتأكد من تهوئة غرفة الكهرباء والمكيّف وخفّف الأحمال.` });
  if (!st.hotInv && prev.hotInv) msgs.push({ sev: "ok", text: `${N}✅ عادت حرارة الانفرتر طبيعية (${invT}°C).` });
  if (st.hotBat && !prev.hotBat) msgs.push({ sev: "bad", text: `${N}🌡️ <b>حرارة زائدة في البطارية</b>: ${batT}°C (الحد ${blim}°C)\nتأكد من تبريد الغرفة.` });
  if (!st.hotBat && prev.hotBat) msgs.push({ sev: "ok", text: `${N}✅ عادت حرارة البطارية طبيعية (${batT}°C).` });
  // inverter output lost (no voltage on the load side) → the farm is without power from the system
  const outs = (f.devices || []).map((d) => (d.loadV && d.loadV.length ? Math.max(...d.loadV) : null)).filter((v) => v !== null);
  st.noOut = outs.length ? outs.every((v) => v < 150) : prev.noOut || false;
  if (st.noOut && !prev.noOut) st.noOutSince = Date.now(); else if (st.noOut) st.noOutSince = prev.noOutSince || Date.now();
  const outDur = prev.noOutSince ? Math.round((Date.now() - prev.noOutSince) / 60e3) : null;
  // overload: load close to the inverters' rated power
  const ratio = f.ratedKw ? (f.load || 0) / f.ratedKw : 0;
  st.over = prev.over ? ratio >= 0.8 : ratio >= 0.9;
  if (st.over && !prev.over) msgs.push({ sev: "bad", text: `${N}⚠️ <b>حمل مرتفع</b>: الاستهلاك ${Math.round((f.load || 0) * 10) / 10} kW من قدرة ${f.ratedKw} kW (${Math.round(ratio * 100)}%)\nخفّف بعض الأحمال قبل أن يفصل الانفرتر.` });
  if (!st.over && prev.over) msgs.push({ sev: "ok", text: `${N}✅ عاد الحمل طبيعياً (${Math.round(ratio * 100)}%).` });
  if (st.noOut && !prev.noOut && prev.noOut !== undefined) msgs.push({ sev: "bad", text: `${N}⛔ <b>انقطع التيار عن أحمال المزرعة</b> — لا يوجد جهد على خرج الانفرتر.\nشغّل التغذية الاحتياطية (المولد / الدولة عبر المفتاح اليدوي) وتواصل مع iCOOL.` });
  if (!st.noOut && prev.noOut) msgs.push({ sev: "ok", text: `${N}✅ رجع التيار إلى أحمال المزرعة${outDur !== null ? ` بعد انقطاع ${outDur >= 60 ? Math.floor(outDur / 60) + " س " + (outDur % 60) + " د" : outDur + " دقيقة"}` : ""}.` });
  // generator running (voltage + frequency on GEN port) but the inverter is not taking power from it → rejected
  const gdev = (f.devices || []).filter((d) => (d.genHz ?? 0) > 40 && Math.max(0, ...(d.genV || [])) > 150);
  const wants = (f.soc ?? 100) < 98 || (f.load || 0) > 1;
  const rejNow = gdev.length > 0 && Math.abs(f.gen || 0) < 0.3 && wants;
  st.genRejN = rejNow ? (prev.genRejN || 0) + 1 : 0;
  st.genRej = prev.genRej ? rejNow : st.genRejN >= 2; // about 10 minutes in a row
  if (st.genRej && !prev.genRej) {
    const det = gdev.map((d) => { const vs = (d.genV || []).filter((v) => v > 0); const bad = [vs.some((v) => v < 190 || v > 255) ? "الجهد خارج المسموح" : "", d.genHz < 47 || d.genHz > 52 ? "التردد خارج المسموح" : ""].filter(Boolean).join(" و ");
      return `<code>${esc(d.sn)}</code>: ${vs.map((v) => Math.round(v)).join("/")} V · ${Math.round(d.genHz * 10) / 10} Hz${bad ? ` ⚠️ ${bad}` : ""}`; }).join("\n");
    msgs.push({ sev: "bad", text: `${N}🛠️⛔ <b>المولد يعمل لكن الانفرتر رفضه</b> — لا يأخذ منه طاقة منذ حوالي 10 دقائق.\n${det}\nالأسباب المعتادة: جهد أو تردد المولد غير مستقر (الحاكم/AVR)، فاز ناقص، أو إعدادات مدخل GEN. تحقق من المولد.` });
  }
  if (!st.genRej && prev.genRej) msgs.push({ sev: "ok", text: gdev.length ? `${N}✅ الانفرتر قبل المولد وصار يأخذ منه طاقة (${Math.round((f.gen || 0) * 10) / 10} kW).` : `${N}✅ توقف المولد (انتهى تنبيه الرفض).` });
  // PV strings: an input that has produced before has no voltage while others on the same inverter do
  const strAct = new Set(prev.strAct || []), down = new Set();
  for (const d of f.devices || []) {
    const ins = d.pvStrings || [], live = ins.filter((x) => (x.v ?? 0) > 300).length;
    for (const x of ins) { const k = `${d.sn}:${x.n}`; if ((x.v ?? 0) > 150) strAct.add(k); else if ((x.v ?? 0) < 50 && strAct.has(k) && live >= 1) down.add(k); }
  }
  const wasDown = new Set(prev.strDown || []);
  for (const k of down) if (!wasDown.has(k)) msgs.push({ sev: "bad", text: `${N}☀️ <b>مجموعة ألواح متوقفة</b>: المدخل PV${k.split(":")[1]} في الانفرتر <code>${esc(k.split(":")[0])}</code> بدون جهد بينما باقي المجموعات تعمل — فيوز أو كابل أو MC4.` });
  for (const k of wasDown) if (!down.has(k)) msgs.push({ sev: "ok", text: `${N}✅ عادت مجموعة الألواح PV${k.split(":")[1]} للعمل.` });
  st.strAct = [...strAct]; st.strDown = [...down];
  return { msgs, state: st };
}
