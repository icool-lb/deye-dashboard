// Observed lightning strikes around a site, from a commercial detection network when a key is set:
//   XWEATHER_ID + XWEATHER_SECRET → Vaisala Xweather lightning/archive (GLD360)
//   OWM_KEY                       → OpenWeather Lightning API
// Without a key we fall back to the weather model's thunderstorm hours (see wx.js).
import { rpc } from "./db.js";
import { addDays, today } from "./deye.js";

export function lightningProvider() {
  if (process.env.XWEATHER_ID && process.env.XWEATHER_SECRET) return "xweather";
  if (process.env.OWM_KEY) return "openweather";
  return null;
}
export function km(la1, ln1, la2, ln2) {
  const R = 6371, r = Math.PI / 180, dLa = (la2 - la1) * r, dLn = (ln2 - ln1) * r;
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin(dLn / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
async function pool(items, size, fn) { let i = 0; const out = []; await Promise.all(Array.from({ length: size }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } })); return out; }

async function xweather(lat, lng, from, to, radiusKm) {
  const days = []; for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  const auth = `client_id=${encodeURIComponent(process.env.XWEATHER_ID)}&client_secret=${encodeURIComponent(process.env.XWEATHER_SECRET)}`;
  const res = await pool(days, 5, async (d) => {
    const out = [];
    for (let skip = 0; skip < 5000; skip += 1000) {
      const r = await fetch(`https://data.api.xweather.com/lightning/archive/${lat},${lng}?from=${d}&to=${addDays(d, 1)}&radius=${radiusKm}km&limit=1000&skip=${skip}&${auth}`);
      const j = await r.json().catch(() => ({}));
      if (!j.success && j.error && j.error.code !== "warn_no_data") throw new Error(`Xweather: ${j.error.description || j.error.code}`);
      const arr = Array.isArray(j.response) ? j.response : [];
      for (const s of arr) out.push({ t: s.ob?.dateTimeISO || (s.ob?.timestamp ? new Date(s.ob.timestamp * 1000).toISOString() : null), lat: s.loc?.lat, lng: s.loc?.long, type: s.ob?.pulse?.type || null, kA: s.ob?.pulse?.peakamp ?? null, err: null });
      if (arr.length < 1000) break;
    }
    return out;
  });
  return res.flat();
}
async function openweather(lat, lng, from, to, radiusKm) {
  const wins = []; for (let d = from; d <= to; d = addDays(d, 7)) wins.push([d, addDays(d, 7) > addDays(to, 1) ? addDays(to, 1) : addDays(d, 7)]);
  const res = await pool(wins, 3, async ([a, b]) => {
    const r = await fetch(`https://demo.openweathermap.org/lightning/1.0/data?lat=${lat}&lon=${lng}&radius=${radiusKm}&start_date=${a}T00:00:00Z&end_date=${b}T00:00:00Z&apikey=${encodeURIComponent(process.env.OWM_KEY)}`);
    if (!r.ok) throw new Error(`OpenWeather lightning ${r.status}`);
    const j = await r.json();
    return (j.lightnings || []).map((s) => ({ t: s.datetime || s.date, lat: s.lat, lng: s.lon, type: null, kA: null, err: s.error ?? null, q: s.quality || null }));
  });
  return res.flat();
}

// strikes within radiusKm over the last `days`, cached 12 h per system
export async function siteLightning(id, lat, lng, days = 30, radiusKm = 10) {
  const prov = lightningProvider();
  if (!prov) return { provider: null };
  const key = `ltg:${id}`;
  const c = await rpc("get_setting", { k: key }).catch(() => null);
  let list;
  if (c && c.provider === prov && c.days === days && Date.now() - Date.parse(c.at) < 12 * 3600e3) list = c.strikes;
  else {
    const to = today(), from = addDays(to, -(days - 1));
    const raw = prov === "xweather" ? await xweather(lat, lng, from, to, radiusKm) : await openweather(lat, lng, from, to, radiusKm);
    list = raw.filter((s) => s.t && s.lat && s.lng).map((s) => ({ ...s, km: Math.round(km(lat, lng, s.lat, s.lng) * 1000) / 1000 })).sort((a, b) => a.km - b.km);
    await rpc("set_setting", { k: key, v: { at: new Date().toISOString(), provider: prov, days, strikes: list.slice(0, 1500) } }).catch(() => {});
  }
  const ring = (r) => list.filter((s) => s.km <= r).length;
  const byDay = {};
  for (const s of list) { const d = new Date(s.t).toLocaleDateString("en-CA", { timeZone: "Asia/Beirut" }); (byDay[d] = byDay[d] || { n: 0, near: 0, min: 99 }); byDay[d].n++; if (s.km <= 3) byDay[d].near++; byDay[d].min = Math.min(byDay[d].min, s.km); }
  const errs = list.map((s) => s.err).filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
  return {
    provider: prov, days, radiusKm, total: list.length,
    rings: { m300: ring(0.3), km1: ring(1), km3: ring(3), km10: ring(10) },
    nearest: list[0] || null, close: list.filter((s) => s.km <= 3).slice(0, 60),
    byDay, medianErrKm: errs.length ? errs[Math.floor(errs.length / 2)] : null,
  };
}
