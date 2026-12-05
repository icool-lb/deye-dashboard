// Generator-reduction study: replay the last N days of real 5-min data with hourly irradiance,
// calibrate a battery/PV/generator model to what really happened, then test upgrades
// (generator settings, more batteries, more PV, lower night load) and estimate savings and payback.
import { systemInfo, lastDays, invHistory, pool, localHour, localDate, localDow } from "./devhist.js";
import { stationLL } from "./weather.js";

const r0 = (v) => Math.round(v), r1 = (v) => Math.round(v * 10) / 10;

async function hourlyGti(lat, lng, days) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&past_days=${Math.min(92, days + 1)}&forecast_days=1&hourly=global_tilted_irradiance&tilt=25&azimuth=0&timezone=UTC`;
  const j = await (await fetch(url)).json();
  const G = {}; (j.hourly?.time || []).forEach((t, i) => { const v = j.hourly.global_tilted_irradiance[i]; if (v !== null) G[Date.parse(t + ":00Z") / 1000] = v; });
  return G;
}

// merge inverters into one 5-min series (kW, SOC%), filling an inverter that is briefly missing
function mergeSeries(info, per) {
  const bins = new Map();
  per.forEach((p, idx) => { for (const o of p.F) { const b = Math.floor(o.t / 300); const m = bins.get(b) || []; m[idx] = o; bins.set(b, m); } });
  const keys = [...bins.keys()].sort((a, b) => a - b), n = per.length, last = [], S = [];
  for (const b of keys) {
    const m = bins.get(b); let L = 0, P = 0, B = 0, G = 0, I = 0, soc = [], got = 0;
    for (let i = 0; i < n; i++) {
      let o = m[i]; if (o) last[i] = { o, b }; else if (last[i] && b - last[i].b <= 2) o = last[i].o;
      if (!o) continue; got++; const k = info.inverters[i].keys;
      L += (o[k.loadP] || 0) / 1000; P += (o[k.pvP] || 0) / 1000; B += (o[k.batP] || 0) / 1000; G += Math.max(0, o[k.genP] || 0) / 1000; I += Math.max(0, o[k.gridP] || 0) / 1000;
      if (o[k.soc] !== null && o[k.soc] !== undefined) soc.push(o[k.soc]);
    }
    if (!got) continue; const sc = n / got; // missing inverter assumed to share like the others
    const t = b * 300;
    S.push({ t, L: L * sc, PV: P * sc, B: B * sc, G: G * sc, I: I * sc, soc: soc.length ? soc.reduce((a, c) => a + c, 0) / soc.length : null, socMin: soc.length ? Math.min(...soc) : null, hr: localHour(t), date: localDate(t), dow: localDow(t) });
  }
  return S;
}

function simulate(S, o) {
  const { cap, lo, stopAM, stopPM, sun, gmax, cmaxC } = o;
  let E = 0.6 * cap, gen = 0, genH = 0, starts = 0, on = false, curt = 0; const days = {}, gd = {};
  const eff = 0.95, cmax = cmaxC * cap, LO = lo * cap, dt = 1 / 12;
  for (const x of S) {
    const L = x.L * (o.nightK && (x.hr >= 17 || x.hr < 7) ? o.nightK : 1), P = x.P * (o.pvK || 1);
    const soc = E / cap; days[x.date] = Math.min(days[x.date] ?? 1, soc);
    if (!on && E <= LO + 1e-6) { on = true; starts++; }
    const tgt = (x.hr >= 4 && x.hr < 13 ? stopAM : stopPM) * cap;
    if (on && (E >= tgt - 0.01 || (sun && P >= L + 1 && E > LO + 0.05 * cap))) on = false;
    if (on) {
      const want = Math.min(cmax, Math.max(0, (tgt - E) / dt / eff));
      const g = Math.min(gmax, Math.max(0, L + want - P)); const c = Math.min(P + g - L, cmax, (cap - E) / dt / eff);
      E += c > 0 ? c * eff * dt : c * dt; gen += g * dt; genH += dt; gd[x.date] = 1; continue;
    }
    const net = P - L;
    if (net >= 0) { const c = Math.min(net, cmax, (cap - E) / dt / eff); E += c * eff * dt; curt += (net - c) * dt; }
    else { const d = Math.min(-net, Math.max(0, (E - LO) / dt)); E -= d * dt; const u = -net - d; if (u > 1e-6) { gen += u * dt; genH += dt; gd[x.date] = 1; if (!on) { on = true; starts++; } } }
  }
  const mins = Object.values(days);
  return { gen, genH, starts, genDays: Object.keys(gd).length, curt, avgMinSoc: mins.length ? mins.reduce((a, b) => a + b, 0) / mins.length : null };
}

export async function upgradeStudy(id, q = {}) {
  const days = Math.min(30, Math.max(7, Number(q.days) || 14));
  const price = { diesel: Number(q.diesel) || 1.05, lpk: Number(q.lpk) || 0.3, bat: Number(q.bat) || 220, pv: Number(q.pv) || 450 };
  const info = await systemInfo(id);
  if (!info.inverters.length) throw new Error("لا يوجد انفرتر في هذا النظام");
  const D = lastDays(days + 1).slice(0, -1); // full days only
  const [per, ll] = await Promise.all([
    pool(info.inverters, 2, async (inv) => { const k = inv.keys; return { F: await invHistory(inv.sn, D, [k.loadP, k.pvP, k.batP, k.soc, k.genP, k.gridP]) }; }),
    stationLL({ id, locationLat: info.lat, locationLng: info.lng }),
  ]);
  const S = mergeSeries(info, per);
  if (S.length < 288 * 3) throw new Error("بيانات غير كافية للدراسة");
  const G = await hourlyGti(ll.lat, ll.lng, days).catch(() => ({}));
  const gti = (t) => { const h = Math.floor(t / 3600) * 3600; const a = G[h + 3600], b = G[h + 7200]; if (a === undefined || b === undefined) return null; const f = (t - h) / 3600; return a * (1 - f) + b * f; };
  // calibrate PV potential (kW per W/m²) on hours where PV was not limited
  let sp = 0, sg = 0; for (const x of S) { x.g = gti(x.t); if (x.g > 250 && x.G < 0.3 && (x.soc ?? 100) < 85 && x.hr > 9.5 && x.hr < 14.5) { sp += x.PV; sg += x.g; } }
  const kpv = sg > 0 ? sp / sg : null;
  for (const x of S) x.P0 = Math.max(x.PV, kpv && x.g !== null ? kpv * x.g : x.PV);
  const span = S.length / 288, toMonth = 30 / span;
  const sum = (f) => S.reduce((a, x) => a + f(x), 0) / 12;
  const actual = { load: sum((x) => x.L), pv: sum((x) => x.PV), pvPotential: sum((x) => x.P0), gen: sum((x) => x.G), grid: sum((x) => x.I), genH: S.filter((x) => x.G > 0.3).length / 12 };
  let st = 0, p = false; for (const x of S) { const on = x.G > 0.3; if (on && !p) st++; p = on; } actual.starts = st;
  // observed generator start SOC (median)
  const startSoc = []; p = false; for (const x of S) { const on = x.G > 0.3; if (on && !p && x.socMin !== null) startSoc.push(x.socMin); p = on; }
  startSoc.sort((a, b) => a - b);
  const lo0 = Math.min(0.4, Math.max(0.05, (startSoc.length ? startSoc[Math.floor(startSoc.length / 2)] : 15) / 100));
  const cap0 = info.batteryKwh || 10;
  const ratedKw = info.inverters.reduce((a, v) => a + (v.ratedW || 0), 0) / 1000 || 10;
  const gmax = Math.max(ratedKw, ...S.map((x) => x.G)) || ratedKw;
  const cmaxC = info.inverters.some((v) => v.hv) ? 0.45 : 0.5;
  const backup = actual.gen >= actual.grid * 0.3 ? "gen" : "grid";
  const actBackup = backup === "gen" ? actual.gen : actual.gen + actual.grid;
  // calibration: PV scale a and usable-capacity factor ce reproducing real generator energy and starts
  let best = { a: 0.95, ce: 0.9, err: 1e9 };
  const base = (a, ce) => { for (const x of S) x.P = x.P0 * a; return simulate(S, { cap: cap0 * ce, lo: lo0, stopAM: 0.95, stopPM: 0.95, sun: false, gmax, cmaxC }); };
  if (actBackup > actual.load * 0.02) {
    for (const a of [0.75, 0.8, 0.85, 0.9, 0.95, 1]) for (const ce of [0.6, 0.7, 0.8, 0.9, 1]) {
      const r = base(a, ce); const err = Math.abs(r.gen - actBackup) / (actBackup || 1) + Math.abs(r.starts - actual.starts) / Math.max(3, actual.starts);
      if (err < best.err) best = { a, ce, err, r };
    }
  } else best.r = base(best.a, best.ce);
  for (const x of S) x.P = x.P0 * best.a;
  const simBase = best.r.gen || 0, scale = simBase > 1 ? actBackup / simBase : 1;
  const capE = cap0 * best.ce;
  const mk = (name, nameAr, o, add = {}) => {
    const r = simulate(S, { cap: capE + (add.bat || 0), lo: o.lo ?? lo0, stopAM: o.stopAM ?? 0.45, stopPM: o.stopPM ?? 0.5, sun: o.sun ?? true, gmax, cmaxC, pvK: add.pvK, nightK: add.nightK });
    const genM = r.gen * scale * toMonth, cut = Math.max(0, actBackup * toMonth - genM);
    const capex = (add.bat || 0) * price.bat + (add.kwp || 0) * price.pv;
    const saveL = cut * price.lpk, save$ = saveL * price.diesel;
    return { name, nameAr, addBatKwh: r1(add.bat || 0), addKwp: r1(add.kwp || 0), genKwhMonth: r0(genM), genHoursMonth: r1(r.genH * toMonth), startsMonth: r0(r.starts * toMonth), genDaysMonth: r0(r.genDays * toMonth), avgMinSoc: r.avgMinSoc === null ? null : r0(r.avgMinSoc * 100), reductionPct: actBackup > 0 ? r0((cut / (actBackup * toMonth)) * 100) : 0, fuelSavedL: r0(saveL), saveUsdMonth: r0(save$), capexUsd: r0(capex), paybackMonths: capex > 0 && save$ > 0 ? r1(capex / save$) : null };
  };
  const kwp = info.kwp || r1(kpv ? kpv * 1000 / 0.8 : ratedKw);
  const sc = [
    mk("Current behaviour (model)", "الوضع الحالي (النموذج)", { stopAM: 0.95, stopPM: 0.95, sun: false }),
    mk("Generator charges to 45–50% only", "المولد يشحن حتى 45–50% فقط", {}),
    mk("+ start SOC 5% lower", "+ تشغيل المولد أدنى بـ 5%", { lo: Math.max(0.08, lo0 - 0.05) }),
    mk(`+ battery ${r0(cap0 * 0.25)} kWh`, `+ بطارية ${r0(cap0 * 0.25)} kWh`, {}, { bat: cap0 * 0.25 }),
    mk(`+ battery ${r0(cap0 * 0.5)} kWh`, `+ بطارية ${r0(cap0 * 0.5)} kWh`, {}, { bat: cap0 * 0.5 }),
    mk(`+ battery ${r0(cap0)} kWh`, `+ بطارية ${r0(cap0)} kWh`, {}, { bat: cap0 }),
    mk(`+ PV ${r1(kwp * 0.2)} kWp`, `+ ألواح ${r1(kwp * 0.2)} kWp`, {}, { pvK: 1.2, kwp: kwp * 0.2 }),
    mk(`+ PV ${r1(kwp * 0.4)} kWp`, `+ ألواح ${r1(kwp * 0.4)} kWp`, {}, { pvK: 1.4, kwp: kwp * 0.4 }),
    mk(`+ PV ${r1(kwp * 0.6)} kWp`, `+ ألواح ${r1(kwp * 0.6)} kWp`, {}, { pvK: 1.6, kwp: kwp * 0.6 }),
    mk(`+ PV ${r1(kwp * 0.4)} kWp + battery ${r0(cap0 * 0.5)} kWh`, `+ ألواح ${r1(kwp * 0.4)} kWp + بطارية ${r0(cap0 * 0.5)} kWh`, {}, { pvK: 1.4, kwp: kwp * 0.4, bat: cap0 * 0.5 }),
    mk("Night load −20%", "تخفيض الحمل الليلي 20%", {}, { nightK: 0.8 }),
  ];
  // night/day load profile and energy balance
  const wk = S.filter((x) => x.dow >= 1 && x.dow <= 5);
  const byDay = {}; for (const x of S) { const d = byDay[x.date] || (byDay[x.date] = { L: 0, P0: 0, night: 0 }); d.L += x.L / 12; d.P0 += x.P0 * best.a / 12; if (x.hr >= 17 || x.hr < 7) d.night += x.L / 12; }
  const dv = Object.values(byDay), avg = (f) => dv.reduce((a, d) => a + f(d), 0) / (dv.length || 1);
  const prof = Array.from({ length: 24 }, (_, h) => { const a = S.filter((x) => Math.floor(x.hr) === h); return { h, load: a.length ? r1(a.reduce((s, x) => s + x.L, 0) / a.length) : 0, pv: a.length ? r1(a.reduce((s, x) => s + x.P0 * best.a, 0) / a.length) : 0 }; });
  const kwhPerKwp = kwp ? avg((d) => d.P0) / kwp : null;
  const needKwp = kwhPerKwp ? avg((d) => d.L) * 1.08 / kwhPerKwp : null;
  const free = sc[1], ranked = sc.slice(2).filter((s) => s.capexUsd > 0 && s.saveUsdMonth > 0).sort((a, b) => a.paybackMonths - b.paybackMonths);
  return {
    info: { id: info.id, name: info.name, kwp, batteryKwh: cap0, ratedKw, inverters: info.inverters.map((v) => ({ sn: v.sn, ratedW: v.ratedW, phases: v.phases, hv: v.hv })) },
    days: r1(span), price, backup,
    actualMonth: { loadKwh: r0(actual.load * toMonth), pvKwh: r0(actual.pv * toMonth), pvPotentialKwh: r0(actual.pvPotential * best.a * toMonth), genKwh: r0(actual.gen * toMonth), gridKwh: r0(actual.grid * toMonth), genHours: r1(actual.genH * toMonth), starts: r0(actual.starts * toMonth), fuelL: r0(actual.gen * toMonth * price.lpk), fuelUsd: r0(actual.gen * toMonth * price.lpk * price.diesel) },
    perDay: { load: r1(avg((d) => d.L)), pvPotential: r1(avg((d) => d.P0)), night: r1(avg((d) => d.night)), kwhPerKwp: kwhPerKwp ? r1(kwhPerKwp * 100) / 100 : null, kwpForBalance: needKwp ? r1(needKwp) : null },
    model: { pvScale: best.a, usableCapacity: best.ce, startSoc: r0(lo0 * 100), weekdayLoad: wk.length ? r1(wk.reduce((s, x) => s + x.L, 0) / wk.length * 24) : null },
    profile: prof, scenarios: sc,
    recommend: { free: free.reductionPct > 5 ? free : null, best: ranked[0] || null },
    at: Date.now(),
  };
}
