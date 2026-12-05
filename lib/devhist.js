// Per-inverter 5-minute history helpers shared by findings, study and reports.
import { call, stationDevices, devicesLatest, stationList, addDays, today, TZ } from "./deye.js";
import { rpc } from "./db.js";

export const num = (v) => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v));

export async function pool(items, n, fn) {
  const out = new Array(items.length); let k = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (k < items.length) { const i = k++; out[i] = await fn(items[i], i); } }));
  return out;
}

// pick the measure-point names this inverter actually reports
export function keysOf(dataList) {
  const ks = (dataList || []).map((d) => d.key), has = (k) => ks.includes(k);
  const pick = (...res) => { for (const re of res) { const k = ks.find((x) => re.test(x)); if (k) return k; } return null; };
  return {
    load: pick(/^LoadVoltageL1L2$/, /^LoadVoltageL1$/, /^LoadVoltage/),
    grid: pick(/^GridVoltageL1L2$/, /^GridVoltageL1$/, /^GridVoltage/),
    gridF: has("GridFrequency") ? "GridFrequency" : null,
    gen: pick(/^GenVoltage$/, /^GenVoltageL1$/, /^GenVoltage/),
    genF: pick(/^GeneratorFrequency$/, /^GenFrequency/),
    genP: pick(/^TotalGeneratorPower$/, /^TotalGenPower$/, /^GeneratorActivePower$/),
    gridP: has("TotalGridPower") ? "TotalGridPower" : null,
    loadP: pick(/^TotalConsumptionPower$/, /^UPSLoadPower$/),
    pvP: pick(/^TotalSolarPower$/, /^TotalDCInputPower$/),
    batP: has("BatteryPower") ? "BatteryPower" : null,
    soc: has("SOC") ? "SOC" : null,
    bV: has("BatteryVoltage") ? "BatteryVoltage" : null,
    bmsV: has("BMSVoltage") ? "BMSVoltage" : null,
    bI: pick(/^BatteryCurrent$/, /^BatteryTotalCurrent$/, /^BatteryCurrent1$/),
    ccl: has("ChargeCurrentLimit") ? "ChargeCurrentLimit" : null,
    bT: pick(/^BMSTemperature$/, /^Temperature- Battery$/),
  };
}

const kv = (x) => { const m = {}; for (const d of x.dataList || []) m[d.key] = d.value; return m; };

// station + devices + latest data of each inverter (with keys and identity fields)
export async function systemInfo(id) {
  const [stations, devs, file] = await Promise.all([
    stationList().catch(() => []), stationDevices(id),
    rpc("sfile_get", { station_id: Number(id) }).then((r) => r?.data || {}).catch(() => ({})),
  ]);
  const st = stations.find((s) => String(s.id) === String(id)) || { id };
  const inv = devs.filter((d) => /INVERTER/i.test(d.deviceType || ""));
  const lat = inv.length ? await devicesLatest(inv.map((d) => d.deviceSn)) : [];
  const inverters = inv.map((d) => {
    const x = lat.find((l) => l.deviceSn === d.deviceSn) || {}; const m = kv(x);
    const phases = Object.keys(m).some((k) => /L3$/.test(k) && /Voltage/.test(k)) ? 3 : 1;
    const bV = num(m.BatteryVoltage) || 0;
    return {
      sn: d.deviceSn, online: d.connectStatus === 1, ratedW: num(m.RatedPower), phases,
      hv: bV > 100, protocol: m.ProtocolVersion || null, main: m.MAIN || null, hmi: m.HMI || null,
      bmsVer: m.LithiumBatteryVersionNumber || null, batteryAh: num(m.BatteryRatedCapacity), batteryV: bV || null,
      parallel: m.ParallelInformation || null, soc: num(m.SOC), time: x.collectionTime ? Number(x.collectionTime) : null,
      keys: keysOf(x.dataList), raw: m,
    };
  });
  const batteries = devs.filter((d) => /BATTERY/i.test(d.deviceType || "")).map((d) => ({ sn: d.deviceSn, online: d.connectStatus === 1 }));
  const loggers = devs.filter((d) => /COLLECTOR/i.test(d.deviceType || "")).map((d) => ({ sn: d.deviceSn, online: d.connectStatus === 1 }));
  const batteryKwh = Number(file.batteryKwh) || inverters.reduce((s, v) => s + (v.batteryAh || 0) * (v.hv ? (v.batteryV || 0) : 51.2) / 1000, 0) || null;
  return {
    id: String(id), name: st.name || String(id), address: st.locationAddress || "", kwp: num(st.installedCapacity),
    status: st.connectionStatus || null, started: st.startOperatingTime ? Number(st.startOperatingTime) : null,
    lat: num(st.locationLat), lng: num(st.locationLng), inverters, batteries, loggers, batteryKwh: batteryKwh ? Math.round(batteryKwh * 10) / 10 : null, file,
  };
}

export async function alertsOf(id, days = 30) {
  const now = Math.floor(Date.now() / 1000), out = [];
  for (let a = now - days * 86400; a < now; a += 30 * 86400) {
    const b = Math.min(now, a + 30 * 86400);
    for (let page = 1; page < 6; page++) {
      const j = await call("/v1.0/station/alertList", { stationId: Number(id), page, size: 100, startTimestamp: a, endTimestamp: b }).catch(() => ({}));
      const it = j.stationAlertItems || []; out.push(...it); if (it.length < 100) break;
    }
  }
  const ts = (v) => (v ? Number(v) * (Number(v) > 1e11 ? 0.001 : 1) : null);
  return out.map((a) => ({ name: a.alertName || a.alertMsg || "Alarm", code: a.alertCode || a.code || null, sn: a.deviceSn, start: ts(a.alertStartTime || a.alertTime), end: ts(a.alertEndTime) }));
}

// days list ending today (local)
export function lastDays(n) { const t = today(), out = []; for (let i = n - 1; i >= 0; i--) out.push(addDays(t, -i)); return out; }

// 5-min frames of one inverter for the given points (≤5 per call)
export async function invHistory(sn, days, points) {
  const pts = [...new Set(points.filter(Boolean))], groups = [];
  for (let i = 0; i < pts.length; i += 5) groups.push(pts.slice(i, i + 5));
  const tasks = []; for (const d of days) for (const g of groups) tasks.push([d, g]);
  const by = new Map();
  await pool(tasks, 6, async ([d, g]) => {
    const j = await call("/v1.0/device/history", { deviceSn: sn, granularity: 1, startAt: d, endAt: addDays(d, 1), measurePoints: g }).catch(() => ({}));
    for (const f of j.dataList || []) { const t = Number(f.time); const o = by.get(t) || { t }; for (const it of f.itemList || []) o[it.key] = num(it.value); by.set(t, o); }
  });
  return [...by.values()].sort((a, b) => a.t - b.t);
}

export const localHM = (t) => new Date(t * 1000).toLocaleString("en-GB", { timeZone: TZ, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).replace(",", "");
export const localHour = (t) => Number(new Date(t * 1000).toLocaleString("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false })) % 24 + Number(new Date(t * 1000).toLocaleString("en-GB", { timeZone: TZ, minute: "2-digit" })) / 60;
export const localDate = (t) => new Date(t * 1000).toLocaleDateString("en-CA", { timeZone: TZ });
export const localDow = (t) => new Date(new Date(t * 1000).toLocaleDateString("en-CA", { timeZone: TZ }) + "T12:00:00Z").getUTCDay();
