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
const dayOf = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut" }).format(new Date(t * 1000));
// one or more days of a station in one go; frames are split by local day
export async function saveGenDays(id, dates) {
  const sns = (await stationDevices(id)).filter((d) => /INVERTER/i.test(d.deviceType || "")).map((d) => d.deviceSn);
  const byDay = Object.fromEntries(dates.map((d) => [d, []]));
  for (const d of sns.length ? await devicesLatest(sns) : []) {
    // points kept in history can be more than those in the latest snapshot
    const mp = await call("/v1.0/device/measurePoints", { deviceSn: d.deviceSn }).catch(() => ({}));
    const ks = [...new Set([...(d.dataList || []).map((x) => x.key), ...(mp.measurePoints || [])])].filter((k) => typeof k === "string");
    const { gen, side } = genKeys(ks); if (!gen.length) continue;
    const run = ks.includes("GenDailyRunTime") ? ["GenDailyRunTime"] : [];
    const all = await invHistory(d.deviceSn, dates, [...gen, ...side, ...run]);
    for (const date of dates) {
      const day = all.filter((f) => dayOf(f.t) === date); if (!day.length) continue;
      const frames = runFrames(day, gen);
      // the inverter's own run-hour counter, to spot run time counted without voltage
      const rt = run.length ? day.map((f) => [f.t, f.GenDailyRunTime]).filter((x) => x[1] !== null && x[1] !== undefined) : [];
      byDay[date].push({ sn: d.deviceSn, keys: gen, freqPoints: ks.filter((k) => /freq|hz/i.test(k)), samples: day.length, runMax: rt.length ? Math.max(...rt.map((x) => x[1])) : null, summary: summary(frames, [...gen, ...side]), frames });
    }
  }
  let n = 0;
  for (const date of dates) if (byDay[date].length) { await rpc("set_setting", { k: `genlog:${id}:${date}`, v: { at: new Date().toISOString(), inverters: byDay[date] } }); n++; }
  return n;
}
export const saveGenDay = (id, date) => saveGenDays(id, [date]);
