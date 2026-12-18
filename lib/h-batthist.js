// Battery cell history per cluster: catches SOC cliffs and ranks the weakest pack (BMU).
import { handler, stationDevices, DeyeError } from "./deye.js";
import { invHistory } from "./devhist.js";

const PTS = ["BatterySOC", "MinCellV", "MaxCellV", "VoltageCellMinBMU", "VoltageCellMaxBMU", "BatteryVoltage", "BatteryCurrent"];
const TZ = process.env.STATION_TZ || "Asia/Beirut";
const hm = (t) => new Date(t * 1000).toLocaleString("en-GB", { timeZone: TZ, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).replace(",", "");
const dayOf = (t) => new Date(t * 1000).toLocaleDateString("en-CA", { timeZone: TZ });

function lastDays(n) {
  const tz = process.env.STATION_TZ || "Asia/Beirut";
  const d0 = new Date().toLocaleDateString("en-CA", { timeZone: tz });
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const [y, m, d] = d0.split("-").map(Number);
    const t = new Date(Date.UTC(y, m - 1, d - i));
    out.push(`${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`);
  }
  return out;
}

export default handler(async (q) => {
  if (!q.id) throw new DeyeError("id مطلوب");
  const days = Math.min(Math.max(Number(q.days) || 3, 1), 14);
  const dayList = lastDays(days);
  const devs = await stationDevices(q.id);
  const batts = devs.filter((d) => /BATTERY/i.test(d.deviceType || ""));

  const clusters = [];
  for (const b of batts) {
    const rows = await invHistory(b.deviceSn, dayList, PTS).catch(() => []);
    const frames = rows
      .map((r) => {
        const mn = r.MinCellV, mx = r.MaxCellV;
        return {
          t: r.t, soc: r.BatterySOC, minV: mn, maxV: mx,
          delta: mn != null && mx != null ? Math.round((mx - mn) * 1000) : null,
          minBMU: r.VoltageCellMinBMU, maxBMU: r.VoltageCellMaxBMU,
          v: r.BatteryVoltage, i: r.BatteryCurrent,
        };
      })
      .filter((f) => f.minV != null || f.soc != null);
    if (!frames.length) continue;

    // SOC cliffs: drop >= 6 points between adjacent 5-min frames
    const cliffs = [];
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1], c = frames[i];
      if (a.soc != null && c.soc != null && a.soc - c.soc >= 6 && c.t - a.t <= 1200) {
        cliffs.push({ time: hm(c.t), socFrom: a.soc, socTo: c.soc, drop: a.soc - c.soc, minBMU: c.minBMU, minV: c.minV, delta: c.delta });
      }
    }
    // worst delta and lowest min-cell
    const wd = frames.filter((f) => f.delta != null).reduce((p, f) => (p && p.delta >= f.delta ? p : f), null);
    const lm = frames.filter((f) => f.minV != null).reduce((p, f) => (p && p.minV <= f.minV ? p : f), null);

    // which pack (BMU) is weakest: frequency of being the min-cell holder, overall and at low SOC (<25%)
    const tally = {}, tallyLow = {};
    for (const f of frames) {
      if (f.minBMU == null) continue;
      tally[f.minBMU] = (tally[f.minBMU] || 0) + 1;
      if (f.soc != null && f.soc < 25) tallyLow[f.minBMU] = (tallyLow[f.minBMU] || 0) + 1;
    }
    const rank = (o) => Object.entries(o).map(([bmu, n]) => ({ pack: Number(bmu), count: n })).sort((a, b) => b.count - a.count);

    // per-day: max SOC reached and the cell delta at that top-of-charge moment (shows if BMS got a chance to balance)
    const byDay = {};
    for (const f of frames) {
      if (f.soc == null) continue;
      const d = dayOf(f.t);
      const o = byDay[d] || (byDay[d] = { date: d, maxSOC: -1, minSOC: 101, deltaAtTop: null, maxDelta: 0 });
      if (f.soc > o.maxSOC) { o.maxSOC = f.soc; o.deltaAtTop = f.delta; }
      if (f.soc < o.minSOC) o.minSOC = f.soc;
      if (f.delta != null && f.delta > o.maxDelta) o.maxDelta = f.delta;
    }
    const daily = Object.values(byDay).sort((a, b) => a.date.localeCompare(b.date));

    // compact downsampled SOC series for charting: [epochSec, soc], ~every 3rd frame
    const series = [];
    for (let i = 0; i < frames.length; i += 3) {
      const f = frames[i];
      if (f.soc != null) series.push([f.t, f.soc]);
    }

    clusters.push({
      daily,
      series,
      sn: b.deviceSn,
      frames: frames.length,
      socRange: [Math.min(...frames.filter((f) => f.soc != null).map((f) => f.soc)), Math.max(...frames.filter((f) => f.soc != null).map((f) => f.soc))],
      worstDelta: wd && { time: hm(wd.t), delta: wd.delta, minV: wd.minV, maxV: wd.maxV, soc: wd.soc, minBMU: wd.minBMU },
      lowestCell: lm && { time: hm(lm.t), minV: lm.minV, soc: lm.soc, minBMU: lm.minBMU, delta: lm.delta },
      cliffs: cliffs.slice(-10),
      weakestPackOverall: rank(tally).slice(0, 3),
      weakestPackAtLowSOC: rank(tallyLow).slice(0, 3),
    });
  }
  return { id: String(q.id), days, clusters };
});
