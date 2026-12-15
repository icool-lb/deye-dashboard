// Every 10 minutes (pg_cron): log the temperature of every hot-water cylinder on the home maps.
import { rpc, cronAuth } from "./db.js";
import { DEFAULT_MAPS } from "./home.js";
import { devices as ewDevices } from "./ewelink.js";
import { append } from "./hlog.js";
export default async function handler(req, res) {
  if (!cronAuth(req, res)) return;
  const done = [], errors = [];
  const sids = new Set(Object.keys(DEFAULT_MAPS));
  for (const sid of sids) {
    try {
      const saved = await rpc("get_setting", { k: `home_map:${sid}` }).catch(() => null);
      const map = saved?.floors ? saved : DEFAULT_MAPS[sid];
      if (!map?.heaters?.length) continue;
      const byId = Object.fromEntries((await ewDevices(sid)).map((d) => [d.id, d]));
      for (const h of map.heaters) {
        const d = byId[h.dev];
        if (!d || d.tempC === undefined) { errors.push(`${sid}/${h.id}: لا قراءة`); continue; }
        const r = await append(sid, h.dev, d.online ? d.tempC : null, !!d.on);
        done.push({ sid, dev: h.dev, temp: d.tempC, online: d.online, ...r });
      }
    } catch (e) { errors.push(`${sid}: ${e.message}`); }
  }
  res.status(200).json({ ok: true, done, errors });
}
