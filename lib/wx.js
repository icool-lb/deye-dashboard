// Site weather: 30 days back (thunderstorm history from the weather model) + 14 days of forecast,
// joined with the system's daily PV/load history to forecast PV, load and backup (generator/grid) need,
// and to raise weather alerts. Source: Open-Meteo (free, global).
import { stationList, addDays, today, round } from "./deye.js";
import { rpc } from "./db.js";
import { stationLL, TILT, AZIMUTH } from "./weather.js";
import { siteLightning, lightningProvider } from "./lightning.js";
import { systemInfo } from "./devhist.js";

const HOURLY = "weather_code,cape,global_tilted_irradiance,precipitation,wind_gusts_10m,temperature_2m";
const DAILY = "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_gusts_10m_max,sunshine_duration";
export const PAST = 30, FWD = 15;

// one or many points → array of Open-Meteo responses
export async function omFetch(points, past = PAST, fwd = FWD) {
  const out = [];
  for (let i = 0; i < points.length; i += 20) {
    const p = points.slice(i, i + 20);
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${p.map((x) => x.lat.toFixed(3)).join(",")}&longitude=${p.map((x) => x.lng.toFixed(3)).join(",")}&hourly=${HOURLY}&daily=${DAILY}&tilt=${TILT}&azimuth=${AZIMUTH}&past_days=${past}&forecast_days=${fwd}&timezone=Asia%2FBeirut`;
    const r = await fetch(url); if (!r.ok) throw new Error(`Open-Meteo ${r.status}`);
    const j = await r.json(); out.push(...(Array.isArray(j) ? j : [j]));
  }
  return out;
}

export function wxDays(j) {
  const d = j.daily || {}, h = j.hourly || {}, out = {};
  (d.time || []).forEach((t, i) => {
    out[t] = { date: t, code: d.weather_code?.[i] ?? null, tmax: d.temperature_2m_max?.[i] ?? null, tmin: d.temperature_2m_min?.[i] ?? null,
      rain: round(d.precipitation_sum?.[i] || 0, 1), gust: Math.round(d.wind_gusts_10m_max?.[i] || 0), sunH: round((d.sunshine_duration?.[i] || 0) / 3600, 1),
      poa: 0, thunderH: 0, thunderAt: [], capeMax: 0, hail: false };
  });
  (h.time || []).forEach((t, i) => {
    const o = out[t.slice(0, 10)]; if (!o) return;
    o.poa += (Number(h.global_tilted_irradiance?.[i]) || 0) / 1000;
    const c = h.weather_code?.[i];
    if (c >= 95) { o.thunderH++; o.thunderAt.push(t.slice(11, 16)); if (c === 96 || c === 99) o.hail = true; }
    o.capeMax = Math.max(o.capeMax, Math.round(h.cape?.[i] || 0));
  });
  for (const o of Object.values(out)) o.poa = round(o.poa, 2);
  return out;
}

const dow = (d) => new Date(d + "T12:00:00Z").getUTCDay();
const tmean = (w) => (w && w.tmax !== null && w.tmin !== null ? (w.tmax + w.tmin) / 2 : null);
function solve3(A, b) { // Gaussian elimination
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < 3; c++) {
    let p = c; for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-9) return null; [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < 3; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[3] / M[i][i]);
}
const q = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null; };

// load model: kWh = dowFactor × (a + b·CDD + c·HDD); PV model: kWh = k × POA
export function buildModel(rows, W) {
  const T = today();
  const L = rows.filter((r) => Number(r.load_kwh) > 0);
  const recent = L.filter((r) => r.date >= addDays(T, -28));
  const med = (x) => q(x, 0.5);
  const all = med((recent.length >= 7 ? recent : L).map((r) => Number(r.load_kwh)));
  // base load per weekday = median of the last 4 weeks (schools/shops differ a lot by weekday)
  const base = {};
  for (let k = 0; k < 7; k++) { const x = recent.filter((r) => dow(r.date) === k).map((r) => Number(r.load_kwh)); base[k] = x.length >= 2 ? med(x) : all; }
  // temperature sensitivity on the ratio to the weekday base
  const pts = recent.map((r) => ({ y: Number(r.load_kwh) / (base[dow(r.date)] || 1), t: tmean(W[r.date]) })).filter((p) => p.t !== null && isFinite(p.y));
  let a = 1, b = 0, c = 0;
  const useC = pts.filter((p) => p.t - 22 > 1).length >= 5, useH = pts.filter((p) => 16 - p.t > 1).length >= 5;
  if (pts.length >= 10 && (useC || useH)) {
    const X = pts.map((p) => [1, useC ? Math.max(0, p.t - 22) : 0, useH ? Math.max(0, 16 - p.t) : 0]);
    const A = [0, 1, 2].map((i) => [0, 1, 2].map((j) => X.reduce((s, x) => s + x[i] * x[j], 0) + (i === j && i > 0 ? 1 : 0)));
    const B = [0, 1, 2].map((i) => X.reduce((s, x, n) => s + x[i] * pts[n].y, 0));
    const sol = solve3(A, B);
    if (sol && sol[0] > 0.3) [a, b, c] = [sol[0], Math.min(0.15, Math.max(0, sol[1])), Math.min(0.15, Math.max(0, sol[2]))];
  }
  // PV yield per kWh/m² — from the higher-demand days (less curtailment by a full battery)
  const loadMed = med(L.map((r) => Number(r.load_kwh))) || 0;
  const pvDays = rows.filter((r) => Number(r.pv_kwh) > 0 && W[r.date]?.poa > 1.5);
  const busy = pvDays.filter((r) => Number(r.load_kwh) >= loadMed);
  const k = med((busy.length >= 5 ? busy : pvDays).map((r) => Number(r.pv_kwh) / W[r.date].poa));
  const loadOf = (d) => { if (all === null) return null; const t = tmean(W[d]); return Math.max(0, (base[dow(d)] ?? all) * (a + (t === null ? 0 : b * Math.max(0, t - 22) + c * Math.max(0, 16 - t)))); };
  return { avgLoad: all && round(all, 1), baseByDow: Object.fromEntries(Object.entries(base).map(([k2, v]) => [k2, v && round(v, 1)])), coolPerDeg: round(b * all, 1), heatPerDeg: round(c * all, 1), kPv: k && round(k, 1), samples: recent.length, loadOf, pvOf: (d) => (k && W[d] ? k * W[d].poa : null) };
}

const WD = ["الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
export const dayName = (d) => `${WD[dow(d)]} ${d.slice(8, 10)}/${d.slice(5, 7)}`;

// alerts for the forecast days
export function wxAlerts(days, ctx) {
  const T = today(), fut = days.filter((d) => d.date >= T);
  const out = [];
  const add = (code, sev, from, to, ar, cust) => out.push({ code, sev, from, to: to || from, ar, cust: cust || null });
  const span = (a) => (a.length > 1 ? `${dayName(a[0].date)} → ${dayName(a[a.length - 1].date)}` : dayName(a[0].date));
  // consecutive groups
  const groups = (pred) => { const g = []; let cur = []; for (const d of fut) { if (pred(d)) cur.push(d); else { if (cur.length) g.push(cur); cur = []; } } if (cur.length) g.push(cur); return g; };
  for (const g of groups((d) => d.thunderH > 0 || (d.capeMax >= 1200 && d.rain >= 5))) {
    const hail = g.some((d) => d.hail), sure = g.some((d) => d.thunderH > 0);
    add("STORM", sure ? "high" : "med", g[0].date, g[g.length - 1].date,
      `${sure ? "⛈️ عواصف رعدية متوقعة" : "🌩️ أجواء غير مستقرة واحتمال عواصف"} ${span(g)}${hail ? " مع احتمال بَرَد" : ""}${g[0].thunderAt.length ? ` (من حوالي ${g[0].thunderAt[0]})` : ""}. تأكد من التأريض وحماية SPD، واشحن البطارية مسبقاً.`,
      `${sure ? "⛈️ عواصف رعدية متوقعة" : "🌩️ احتمال عواصف رعدية"} ${span(g)}${hail ? " مع بَرَد" : ""}. ننصح بفصل الأجهزة الحساسة وقت البرق وعدم لمس الألواح أو الكابلات.`);
  }
  for (const g of groups((d) => d.gust >= 70)) { const mx = Math.max(...g.map((d) => d.gust)); add("WIND", mx >= 90 ? "high" : "med", g[0].date, g[g.length - 1].date, `💨 رياح قوية حتى ${mx} كم/س ${span(g)} — افحص تثبيت الألواح والهيكل.`, `💨 رياح قوية حتى ${mx} كم/س ${span(g)}.`); }
  for (const d of fut.filter((x) => x.code >= 71 && x.code <= 77 || x.code === 85 || x.code === 86)) add("SNOW", "med", d.date, d.date, `❄️ ثلج متوقع ${dayName(d.date)} — الإنتاج شبه معدوم حتى تنظيف الألواح.`, `❄️ ثلج متوقع ${dayName(d.date)}، الإنتاج الشمسي سيكون ضعيفاً جداً.`);
  for (const d of fut.filter((x) => x.rain >= 30)) add("RAIN", "low", d.date, d.date, `🌧️ أمطار غزيرة ${d.rain} مم ${dayName(d.date)} — تأكد من عدم تسرب المياه لغرفة الكهرباء والعلب.`);
  for (const g of groups((d) => d.tmax >= 35)) add("HEAT", "low", g[0].date, g[g.length - 1].date, `🌡️ حر شديد حتى ${Math.max(...g.map((d) => d.tmax))}° ${span(g)} — حمل تكييف أعلى${ctx.model?.coolPerDeg ? ` (≈ +${round(ctx.model.coolPerDeg, 1)} kWh لكل درجة فوق 22°)` : ""}، وتهوية الانفرتر مهمة.`);
  for (const g of groups((d) => d.tmin <= 3)) add("COLD", "low", g[0].date, g[g.length - 1].date, `🥶 برد حتى ${Math.min(...g.map((d) => d.tmin))}° ${span(g)} — أحمال تدفئة أعلى${ctx.model?.heatPerDeg ? ` (≈ +${round(ctx.model.heatPerDeg, 1)} kWh لكل درجة تحت 16°)` : ""}. بطاريات الليثيوم لا تشحن تحت 0° إذا كانت في مكان مكشوف.`);
  // low sun streaks vs. recent normal
  const med = q(days.filter((d) => d.date < T && d.poa > 0).map((d) => d.poa), 0.5);
  if (med) for (const g of groups((d) => d.poa < med * 0.55)) if (g.length >= 2 || g[0].poa < med * 0.35)
    add("CLOUDY", g.length >= 3 ? "high" : "med", g[0].date, g[g.length - 1].date, `☁️ ${g.length > 1 ? `${g.length} أيام غائمة متتالية` : "يوم غائم جداً"} ${span(g)} — الإشعاع ${Math.round((g.reduce((s, d) => s + d.poa, 0) / g.length / med) * 100)}% من المعتاد.`,
      `☁️ ${g.length > 1 ? `${g.length} أيام غائمة` : "يوم غائم"} ${span(g)}، الإنتاج الشمسي سيكون أقل من المعتاد. خفّف الأحمال الكبيرة (سخان، غسالة، مكيفات) وأجّلها لوقت الشمس.`);
  // backup need from the PV/load forecast
  // only for generator-backed systems with a known battery (grid import at night is normal on grid-backed homes)
  const need = ctx.backup === "gen" && ctx.batteryKwh ? fut.filter((d) => d.backupKwh >= Math.max(2, (ctx.model?.avgLoad || 0) * 0.1)) : [];
  for (const g of groups((d) => need.includes(d))) {
    const tot = g.reduce((s, d) => s + d.backupKwh, 0);
    add("BACKUP", tot >= (ctx.model?.avgLoad || 10) ? "high" : "med", g[0].date, g[g.length - 1].date,
      `🔌 توقع تشغيل المولد ${span(g)}: حوالي ${Math.round(tot)} kWh (الإنتاج المتوقع أقل من الاستهلاك المتوقع${ctx.batteryKwh ? " بعد البطارية" : ""}).`,
      `🔌 الإنتاج الشمسي المتوقع ${span(g)} أقل من استهلاكك المعتاد؛ قد يعمل المولد. ننصح بتخفيف الاستهلاك ليلاً وتشغيل الأحمال الكبيرة في الظهر.`);
  }
  const rank = { high: 0, med: 1, low: 2 };
  return out.sort((x, y) => x.from.localeCompare(y.from) || rank[x.sev] - rank[y.sev]);
}

// sequential daily energy balance with the battery as a buffer (approximation)
export function forecastBalance(days, model, batteryKwh) {
  const cap = Number(batteryKwh) || 0; let E = cap * 0.5;
  for (const d of days) {
    d.loadExp = model.loadOf(d.date) !== null ? round(model.loadOf(d.date), 1) : null;
    d.pvExp = model.pvOf(d.date) !== null ? round(model.pvOf(d.date), 1) : null;
    if (d.date < today() || d.loadExp === null || d.pvExp === null) continue;
    const bal = d.pvExp - d.loadExp;
    let backup = 0;
    if (cap) { E += bal; if (E > cap) E = cap; if (E < cap * 0.1) { backup = cap * 0.1 - E; E = cap * 0.1; } }
    else backup = Math.max(0, -bal);
    d.balance = round(bal, 1); d.backupKwh = round(backup, 1);
  }
  return days;
}

export async function systemWeather(id, opts = {}) {
  const st = (await stationList()).find((s) => String(s.id) === String(id));
  if (!st) throw new Error("النظام غير موجود");
  const [ll, file] = await Promise.all([stationLL(st), rpc("sfile_get", { station_id: Number(id) }).then((r) => r?.data || {}).catch(() => ({}))]);
  const [om] = await omFetch([ll]);
  const W = wxDays(om);
  const T = today();
  const rows = (await rpc("daily", { station_id: Number(id), from: addDays(T, -42), to: addDays(T, -1) }).catch(() => [])) || [];
  const R = Object.fromEntries(rows.map((r) => [r.date, r]));
  const model = buildModel(rows, W);
  let batteryKwh = Number(file.batteryKwh) || null, battSrc = batteryKwh ? "file" : null;
  if (!batteryKwh) {
    const c = await rpc("get_setting", { k: `batt:${id}` }).catch(() => null);
    if (c?.kwh && Date.now() - Date.parse(c.at) < 7 * 86400e3) { batteryKwh = c.kwh; battSrc = "inverter"; }
    else { try { const inf = await systemInfo(id); if (inf.batteryKwh) { batteryKwh = round(inf.batteryKwh, 1); battSrc = "inverter"; rpc("set_setting", { k: `batt:${id}`, v: { kwh: batteryKwh, at: new Date().toISOString() } }).catch(() => {}); } } catch (e) {} }
  }
  const backup = rows.some((r) => Number(r.import_kwh) > 0.5) ? "grid" : "gen";
  const days = Object.values(W).filter((d) => d.date >= addDays(T, -14)).map((d) => {
    const r = R[d.date];
    return { ...d, past: d.date < T, pv: r ? round(Number(r.pv_kwh), 1) : null, load: r ? round(Number(r.load_kwh), 1) : null, imp: r ? round(Number(r.import_kwh), 1) : null, socMin: r?.soc_min ?? null };
  });
  forecastBalance(days, model, batteryKwh);
  const ctx = { model, batteryKwh, backup };
  const alerts = wxAlerts(days, ctx);
  const thunder30 = Object.values(W).filter((d) => d.date < T && d.date >= addDays(T, -PAST) && (d.thunderH > 0 || d.hail)).map((d) => ({ date: d.date, hours: d.thunderH, at: d.thunderAt, hail: d.hail, rain: d.rain }));
  let lightning = { provider: lightningProvider() };
  if (opts.lightning !== false && lightning.provider) { try { lightning = await siteLightning(id, ll.lat, ll.lng, 30, 10); } catch (e) { lightning = { provider: lightning.provider, error: e.message }; } }
  const { loadOf, pvOf, ...m } = model;
  return { id: String(id), name: file.customerName || st.name, kwp: Number(st.installedCapacity) || null, batteryKwh, battSrc, backup, lat: ll.lat, lng: ll.lng, approxLocation: ll.approx, at: new Date().toISOString(), model: m, days, alerts, thunder30, lightning };
}
