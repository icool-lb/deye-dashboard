import { handler } from "./deye.js";
import { rpc } from "./db.js";
import { systemWeather } from "./wx.js";
// /api/wx?id=..  weather 14 days back + 14 forward, thunderstorm/lightning history, PV/load forecast and alerts
export default handler(async (q) => {
  if (!q.id) throw new Error("id required");
  const r = await systemWeather(q.id, { lightning: q.nolightning ? false : true });
  rpc("set_setting", { k: `wx:${q.id}`, v: { at: r.at, alerts: r.alerts } }).catch(() => {});
  return r;
});
