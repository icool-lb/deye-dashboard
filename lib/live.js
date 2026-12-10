// Live power flow from the inverters themselves (PV, battery, grid/EDL, generator, load) and a battery-runtime
// estimate: will the battery last until the sun covers the load in the morning, and what load would make it last.
import { stationDevices, devicesLatest, frameRows, addDays, today, round, localParts, call } from "./deye.js";
import { rpc } from "./db.js";

const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : null; };
const kw = (w) => (w === null ? null : round(w / 1000, 2));
const sum = (a) => a.reduce((s, x) => s + (x || 0), 0);

export async function liveFlow(id) {
  const devs = (await stationDevices(id)).filter((d) => /INVERTER/i.test(d.deviceType || ""));
  if (!devs.length) return { ok: false, reason: "لا يوجد إنفرتر في هذا النظام" };
  const lat = await devicesLatest(devs.map((d) => d.deviceSn));
  const inv = lat.map((d) => {
    const m = {}; for (const it of d.dataList || []) m[it.key] = it.value;
    const pick = (...ks) => { for (const k of ks) if (m[k] !== undefined && m[k] !== "") return n(m[k]); return null; };
    const pvKeys = Object.keys(m).filter((k) => /^DCPowerPV\d+$/.test(k)).sort((a, b) => Number(a.slice(9)) - Number(b.slice(9)));
    const gridV = pick("GridVoltageL1L2", "GridVoltageL1", "Grid Voltage L1"), gridF = pick("GridFrequency");
    const genV = pick("GenVoltage", "GenVoltageL1"), genF = pick("GeneratorFrequency", "GenFrequency");
    const genW = pick("TotalGenPower", "TotalGeneratorPower", "GeneratorActivePower");
    const ph = (pre, suf = "") => [1, 2, 3].map((i) => pick(`${pre}L${i}${suf}`)).filter((v) => v !== null);
    const strings = pvKeys.map((k) => { const i = k.slice(9); return { n: Number(i), v: pick(`DCVoltagePV${i}`), a: pick(`DCCurrentPV${i}`), w: pick(k) }; });
    const dct = pick("DC Temperature"), act = pick("AC Temperature");
    return {
      sn: d.deviceSn, ts: n(d.collectionTime),
      pv: pvKeys.length ? sum(pvKeys.map((k) => n(m[k]))) : n(m.TotalDCInputPower),
      load: pick("TotalConsumptionPower", "UPSLoadPower"),
      grid: pick("TotalGridPower"), gen: genW, bat: pick("BatteryPower"), soc: pick("SOC", "BMSSOC"),
      battV: pick("BatteryVoltage"), capAh: pick("BatteryRatedCapacity"), battTemp: pick("Temperature- Battery", "BMSTemperature"),
      gridOn: (gridF !== null && gridF > 40) && (gridV === null || gridV > 150),
      genOn: ((genF !== null && genF > 40) && (genV === null || genV > 150)) || (genW || 0) > 100,
      relay: m.GridRelayStatus || m.GridStatus || null, rated: pick("RatedPower"),
      det: {
        parallel: m.ParallelInformation || null, main: m.MAIN || null, hmi: m.HMI || null, acTemp: act, dcTemp: dct !== null && dct > -20 ? dct : null,
        outW: ph("InverterOutputPower").length ? ph("InverterOutputPower") : [pick("InverterOutputPowerL1L2")].filter((v) => v !== null),
        acV: ["RUA", "SVB", "TWC"].map((x) => pick(`ACVoltage${x}`)).filter((v) => v !== null), acHz: pick("ACOutputFrequencyR"), acA: ["RUA", "SVB", "TWC"].map((x) => pick(`ACCurrent${x}`)).filter((v) => v !== null),
        pvStrings: strings, pvToday: pick("PVDailyPowerGenerationActive", "DailyActiveProduction"), pvTotal: pick("PVCumulativePowerGenerationActive", "TotalActiveProduction"),
        gridV: ph("GridVoltage").length ? ph("GridVoltage") : [gridV].filter((v) => v !== null), gridA: ph("GridCurrent").length ? ph("GridCurrent") : [pick("GridCurrentL1L2")].filter((v) => v !== null),
        gridW: ph("GridPower"), gridHz: gridF, buyToday: pick("DailyEnergyPurchased"), sellToday: pick("DailyGridFeedIn"), ctW: pick("TotalExternalCTPower", "ExternalCTPowerL1L2"),
        genV: ph("GenVoltage").length ? ph("GenVoltage") : [genV].filter((v) => v !== null), genW: ph("GenPower"), genHz: genF, genRunH: pick("GenDailyRunTime"), genToday: pick("DailyProductionGenerator"),
        loadV: ph("LoadVoltage").length ? ph("LoadVoltage") : [pick("LoadVoltageL1L2")].filter((v) => v !== null), loadW: ph("LoadPower"), loadHz: pick("LoadFrequency"), loadToday: pick("DailyConsumption"),
        batA: pick("BatteryCurrent"), bmsV: pick("BMSVoltage"), bmsA: pick("BMSCurrent"), ccl: pick("ChargeCurrentLimit"), dcl: pick("DischargeCurrentLimit"), bmsChgV: pick("BMSChargeVoltage"),
        soh: pick("LithiumBatterySOH", "BMSSOH"), chgToday: pick("DailyChargingEnergy"), disToday: pick("DailyDischargingEnergy"),
        soc2: pick("SoC2"), bat2W: pick("BatteryPower2"), bat2V: pick("BatteryVoltage2"),
      },
    };
  });
  const socs = inv.map((i) => i.soc).filter((v) => v !== null && v > 0);
  const f = {
    ok: true, inverters: inv.length,
    pv: kw(sum(inv.map((i) => i.pv))), load: kw(sum(inv.map((i) => i.load))),
    grid: kw(sum(inv.map((i) => i.grid))), gen: kw(sum(inv.map((i) => i.gen))), bat: kw(sum(inv.map((i) => i.bat))),
    soc: socs.length ? Math.round(sum(socs) / socs.length) : null,
    gridOn: inv.some((i) => i.gridOn), genOn: inv.some((i) => i.genOn),
    battV: inv.find((i) => i.battV)?.battV ?? null, capAh: Math.max(0, ...inv.map((i) => i.capAh || 0)) || null,
    battTemp: inv.map((i) => i.battTemp).filter((t) => t !== null && t > -50).sort((a, b) => b - a)[0] ?? null,
    ts: Math.max(0, ...inv.map((i) => i.ts || 0)) || null,
    ratedKw: round(sum(inv.map((i) => i.rated || 0)) / 1000, 1) || null,
    devices: inv.map(({ det, ...r }) => ({ ...r, ...det })),
  };
  return f;
}

// typical consumption per hour of day (kW) and the hour the sun covers the load, from the last 7 days
const profCache = new Map();
export async function loadProfile(id) {
  const key = `${id}:${today()}`;
  if (profCache.has(key)) return profCache.get(key);
  const rows = await frameRows(id, addDays(today(), -7), addDays(today(), -1)).catch(() => []);
  const L = Array.from({ length: 24 }, () => []), P = Array.from({ length: 24 }, () => []);
  for (const r of rows) { const h = Number(r.hm.slice(0, 2)); if (r.load !== null) L[h].push(r.load); if (r.pv !== null) P[h].push(r.pv); }
  const avg = (a) => (a.length ? sum(a) / a.length : null);
  const load = L.map(avg), pv = P.map(avg);
  let sunCover = null;
  for (let h = 5; h <= 12; h++) if (pv[h] !== null && load[h] !== null && pv[h] >= load[h] * 0.9 && pv[h] > 0.2) { sunCover = h; break; }
  let sunset = null;
  for (let h = 20; h >= 13; h--) if (pv[h] !== null && load[h] !== null && pv[h] >= load[h] * 0.9 && pv[h] > 0.2) { sunset = h + 1; break; }
  const out = { load: load.map((v) => (v === null ? null : round(v, 2))), pv: pv.map((v) => (v === null ? null : round(v, 2))), sunCover: sunCover ?? 8, sunset: sunset ?? 16, days: new Set(rows.map((r) => r.date)).size };
  profCache.set(key, out);
  return out;
}

// battery capacity (kWh) and the SOC where the system shuts down
export function batteryParams(flow, file = {}) {
  let capKwh = Number(file.batteryKwh) || null, capSource = "file";
  if (!capKwh && flow.capAh) { const v = flow.battV > 100 ? flow.battV : 51.2; capKwh = round((flow.capAh * v) / 1000, 1); capSource = "inverter"; }
  // shutdown SOC: from the inverter's battery settings (Shutdown %), else the system file, else 20
  const cutoff = Number(flow.shutdownSoc) || Number(file.cutoffSoc) || 20, cutoffSrc = flow.shutdownSoc ? "inverter" : file.cutoffSoc ? "file" : "default";
  // generator start SOC: set in the system file, else learned from when the generator actually started
  const genStart = Number(file.genStartSoc) || Number(flow.genStartLearned) || null, genStartSrc = file.genStartSoc ? "file" : flow.genStartLearned ? "learned" : null;
  return { capKwh, capSource, cutoff, cutoffSrc, genStart: genStart > cutoff ? genStart : null, genStartSrc, suspicious: capSource === "inverter" && flow.capAh === 200 };
}

export function estimateRuntime(flow, prof, bp, nowMs = Date.now()) {
  if (flow.soc === null || !bp.capKwh) return { ok: false, reason: "سعة البطارية غير معروفة — أدخلها في ملف النظام" };
  const { hm } = localParts(nowMs);
  const hNow = Number(hm.slice(0, 2)) + Number(hm.slice(3)) / 60;
  const usable = Math.max(0, ((flow.soc - bp.cutoff) / 100) * bp.capKwh * 0.95);
  const sunUp = hNow >= prof.sunCover && hNow < prof.sunset;
  const solarCovering = (flow.pv || 0) >= (flow.load || 0) * 0.9 && (flow.pv || 0) > 0.2;
  // hours until the sun covers the load again
  let until = prof.sunCover - hNow; if (until <= 0) until += 24;
  if (sunUp && solarCovering) return { ok: true, mode: "solar", soc: flow.soc, usableKwh: round(usable, 1), capKwh: bp.capKwh, cutoff: bp.cutoff, genStart: bp.genStart, msg: "الألواح تغطي الاستهلاك الآن والبطارية تُشحن" };
  // hour-by-hour drain; the current load weighs in for the next two hours
  const hasGen = !!bp.genStart && flow.soc > bp.genStart;
  let left = usable, t = hNow, need = 0, cutAt = null, genAt = null, leftGen = hasGen ? Math.max(0, ((flow.soc - bp.genStart) / 100) * bp.capKwh * 0.95) : 0;
  const cur = Math.max(0, flow.load || 0);
  while (t < hNow + until - 1e-9) {
    const step = Math.min(1 - (t % 1) || 1, hNow + until - t);
    const h = Math.floor(t) % 24;
    const typ = prof.load[h] ?? cur;
    const l = t - hNow < 2 ? 0.6 * cur + 0.4 * typ : typ;
    const e = l * step;
    need += e;
    if (cutAt === null && left - e <= 0) cutAt = t + (l > 0 ? left / l : 0);
    if (hasGen && genAt === null && leftGen - e <= 0) genAt = t + (l > 0 ? leftGen / l : 0);
    left -= e; leftGen -= e; t += step;
  }
  const fmt = (x) => { const m = Math.round(((x % 24) + 24) % 24 * 60); return `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
  const avgNeed = need / until;
  const target = usable / until;
  const targetGen = hasGen ? Math.max(0, ((flow.soc - bp.genStart) / 100) * bp.capKwh * 0.95) / until : null;
  const external = flow.gridOn || flow.genOn;
  return {
    ok: true, mode: external ? "external" : "battery", soc: flow.soc, capKwh: bp.capKwh, cutoff: bp.cutoff, usableKwh: round(usable, 1),
    hoursToSun: round(until, 1), sunAt: fmt(prof.sunCover), needKwh: round(need, 1), lasts: cutAt === null,
    cutAt: cutAt === null ? null : fmt(cutAt), hoursLeft: round(cutAt === null ? until : cutAt - hNow, 1),
    avgLoadKw: round(avgNeed, 2), targetLoadKw: round(target, 2), currentLoadKw: round(cur, 2),
    reduceKw: cutAt === null ? 0 : round(Math.max(0, avgNeed - target), 2),
    gridOn: flow.gridOn, genOn: flow.genOn, capSuspicious: bp.suspicious, cutoffSrc: bp.cutoffSrc,
    genStart: bp.genStart, genStartSrc: bp.genStartSrc, genAt: genAt === null ? null : fmt(genAt), targetGenKw: targetGen === null ? null : round(targetGen, 2),
  };
}

// battery settings from the inverter (Shutdown %, Low batt %, capacity Ah), cached 24 h (6 h after a failure)
export async function batteryConfig(id) {
  const k = `bcfg:${id}`, c = await rpc("get_setting", { k }).catch(() => null);
  if (c && Date.now() - Date.parse(c.at) < (c.err ? 6 : 24) * 3600e3) return c;
  let out = { at: new Date().toISOString() };
  try {
    const invs = (await stationDevices(id)).filter((d) => /INVERTER/i.test(d.deviceType || ""));
    const rs = await Promise.all(invs.map((d) => call("/v1.0/config/battery", { deviceSn: d.deviceSn }).catch(() => null)));
    const ok = rs.filter((r) => r && r.battShutDownCapacity !== undefined);
    if (!ok.length) throw new Error("no battery config");
    out = { ...out, shutdown: Math.max(...ok.map((r) => Number(r.battShutDownCapacity))), low: Math.max(...ok.map((r) => Number(r.battLowCapacity) || 0)), capAh: ok[0].battCapacity ?? null };
  } catch (e) { out.err = e.message; }
  await rpc("set_setting", { k, v: out }).catch(() => {});
  return out;
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
// generator start SOC learned from when it actually started: live events (cron) + history frames for a generator on the grid input
export async function genStartLearned(id, gridIsGen) {
  const k = `gss:${id}`, c = (await rpc("get_setting", { k }).catch(() => null)) || { starts: [] };
  if (gridIsGen && (!c.histAt || Date.now() - Date.parse(c.histAt) > 24 * 3600e3)) {
    try {
      const rows = await frameRows(id, addDays(today(), -10), today());
      const ext = (r) => Math.max(r.buy || 0, r.grid || 0) > 0.3;
      const hist = [];
      for (let i = 1; i < rows.length; i++) if (!ext(rows[i - 1]) && ext(rows[i]) && rows[i - 1].soc !== null && rows[i - 1].soc < 95 && rows[i].ts - rows[i - 1].ts < 1800) hist.push(rows[i - 1].soc);
      c.hist = hist.slice(-15); c.histAt = new Date().toISOString();
      await rpc("set_setting", { k, v: c }).catch(() => {});
    } catch (e) {}
  }
  const all = [...(c.starts || []).slice(-10), ...(c.hist || [])];
  return all.length >= 2 ? Math.round(median(all)) : null;
}
export async function recordGenStart(id, soc) {
  if (soc === null || soc === undefined || soc >= 95) return;
  const k = `gss:${id}`, c = (await rpc("get_setting", { k }).catch(() => null)) || { starts: [] };
  c.starts = [...(c.starts || []), Number(soc)].slice(-10);
  await rpc("set_setting", { k, v: c }).catch(() => {});
}

export async function stationLive(id) {
  const [flow, prof, file] = await Promise.all([liveFlow(id), loadProfile(id), rpc("sfile_get", { station_id: Number(id) }).then((r) => r?.data || {}).catch(() => ({}))]);
  if (!flow.ok) return { flow };
  flow.gridIsGen = !!file.gridIsGen; // generator wired to the grid input (no EDL at this site)
  const [bc, gsl] = await Promise.all([batteryConfig(id).catch(() => ({})), genStartLearned(id, flow.gridIsGen).catch(() => null)]);
  if (Number.isFinite(bc.shutdown)) { flow.shutdownSoc = bc.shutdown; flow.lowSoc = bc.low; }
  flow.genStartLearned = gsl;
  const bp = batteryParams(flow, file);
  if (flow.ts && Date.now() / 1000 - flow.ts > 40 * 60) { flow.stale = true; return { flow, runtime: { ok: false, reason: "النظام غير متصل الآن — لا يمكن حساب مدة البطارية" }, profile: { sunCover: prof.sunCover, sunset: prof.sunset } }; }
  const rt = estimateRuntime(flow, prof, bp); if (rt && flow.gridIsGen) rt.gridIsGen = true;
  return { flow, runtime: rt, profile: { sunCover: prof.sunCover, sunset: prof.sunset, load: prof.load } };
}
