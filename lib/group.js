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
// Generator requested but no voltage reaches the GEN port: the inverter's run-hour counter keeps rising while GEN reads ~0 V
// (seen at Kfour North-South 3-4 and 11 Dec 2026). The counter moves in 0.1 h steps, so the first alert comes after ~6-10 minutes.
export function genNoVolt(f, prev, now = Date.now()) {
  const devs = f.devices || [], msgs = [];
  const keep = { gnBase: prev.gnBase ?? null, gnLast: prev.gnLast ?? null, gnIncAt: prev.gnIncAt ?? null, gnTs: prev.gnTs ?? null, gnOn: !!prev.gnOn, gnSince: prev.gnSince ?? null, gnSent: prev.gnSent ?? null };
  const runs = devs.map((d) => d.genRunH).filter((v) => v !== null && v !== undefined), hasV = devs.some((d) => (d.genV || []).length);
  if (!runs.length || !hasV || (keep.gnTs && f.ts === keep.gnTs)) return { msgs, state: keep };
  const run = Math.max(...runs), volt = Math.max(0, ...devs.flatMap((d) => d.genV || [])), powered = volt > 50 || Math.abs(f.gen || 0) > 0.3;
  const st = { ...keep, gnTs: f.ts, gnLast: run };
  const soc = f.soc !== null && f.soc !== undefined ? `البطارية ${f.soc}%` : "";
  const mins = (ms) => { const m = Math.max(1, Math.round(ms / 60e3)); return m >= 60 ? `${Math.floor(m / 60)} س ${m % 60} د` : `${m} د`; };
  if (powered) {
    if (keep.gnOn) msgs.push({ sev: "ok", text: `✅ <b>وصل فولتاج المولد إلى الانفرتر</b> (${Math.round(volt)} V) بعد ${mins(now - (keep.gnSince || now))}.` });
    return { msgs, state: { ...st, gnBase: null, gnIncAt: null, gnOn: false, gnSince: null, gnSent: null } };
  }
  if (keep.gnBase === null || keep.gnLast === null) return { msgs, state: { ...st, gnBase: run } };
  if (run < keep.gnLast - 0.01) st.gnBase = run; // the daily counter restarted at midnight
  else if (run > keep.gnLast + 0.01) st.gnIncAt = now;
  if (!keep.gnOn) {
    if (run - st.gnBase >= 0.095) {
      st.gnOn = true; st.gnSince = now - (run - st.gnBase) * 3600e3; st.gnSent = now;
      msgs.push({ sev: "bad", text: `🛠️🚨 <b>المولد مطلوب ولم يصل منه فولتاج</b>\nالانفرتر يطلب المولد منذ حوالي ${mins(now - st.gnSince)} ومدخل GEN يقرأ 0 V. ${soc}\nتحقق الآن: هل المولد يعمل؟ الكونترول على AUTO؟ قاطع المولد والـ ATS موصولان؟ المازوت وبطارية التشغيل؟\nيرجى التواصل مع iCOOL: 03 715 512` });
    }
    return { msgs, state: st };
  }
  if (now - (st.gnIncAt || keep.gnSent || now) > 25 * 60e3 && run >= keep.gnLast - 0.01) { // counter stopped: the inverter no longer asks
    msgs.push({ sev: "ok", text: `ℹ️ الانفرتر أوقف طلب المولد، ولم يصل فولتاج خلال الطلب. ${soc}\nافحص المولد قبل الليل.` });
    return { msgs, state: { ...st, gnBase: run, gnIncAt: null, gnOn: false, gnSince: null, gnSent: null } };
  }
  if (now - (keep.gnSent || 0) >= 60 * 60e3) {
    st.gnSent = now;
    msgs.push({ sev: "bad", text: `🛠️🚨 <b>تذكير: المولد ما زال مطلوباً بلا فولتاج</b> منذ ${mins(now - (keep.gnSince || now))}. ${soc}` });
  }
  return { msgs, state: st };
}
// All panels of an inverter disconnected in daylight. Voltage is what is tested, not power: with a full battery the
// production drops to the load but the open-circuit voltage stays high, so this does not fire then.
// The check runs from sunrise to sunset of that day at the site, less 15 minutes at each end.
// sun = { lat, lng, g } (g = irradiance now in W/m², only shown in the message).
export function sunTimes(now, lat, lng) { // NOAA approximation, good to about a minute; returns UTC ms
  const R = Math.PI / 180, noon0 = Math.floor((now + lng * 240e3) / 864e5) * 864e5 + 432e5; // local solar date at 12:00
  const doy = (noon0 - Date.UTC(new Date(noon0).getUTCFullYear(), 0, 1)) / 864e5 + 1, g = (2 * Math.PI / 365) * (doy - 1);
  const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const dec = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const ha = Math.acos(Math.cos(90.833 * R) / (Math.cos(lat * R) * Math.cos(dec)) - Math.tan(lat * R) * Math.tan(dec)) / R;
  const mid = noon0 - (lng * 4 + eq) * 60e3;
  return { rise: mid - ha * 240e3, set: mid + ha * 240e3 };
}
export function pvAllOff(f, prev, strAct, sun, now = Date.now()) {
  const T = sunTimes(now, Number(sun?.lat) || 33.35, Number(sun?.lng) || 35.4), day = now >= T.rise + 15 * 60e3 && now <= T.set - 15 * 60e3;
  const was = prev.pvOff || {}, out = {}, msgs = [], same = prev.pvOffTs === f.ts;
  for (const d of f.devices || []) {
    const ins = (d.pvStrings || []).filter((x) => x.v !== null && x.v !== undefined), known = ins.filter((x) => strAct.has(`${d.sn}:${x.n}`));
    const p = was[d.sn]; if (!known.length) { if (p) out[d.sn] = p; continue; }
    const live = ins.some((x) => x.v > 150), dead = ins.every((x) => x.v <= 150); // an open DC switch can leave some tens of volts
    if (live) { if (p?.on) msgs.push({ sev: "ok", text: `✅ <b>رجعت الألواح للعمل</b> على الانفرتر <code>${esc(d.sn)}</code>.` }); continue; }
    if (!day || !dead) { if (p) out[d.sn] = p; continue; }
    const q = { n: (p?.n || 0) + (same ? 0 : 1), on: !!p?.on, since: p?.since || now };
    if (!q.on && q.n >= 2) { q.on = true;
      msgs.push({ sev: "bad", text: `☀️⛔ <b>كل الألواح مفصولة</b> على الانفرتر <code>${esc(d.sn)}</code>\nلا يوجد جهد على أي مدخل PV (${known.length} مداخل) رغم طلوع الشمس${sun?.g >= 50 ? ` (${Math.round(sun.g)} W/m²)` : ""}. البطارية ${f.soc ?? "—"}%.\nتحقق من: قاطع DC الرئيسي، لوحة التجميع (Combiner)، الفيوزات ومانعة الصواعق.\nلا تفصل موصلات MC4 تحت الحمل. للتواصل مع iCOOL: 03 715 512` });
    }
    out[d.sn] = q;
  }
  // a count that never became an alert does not carry over the night
  if (!day) for (const k of Object.keys(out)) if (!out[k].on) delete out[k];
  return { msgs, state: { pvOff: out, pvOffTs: f.ts } };
}
// Panels show voltage but give nothing while the battery is being drained in daylight (seen at Adshit 1 Jan 2027):
// inverter DC switch/PV input off, MPPT stopped or a PV protection. A full battery or a source feeding the load never matches,
// because then the battery is not discharging. 30 minutes off each end of the day.
export function pvNoProd(f, prev, sun, now = Date.now()) {
  const T = sunTimes(now, Number(sun?.lat) || 33.35, Number(sun?.lng) || 35.4), day = now >= T.rise + 30 * 60e3 && now <= T.set - 30 * 60e3;
  const p = prev.pvNo || { n: 0, on: false }, pv = f.pv, msgs = [], same = prev.pvNoTs === f.ts;
  const V = (f.devices || []).map((d) => ({ sn: d.sn, v: (d.pvStrings || []).map((x) => Math.round(x.v ?? 0)) }));
  const diag = { pvDiag: { ts: f.ts, pv, bat: f.bat, load: f.load, V } };
  const hasV = V.some((d) => d.v.some((v) => v > 150));
  if (pv === null || pv === undefined) return { msgs, state: { pvNo: p, pvNoTs: f.ts, ...diag } };
  if (pv > 0.5) { if (p.on) msgs.push({ sev: "ok", text: `✅ <b>رجعت الألواح للإنتاج</b> (${Math.round(pv * 10) / 10} kW).` }); return { msgs, state: { pvNo: { n: 0, on: false }, pvNoTs: f.ts, ...diag } }; }
  if (p.on) return { msgs, state: { pvNo: p, pvNoTs: f.ts, ...diag } };
  const bad = day && hasV && pv < 0.3 && (f.bat || 0) > 1, q = { n: bad ? p.n + (same ? 0 : 1) : 0, on: false };
  if (q.n >= 2) { q.on = true;
    msgs.push({ sev: "bad", text: `☀️⛔ <b>الألواح لا تنتج رغم طلوع الشمس</b>\nالإنتاج 0 kW والبطارية تفرغ (${f.soc ?? "—"}%، الاستهلاك ${Math.round((f.load || 0) * 10) / 10} kW).\nجهد المداخل: ${V.map((d) => d.v.join(" / ")).join(" — ")} V\nيوجد جهد، فتحقق من: مفتاح DC على الانفرتر، شاشة الانفرتر (عطل PV أو عزل)، وقاطع DC الرئيسي. للتواصل مع iCOOL: 03 715 512` });
  }
  return { msgs, state: { pvNo: q, pvNoTs: f.ts, ...diag } };
}
export function farmDiff(name, live, prev, cfgAlerts, faults, sun = null) {
  const f = live.flow, N = `<b>${esc(name)}</b>\n`, msgs = [], st = {};
  const fresh = f.ts && (Date.now() / 1000 - f.ts) < 40 * 60;
  // faults
  if (faults) {
    const was = new Set(prev.faults || []), now = new Set(faults.map((x) => x.key));
    for (const x of faults) if (!was.has(x.key)) msgs.push({ sev: "bad", text: `${N}🔴 <b>عطل في ${/batt|bms/i.test(x.type) ? "البطارية" : "الانفرتر"}</b>: ${esc(x.name)}${x.sn ? ` <code>${esc(x.sn)}</code>` : ""}\nيرجى التواصل مع iCOOL: 03 715 512` });
    for (const k of was) if (!now.has(k)) msgs.push({ sev: "ok", text: `${N}✅ زال العطل${(prev.faultNames || {})[k] ? `: ${esc(prev.faultNames[k])}` : ""}.` });
    st.faults = [...now]; st.faultNames = Object.fromEntries(faults.map((x) => [x.key, x.name]));
  }
  if (!fresh) { for (const k of Object.keys(prev)) if (/^gn[A-Z]|^genRej|^pvOff|^pvNo|^str(Act|Down)$/.test(k)) st[k] = prev[k]; return { msgs, state: st }; }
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
  // (three-phase HV models report no GEN frequency: voltage alone is enough there)
  const gdev = (f.devices || []).filter((d) => (d.genHz === null || d.genHz === undefined || d.genHz > 40) && Math.max(0, ...(d.genV || [])) > 150);
  const wants = (f.soc ?? 100) < 98 || (f.load || 0) > 1;
  const rejNow = gdev.length > 0 && Math.abs(f.gen || 0) < 0.3 && wants;
  st.genRejTs = f.ts;
  // count new readings only: the same late frame seen by two runs is not a rejection
  st.genRejN = rejNow ? (prev.genRejN || 0) + (prev.genRejTs === f.ts ? 0 : 1) : 0;
  st.genRej = prev.genRej ? rejNow : st.genRejN >= 2; // about 10 minutes in a row
  if (st.genRej && !prev.genRej) {
    const det = gdev.map((d) => { const vs = (d.genV || []).filter((v) => v > 0); const bad = [vs.some((v) => v < 190 || v > 255) ? "الجهد خارج المسموح" : "", d.genHz && (d.genHz < 47 || d.genHz > 52) ? "التردد خارج المسموح" : ""].filter(Boolean).join(" و ");
      return `<code>${esc(d.sn)}</code>: ${vs.map((v) => Math.round(v)).join("/")} V${d.genHz ? ` · ${Math.round(d.genHz * 10) / 10} Hz` : ""}${bad ? ` ⚠️ ${bad}` : ""}`; }).join("\n");
    msgs.push({ sev: "bad", text: `${N}🛠️⛔ <b>المولد يعمل لكن الانفرتر رفضه</b> — لا يأخذ منه طاقة منذ حوالي 10 دقائق.\n${det}\nالأسباب المعتادة: جهد أو تردد المولد غير مستقر (الحاكم/AVR)، فاز ناقص، أو إعدادات مدخل GEN. تحقق من المولد.` });
  }
  if (!st.genRej && prev.genRej) msgs.push({ sev: "ok", text: gdev.length ? `${N}✅ الانفرتر قبل المولد وصار يأخذ منه طاقة (${Math.round((f.gen || 0) * 10) / 10} kW).` : `${N}✅ توقف المولد (انتهى تنبيه الرفض).` });
  const nv = genNoVolt(f, prev); Object.assign(st, nv.state);
  for (const m of nv.msgs) msgs.push({ sev: m.sev, text: N + m.text });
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
  const po = pvAllOff(f, prev, strAct, sun); Object.assign(st, po.state);
  const pn = pvNoProd(f, prev, sun); Object.assign(st, pn.state);
  for (const m of [...po.msgs, ...pn.msgs]) msgs.push({ sev: m.sev, text: N + m.text });
  return { msgs, state: st };
}
