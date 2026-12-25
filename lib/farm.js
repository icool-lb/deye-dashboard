// Farm extras for group pages: panel production vs real irradiance, per-input string check (voltage/current,
// parallel strings on one MPPT), and Tuya temperature/humidity sensors per site with alerts.
import { rpc } from "./db.js";
import { addDays, today, round, frameRows, dailyTotals } from "./deye.js";
import { stationLL, cellOf, irradiance, PR_REF } from "./weather.js";
import { stationHealth } from "./health.js";
import { climateRead, climateDevices } from "./tuya.js";
import { esc } from "./tg.js";

const hourNow = () => { const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date()).split(":"); return Number(p[0]) + Number(p[1]) / 60; };
const med = (a) => { const s = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

// today's hourly plane-of-array irradiance (W/m²) for the site, cached 20 min per grid cell
export async function gtiToday(ll) {
  const cell = cellOf(ll.lat, ll.lng), k = `gti:${cell}`, c = await rpc("get_setting", { k }).catch(() => null);
  if (c && c.d === today() && Date.now() - Date.parse(c.at) < 20 * 60e3) return c.h;
  const [la, ln] = cell.split(",");
  const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${la}&longitude=${ln}&hourly=global_tilted_irradiance&tilt=25&azimuth=0&forecast_days=1&timezone=Asia%2FBeirut`, { signal: AbortSignal.timeout(10000) });
  const j = await r.json(); const h = (j.hourly?.global_tilted_irradiance || []).map((v) => Number(v) || 0);
  await rpc("set_setting", { k, v: { d: today(), at: new Date().toISOString(), h } }).catch(() => {});
  return h;
}

// 30-day health (PR, soiling) cached 12 h per station
async function healthCached(st) {
  const k = `ghealth:${st.id}`, c = await rpc("get_setting", { k }).catch(() => null);
  if (c && Date.now() - Date.parse(c.at) < 12 * 3600e3) return c.v;
  let v = null;
  try { const h = await stationHealth(st); v = h.ok ? { pr: h.prNow, soiling: h.soilingPct, freeShare: h.freeShare, kwpWrong: h.kwpWrong, findings: (h.findings || []).slice(0, 3), approx: h.ll?.approx } : { reason: h.reason }; } catch (e) { v = { reason: e.message }; }
  await rpc("set_setting", { k, v: { at: new Date().toISOString(), v } }).catch(() => {});
  return v;
}

export async function pvPerf(st, flow) {
  const kwp = Number(st.installedCapacity) || 0, ll = await stationLL(st);
  const devs = flow.devices || [];
  let todayKwh = round(devs.reduce((s, d) => s + (Number(d.pvToday) || 0), 0), 1), socMaxToday = null;
  try { // today's frames: max SOC (was production limited by a full battery?) and kWh when the inverter gives none
    const fr = await frameRows(st.id, today(), today()); let e = 0;
    for (let i = 1; i < fr.length; i++) { const dt = Math.min(900, fr[i].ts - fr[i - 1].ts) / 3600; e += ((fr[i].pv || 0) + (fr[i - 1].pv || 0)) / 2 * dt; }
    const socs = fr.map((r) => r.soc).filter((v) => v !== null && v !== undefined); socMaxToday = socs.length ? Math.max(...socs) : null;
    if (!todayKwh && e > 0) todayKwh = round(e, 1);
  } catch (e) {}
  let h = []; try { h = await gtiToday(ll); } catch (e) {}
  const hn = hourNow(), H = Math.floor(hn);
  const gNow = h.length ? Math.round(h[H] ?? 0) : null;
  let soFar = 0; for (let i = 0; i < Math.min(H, h.length); i++) soFar += h[i]; if (h[H] !== undefined) soFar += h[H] * (hn - H);
  const expSoFar = kwp ? round((kwp * soFar / 1000) * PR_REF, 1) : null, expDay = kwp && h.length ? round((kwp * h.reduce((s, x) => s + x, 0) / 1000) * PR_REF, 0) : null;
  const expNow = kwp && gNow !== null ? round((kwp * gNow / 1000) * PR_REF, 1) : null;
  const curtailed = (flow.soc ?? 0) >= 96 && (flow.pv || 0) <= (flow.load || 0) + Math.max(1, (flow.load || 0) * 0.15) + Math.max(0, -(flow.bat || 0));
  // yesterday
  let y = null;
  try {
    const d = addDays(today(), -1), rows = (await rpc("daily", { station_id: Number(st.id), from: d, to: d })) || [], irr = await irradiance(ll.lat, ll.lng, d, d);
    let kwh = rows[0] ? Number(rows[0].pv_kwh) : null; const poa = irr[d]?.poa ?? null;
    if (kwh === null) { const t = (await dailyTotals(st.id, d, d))[0]; if (t && Number(t.generationValue) > 0) kwh = Number(t.generationValue); }
    const socMax = rows[0]?.soc_max ?? null;
    y = { kwh: kwh === null ? null : round(kwh, 0), poa, pr: kwh && poa && kwp ? round(kwh / (kwp * poa), 2) : null, socMax, limited: socMax !== null && Number(socMax) >= 98 };
  } catch (e) {}
  return { kwp, todayKwh, expSoFar, expDay, gNow, pvNow: flow.pv, expNow, ratioNow: expNow > 2 ? round(flow.pv / expNow, 2) : null, ratioToday: expSoFar > 3 ? round(todayKwh / expSoFar, 2) : null, curtailed, limitedToday: socMaxToday !== null && socMaxToday >= 97, socMaxToday, yesterday: y, health: await healthCached(st), approx: ll.approx };
}

// ---- strings (PV inputs) ----
// learned per inverter: highest current seen on each input in good sun when not curtailed (decays slowly), inputs ever active
async function learned(sn) { return (await rpc("get_setting", { k: `gstr:${sn}` }).catch(() => null)) || { maxA: {}, active: [] }; }
export async function stringCheck(flow, layout = {}, ctx = {}) {
  const good = (ctx.gNow ?? 0) >= 350 && !ctx.curtailed, day = (ctx.gNow ?? 0) >= 120;
  const out = [];
  for (const d of flow.devices || []) {
    const L = await learned(d.sn), lay = layout[d.sn] || {};
    const ins = (d.pvStrings || []).map((s) => ({ n: s.n, v: s.v ?? 0, a: s.a ?? 0, w: s.w ?? 0 }));
    let changed = false;
    for (const s of ins) {
      if (s.v > 150 && !L.active.includes(s.n)) { L.active.push(s.n); changed = true; }
      if (good && s.v > 150) { const prev = (L.maxA[s.n] || 0) * 0.997; if (s.a > prev) { L.maxA[s.n] = s.a; changed = true; } else if (prev !== L.maxA[s.n]) { L.maxA[s.n] = round(prev, 2); changed = true; } }
    }
    if (changed && ctx.persist !== false) await rpc("set_setting", { k: `gstr:${d.sn}`, v: L }).catch(() => {});
    const act = ins.filter((s) => L.active.includes(s.n) || s.v > 150 || lay[s.n]?.s);
    const mins = act.map((s) => L.maxA[s.n]).filter((x) => x > 2);
    const base = mins.length >= 2 ? Math.min(...mins) : null;
    const rows = act.map((s) => {
      const conf = lay[s.n] || {};
      const sCount = conf.s || (base && L.maxA[s.n] ? Math.max(1, Math.min(3, Math.round(L.maxA[s.n] / base))) : 1);
      return { ...s, strings: sCount, sSrc: conf.s ? "set" : base ? "learned" : "default", panels: conf.p || null };
    });
    const vMed = med(rows.filter((r) => r.v > 150).map((r) => r.v)), aMed = med(rows.filter((r) => r.v > 150).map((r) => r.a / r.strings));
    for (const r of rows) {
      r.state = "ok"; r.msg = "";
      if (r.v < 50) { if (day && vMed > 300) { r.state = "bad"; r.msg = "لا يوجد جهد — المجموعة مفصولة أو فيوز/MC4 مقطوع"; } else { r.state = "idle"; r.msg = day ? "" : "ليل"; } continue; }
      if (r.panels) { const pv = r.v / r.panels; if (pv < 26 || pv > 52) { r.state = "warn"; r.msg = `جهد اللوح ${round(pv, 1)}V غير منطقي لعدد ${r.panels} لوح — تحقق من عدد الألواح`; } }
      if (vMed && r.v < vMed * 0.85 && !r.panels) { r.state = "warn"; r.msg = "جهد أقل من باقي المجموعات — ربما لوح ناقص أو ديود معطّل"; }
      if (good && aMed > 1 && r.a / r.strings < aMed * 0.7) { r.state = "warn"; r.msg = (r.msg ? r.msg + " · " : "") + "تيار أقل من الباقي — تظليل أو اتساخ أو لوح/مجموعة معطّلة"; }
    }
    out.push({ sn: d.sn, inputs: rows, totalStrings: rows.reduce((s, r) => s + (r.v >= 50 || r.state === "bad" ? r.strings : 0), 0), parallel: rows.filter((r) => r.strings >= 2).map((r) => r.n), canJudge: good });
  }
  return { judged: good, reason: good ? null : ctx.curtailed ? "البطارية ممتلئة والإنتاج محدود بالاستهلاك — فحص التيار غير ممكن الآن، يُفحص الجهد فقط" : (ctx.gNow ?? 0) < 120 ? "الإشعاع ضعيف أو ليل — يُفحص الجهد فقط" : "إشعاع متوسط — يُفحص الجهد فقط", inverters: out };
}

// ---- climate sensors ----
export async function sensorList(cfg) { return cfg.sensors || []; }
export async function sensorCandidates(cfg) { // owner: sensors on Smart Life accounts attached to the group's stations
  const out = [];
  for (const s of cfg.sites) { try { for (const d of await climateDevices(s.id)) out.push({ ...d, acct: s.id, acctLabel: s.label }); } catch (e) {} }
  return out;
}
export async function sensorReadings(cfg) {
  const list = cfg.sensors || []; if (!list.length) return [];
  const k = `gsr:${cfg.slug}`, c = await rpc("get_setting", { k }).catch(() => null);
  let r = c && Date.now() - Date.parse(c.at) < 90e3 ? c.r : null;
  if (!r) { r = await climateRead(list.map((x) => x.dev)); await rpc("set_setting", { k, v: { at: new Date().toISOString(), r } }).catch(() => {}); }
  return list.map((x) => {
    const v = r[x.dev] || {};
    const hot = v.temp !== null && v.temp !== undefined && x.tmax && v.temp >= x.tmax, cold = v.temp !== null && v.temp !== undefined && x.tmin && v.temp <= x.tmin, wet = v.hum !== null && v.hum !== undefined && x.hmax && v.hum >= x.hmax;
    return { ...x, ...v, hot, cold, wet, state: v.error || v.online === false ? "off" : hot || cold || wet ? "bad" : "ok" };
  });
}
export function sensorDiff(cfg, rd, prev = {}) {
  const msgs = [], st = {};
  for (const s of rd) {
    const p = prev[s.dev] || {}, n = { hot: !!s.hot, cold: !!s.cold, wet: !!s.wet, off: s.state === "off", lowBat: typeof s.battery === "number" ? s.battery <= 15 : s.battery === "low" };
    // re-arm with hysteresis (1°C / 3%)
    if (p.hot && !n.hot && s.tmax && s.temp > s.tmax - 1) n.hot = true;
    if (p.cold && !n.cold && s.tmin && s.temp < s.tmin + 1) n.cold = true;
    if (p.wet && !n.wet && s.hmax && s.hum > s.hmax - 3) n.wet = true;
    const site = cfg.sites.find((x) => String(x.id) === String(s.site))?.label || "", N = `<b>${esc(cfg.title)} — ${esc(site)}</b>\n`, nm = esc(s.name);
    if (p.seen) {
      if (n.hot && !p.hot) msgs.push({ site, text: `${N}🔥 <b>حرارة مرتفعة في ${nm}</b>: ${s.temp}°C (الحد ${s.tmax}°C)${s.hum != null ? ` · رطوبة ${s.hum}%` : ""}\nشغّل التهوئة/التبريد فوراً.` });
      if (!n.hot && p.hot) msgs.push({ site, text: `${N}✅ عادت حرارة ${nm} طبيعية (${s.temp}°C).` });
      if (n.cold && !p.cold) msgs.push({ site, text: `${N}❄️ <b>حرارة منخفضة في ${nm}</b>: ${s.temp}°C (الحد ${s.tmin}°C)\nتحقق من التدفئة.` });
      if (!n.cold && p.cold) msgs.push({ site, text: `${N}✅ عادت حرارة ${nm} طبيعية (${s.temp}°C).` });
      if (n.wet && !p.wet) msgs.push({ site, text: `${N}💧 <b>رطوبة مرتفعة في ${nm}</b>: ${s.hum}% (الحد ${s.hmax}%)` });
      if (!n.wet && p.wet) msgs.push({ site, text: `${N}✅ عادت رطوبة ${nm} طبيعية (${s.hum}%).` });
      if (n.off && !p.off) msgs.push({ site, text: `${N}📡 حساس ${nm} غير متصل — تحقق من البطارية أو الواي فاي.` });
      if (!n.off && p.off) msgs.push({ site, text: `${N}✅ عاد حساس ${nm} للاتصال.` });
      if (n.lowBat && !p.lowBat) msgs.push({ site, text: `${N}🪫 بطارية حساس ${nm} ضعيفة — بدّلها قريباً.` });
    }
    st[s.dev] = { ...n, seen: true };
  }
  return { msgs, state: st };
}

// ---- daily counters per site (every 5 min from the alert cron): EDL hours, generator hours/starts/kWh, outage minutes ----
const dNow = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut" }).format(new Date());
export async function accumulate(id, flow) {
  const k = `gday:${id}`, a = (await rpc("get_setting", { k }).catch(() => null)) || { days: {} };
  const d = dNow(), now = Date.now(), fresh = flow.ts && now / 1000 - flow.ts < 40 * 60;
  const dt = a.last ? Math.min(10, (now - a.last) / 60e3) : 0;
  const t = (a.days[d] ||= { grid: 0, gen: 0, starts: 0, out: 0, outs: 0, genKwh: 0, peak: 0, pv: 0 });
  if (fresh && dt > 0) {
    const genOn = flow.gridIsGen ? flow.gridOn : flow.genOn, gridOn = !flow.gridIsGen && flow.gridOn;
    const outs = (flow.devices || []).map((x) => (x.loadV && x.loadV.length ? Math.max(...x.loadV) : null)).filter((v) => v !== null);
    const noOut = outs.length ? outs.every((v) => v < 150) : false;
    if (gridOn) t.grid += dt;
    if (genOn) { t.gen += dt; t.genKwh += Math.max(0, flow.gridIsGen ? flow.grid || 0 : flow.gen || 0) * dt / 60; }
    if (genOn && a.genOn === false) t.starts++;
    if (noOut) { t.out += dt; if (!a.noOut) t.outs++; }
    a.genOn = genOn; a.noOut = noOut;
    t.peak = Math.max(t.peak, flow.load || 0);
    // the inverter's own daily counters when it reports them
    const invGen = (flow.devices || []).reduce((s, x) => s + (Number(x.genToday) || 0), 0), invPv = (flow.devices || []).reduce((s, x) => s + (Number(x.pvToday) || 0), 0);
    if (invGen > 0) t.genKwhInv = Math.round(invGen * 10) / 10;
    if (invPv > 0) t.pv = Math.round(invPv * 10) / 10;
  }
  a.last = now;
  const keep = Object.keys(a.days).sort().slice(-62); a.days = Object.fromEntries(keep.map((x) => [x, a.days[x]]));
  await rpc("set_setting", { k, v: a }).catch(() => {});
  return a;
}
export async function counters(id, fuel = {}) {
  const a = (await rpc("get_setting", { k: `gday:${id}` }).catch(() => null)) || { days: {} };
  const lpk = Number(fuel.lPerKwh) || 0.3, price = Number(fuel.price) || 1;
  const d = dNow(), m = d.slice(0, 7);
  const genK = (t) => (t.genKwhInv ?? t.genKwh) || 0;
  const sum = (list, f) => list.reduce((s, t) => s + f(t), 0);
  const mon = Object.entries(a.days).filter(([x]) => x.startsWith(m)).map(([, t]) => t), T = a.days[d] || { grid: 0, gen: 0, starts: 0, out: 0, outs: 0, genKwh: 0, pv: 0 };
  const r1 = (v) => Math.round(v * 10) / 10;
  // solar production this month from the synced daily table (complete even before the counters started) + today
  let pvMonth = sum(mon, (t) => t.pv || 0);
  try {
    const y = addDays(d, -1);
    if (y >= `${m}-01`) {
      const ck = `gpvm:${id}:${y}`, cached = await rpc("get_setting", { k: ck }).catch(() => null);
      let past = cached?.v;
      if (past === undefined || past === null) { // Deye's own daily totals for the month, cached for the day
        const items = await dailyTotals(id, `${m}-01`, y);
        past = items.reduce((s2, t2) => s2 + (Number(t2.generationValue) || 0), 0);
        if (!past) { const rows = (await rpc("daily", { station_id: Number(id), from: `${m}-01`, to: y })) || []; past = rows.reduce((s2, r) => s2 + (Number(r.pv_kwh) || 0), 0); }
        await rpc("set_setting", { k: ck, v: { v: past } }).catch(() => {});
      }
      if (past > 0) pvMonth = past + (T.pv || 0);
    }
  } catch (e) {}
  return {
    since: Object.keys(a.days).sort()[0] || d, lpk, price,
    today: { gridH: r1(T.grid / 60), genH: r1(T.gen / 60), starts: T.starts, outMin: Math.round(T.out), outs: T.outs, genKwh: r1(genK(T)), liters: r1(genK(T) * lpk), usd: r1(genK(T) * lpk * price), peak: r1(T.peak || 0) },
    month: { days: mon.length, gridH: r1(sum(mon, (t) => t.grid) / 60), genH: r1(sum(mon, (t) => t.gen) / 60), starts: sum(mon, (t) => t.starts), outMin: Math.round(sum(mon, (t) => t.out)), genKwh: Math.round(sum(mon, genK)), liters: Math.round(sum(mon, genK) * lpk), usd: Math.round(sum(mon, genK) * lpk * price), pvKwh: Math.round(pvMonth), savedL: Math.round(pvMonth * lpk), savedUsd: Math.round(pvMonth * lpk * price) },
  };
}
