// Shared by the customer page and the customer Telegram menu: weather for the customer, saving a confirmed location.
import { rpc } from "./db.js";
import { today } from "./deye.js";
import { systemWeather } from "./wx.js";
import { siteStorm } from "./storm.js";
import { tgSend, esc } from "./tg.js";

export const inLebanon = (la, ln) => la > 32.9 && la < 34.8 && ln > 34.9 && ln < 36.8;

export async function customerWx(id) { // cached 30 min
  const ck = `cwx:${id}`, c = await rpc("get_setting", { k: ck }).catch(() => null);
  if (c && c.days && Date.now() - Date.parse(c.at) < 30 * 60e3) return c;
  const w = await systemWeather(id, { lightning: false });
  let storm = null; try { storm = await siteStorm(w.lat, w.lng, 12); } catch (e) {}
  const T = today();
  const out = { at: new Date().toISOString(), approx: w.approxLocation, storm,
    days: w.days.filter((d) => d.date >= T).slice(0, 7).map((d) => ({ date: d.date, code: d.code, tmax: d.tmax, tmin: d.tmin, rain: d.rain, gust: d.gust, thunderH: d.thunderH, thunderAt: d.thunderAt?.[0] || null, hail: d.hail, pv: d.pvExp ?? null })),
    alerts: w.alerts.filter((a) => a.cust).map((a) => ({ sev: a.sev, text: a.cust })), lat: w.lat, lng: w.lng };
  rpc("set_setting", { k: ck, v: out }).catch(() => {});
  return out;
}

export async function saveCustomerLoc(id, name, b) {
  const lat = Number(b.lat), lng = Number(b.lng);
  if (!inLebanon(lat, lng)) throw new Error("الموقع خارج لبنان، تأكد من تفعيل GPS");
  const locs = (await rpc("get_setting", { k: "locations" })) || {};
  const prev = locs[String(id)];
  locs[String(id)] = [Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6];
  await rpc("set_setting", { k: "locations", v: locs });
  const meta = (await rpc("get_setting", { k: "locmeta" }).catch(() => null)) || {};
  meta[String(id)] = { by: "customer", mode: b.mode || "map", acc: Math.round(Number(b.acc) || 0) || null, at: new Date().toISOString() };
  await rpc("set_setting", { k: "locmeta", v: meta });
  await rpc("set_setting", { k: `cwx:${id}`, v: { at: "1970-01-01T00:00:00Z" } }).catch(() => {});
  const moved = prev ? Math.round(Math.hypot((prev[0] - lat) * 111, (prev[1] - lng) * 92) * 1000) : null;
  const how = b.mode === "gps" ? `GPS${b.acc ? ` ±${Math.round(b.acc)} م` : ""}` : b.mode === "telegram" ? "من تلغرام" : "على الخريطة";
  await tgSend(`📍 <b>${esc(name)}</b> أكّد موقع النظام (${how})${moved !== null ? ` — يبعد ${moved} م عن الموقع السابق` : ""}\nhttps://maps.google.com/?q=${lat},${lng}`).catch(() => {});
}
