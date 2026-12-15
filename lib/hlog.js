// Temperature log of hot-water cylinders (and other probes on the home map): one reading every 10 minutes,
// kept per day in settings "hlog:<sid>:<dev>:<YYYY-MM-DD>" = { pts: [[minuteOfDay, tempC, heaterOn]] } (Beirut time).
import { rpc } from "./db.js";
const TZ = process.env.STATION_TZ || "Asia/Beirut";
export function localDay(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}
const key = (sid, dev, day) => `hlog:${sid}:${dev}:${day}`;
export async function append(sid, dev, tempC, on) {
  const { day, minute } = localDay();
  const k = key(sid, dev, day);
  const cur = (await rpc("get_setting", { k }).catch(() => null)) || {};
  const pts = Array.isArray(cur.pts) ? cur.pts : [];
  const m = Math.floor(minute / 10) * 10; // one slot per 10 minutes; a re-run in the same slot replaces it
  const i = pts.findIndex((p) => p[0] === m);
  const row = [m, tempC === null ? null : Math.round(tempC * 10) / 10, on ? 1 : 0];
  if (i >= 0) pts[i] = row; else pts.push(row);
  pts.sort((a, b) => a[0] - b[0]);
  await rpc("set_setting", { k, v: { pts } });
  return { day, slot: m };
}
export async function read(sid, dev, day) {
  const v = await rpc("get_setting", { k: key(sid, dev, day) }).catch(() => null);
  return Array.isArray(v?.pts) ? v.pts : [];
}
