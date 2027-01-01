// Generator log: every generator reading (V, Hz, A, W) the inverter reports while the generator runs, with load,
// battery power and SOC beside it. Saved per station/day in settings as genlog:<station>:<date>. Read-only on Deye.
import { call, stationDevices, devicesLatest } from "./deye.js";
import { invHistory } from "./devhist.js";
import { rpc } from "./db.js";

const MEASURE = /volt|freq|power|current/i, SKIP = /rated|limit|cumulative|production|daily/i;
export function genKeys(ks) {
  const gen = ks.filter((k) => /^(total)?gen(erator)?[^a-z]*(l[123]|volt|freq|power|current|active)/i.test(k) && MEASURE.test(k) && !SKIP.test(k));
  // every other frequency point: three-phase HV models report no GEN frequency, but the output is synchronised to the generator while it feeds
  const freq = ks.filter((k) => /freq/i.test(k) && !gen.includes(k) && !/rated|limit|set|upper|lower|high|low/i.test(k)).slice(0, 8);
  const side = [...freq, "TotalConsumptionPower", "UPSLoadPower", "BatteryPower", "SOC"].filter((k) => ks.includes(k));
  return { gen, side };
}
// generator on: real voltage on the GEN port (falls back to power when the model reports no voltage)
export function runFrames(frames, gen) {
  const V = gen.filter((k) => /volt/i.test(k)), P = gen.filter((k) => /power/i.test(k));
  const on = (f) => (V.length ? V.some((k) => f[k] > 50) : P.some((k) => Math.abs(f[k]) > 200));
  return frames.filter(on);
}
export function summary(frames, keys) {
  const out = {};
  for (const k of keys) {
    const v = frames.map((f) => f[k]).filter((x) => x !== null && x !== undefined);
    if (v.length) out[k] = { min: Math.min(...v), max: Math.max(...v), avg: Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 };
  }
  return out;
}
export async function saveGenDay(id, date) {
  const sns = (await stationDevices(id)).filter((d) => /INVERTER/i.test(d.deviceType || "")).map((d) => d.deviceSn);
  const inverters = [];
  for (const d of sns.length ? await devicesLatest(sns) : []) {
    // points kept in history can be more than those in the latest snapshot
    const mp = await call("/v1.0/device/measurePoints", { deviceSn: d.deviceSn }).catch(() => ({}));
    const ks = [...new Set([...(d.dataList || []).map((x) => x.key), ...(mp.measurePoints || [])])].filter((k) => typeof k === "string");
    const { gen, side } = genKeys(ks); if (!gen.length) continue;
    const all = await invHistory(d.deviceSn, [date], [...gen, ...side]); if (!all.length) continue;
    const frames = runFrames(all, gen);
    inverters.push({ sn: d.deviceSn, keys: gen, freqPoints: ks.filter((k) => /freq|hz/i.test(k)), samples: all.length, summary: summary(frames, [...gen, ...side]), frames });
  }
  if (inverters.length) await rpc("set_setting", { k: `genlog:${id}:${date}`, v: { at: new Date().toISOString(), inverters } });
  return inverters.length;
}
