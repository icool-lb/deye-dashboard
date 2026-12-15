// Owner: live home map of a system. GET ?id=<station> → { map, tanks, sensors, acs, lights }
import { handler, DeyeError } from "./deye.js";
import { rpc } from "./db.js";
import { DEFAULT_MAPS } from "./home.js";
import { devices as ewDevices } from "./ewelink.js";
import { stateLite } from "./gree.js";
import { rawDevice } from "./tuya.js";
import { read as hlogRead, localDay } from "./hlog.js";

export default handler(async (q) => {
  const sid = String(q.id || "");
  if (!/^\d+$/.test(sid)) throw new DeyeError("رقم النظام مطلوب");
  if (q.op === "hlog") { // temperature log of one cylinder for a day (default today)
    const day = /^\d{4}-\d{2}-\d{2}$/.test(q.day || "") ? q.day : localDay().day;
    return { day, dev: String(q.dev || ""), pts: await hlogRead(sid, String(q.dev || ""), day) };
  }
  const saved = await rpc("get_setting", { k: `home_map:${sid}` }).catch(() => null);
  const map = saved?.floors ? saved : DEFAULT_MAPS[sid] || null;
  if (!map) return { map: null };
  const rooms = map.floors.flatMap((f) => f.rooms);
  const errors = [];
  const [ew, tanks, acs] = await Promise.all([
    ewDevices(sid).catch((e) => { errors.push("eWeLink: " + e.message); return []; }),
    Promise.all((map.tanks || []).map(async (t) => {
      try {
        const d = await rawDevice(t.dev), st = Object.fromEntries((d.status || []).map((x) => [x.code, x.value]));
        const level = Number(st.temp_current ?? st.liquid_level_percent ?? st.level ?? NaN);
        return { id: t.id, name: t.name, level: isNaN(level) ? null : Math.max(0, Math.min(100, level)), filling: st.switch === true, online: !!d.online };
      } catch (e) { return { id: t.id, name: t.name, level: null, error: e.message }; }
    })),
    Promise.all(rooms.filter((r) => r.ac).map(async (r) => {
      try { return [r.ac, await stateLite(sid, r.ac)]; } catch (e) { return [r.ac, { error: e.message }]; }
    })),
  ]);
  const byId = Object.fromEntries(ew.map((d) => [d.id, d]));
  const sensors = {}, lights = {};
  for (const r of rooms) {
    if (r.sensor && byId[r.sensor]) { const d = byId[r.sensor]; sensors[r.sensor] = { tempC: d.tempC ?? null, hum: d.hum ?? null, battery: d.battery ?? null, online: !!d.online }; }
    for (const [, id] of r.lights || []) if (byId[id]) { const d = byId[id]; lights[id] = { name: d.name, on: d.on, channels: d.channels, online: d.online }; }
  }
  const heaters = (map.heaters || []).map((h) => {
    const d = byId[h.dev];
    return d ? { id: h.id, name: h.name, dev: h.dev, tempC: d.tempC ?? null, on: d.on, online: d.online } : { id: h.id, name: h.name, dev: h.dev, tempC: null, error: "الجهاز غير موجود على eWeLink" };
  });
  // a Zigbee hub that is offline leaves the sensors frozen on their last value: say so
  const hubs = ew.filter((d) => /ZBBridge|AIBridge|iHost/i.test(`${d.model} ${d.name}`)).map((d) => ({ name: d.name, online: d.online }));
  if (Object.values(sensors).some((x) => !x.online)) {
    const off = hubs.filter((h) => !h.online).map((h) => h.name);
    errors.push(`حساسات حرارة غير متصلة، قيمها قديمة${off.length ? ` (جسر Zigbee غير متصل: ${off.join("، ")})` : ""}. الخريطة تعرض حرارة المكيف بدلها حيث يوجد.`);
  }
  return { map, tanks, heaters, sensors, acs: Object.fromEntries(acs), lights, errors, at: Date.now() };
});
