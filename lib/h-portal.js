// Customer portal API (read-only, one station): /api/portal?s=ID&t=TOKEN&op=info|now|day|month
import { stationList, stationLatest, frameRows, today, isDate, addDays, round } from "./deye.js";
import { portalOk, portalToken } from "./portal.js";
import { guard } from "./deye.js";
import { rpc } from "./db.js";
import { stationLL, forecastKwh } from "./weather.js";
import { stationLive } from "./live.js";
import { subPayload } from "./tgtokens.js";
import { systemWeather } from "./wx.js";
import { siteStorm } from "./storm.js";
import { tgSend, esc } from "./tg.js";
import { createRequest, KINDS, STATUS } from "./custreq.js";
import { customerWx, saveCustomerLoc } from "./custshared.js";
import { groupAccessOk } from "./group.js";
const body = (req) => (typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {});
const LB = (la, ln) => la > 32.9 && la < 34.8 && ln > 34.9 && ln < 36.8; // Lebanon (with margin)
export default async function (req, res) {
  res.setHeader("cache-control", "no-store");
  const q = req.query || {};
  try {
    if (q.op === "link") { // owner only: get the customer link
      if (!guard(req, res)) return;
      return res.status(200).json({ ok: true, path: `/c.html?s=${encodeURIComponent(q.s)}&t=${portalToken(q.s)}` });
    }
    if (!portalOk(q.s, q.t)) return res.status(401).json({ ok: false, error: "الرابط غير صالح" });
    const id = q.s;
    if (!(await groupAccessOk(id, q.ses || req.headers["x-group-ses"], req))) return res.status(403).json({ ok: false, group: true, error: "هذا النظام يُفتح فقط من صفحة ياسين تشيكن عبر الرابط المرسل والرقم السري." });
    if (q.op === "live") return res.status(200).json({ ok: true, ...(await stationLive(id)) });
    if (q.op === "now") return res.status(200).json({ ok: true, latest: await stationLatest(id) });
    if (q.op === "day") { const date = isDate(q.date) ? q.date : today(); const rows = (await frameRows(id, date, date)).filter((r) => r.date === date).map((r) => ({ hm: r.hm, pv: r.pv, load: r.load, soc: r.soc })); return res.status(200).json({ ok: true, date, rows }); }
    if (q.op === "month") {
      const to = addDays(today(), -1), from = addDays(to, -364);
      const rows = (await rpc("daily", { station_id: Number(id), from, to })) || [];
      const months = {};
      for (const r of rows) { const m = r.date.slice(0, 7); const o = months[m] = months[m] || { m, pv: 0, load: 0, imp: 0, days: 0 }; o.pv += Number(r.pv_kwh) || 0; o.load += Number(r.load_kwh) || 0; o.imp += Number(r.import_kwh) || 0; o.days++; }
      return res.status(200).json({ ok: true, months: Object.values(months).map((o) => ({ ...o, pv: round(o.pv, 0), load: round(o.load, 0), imp: round(o.imp, 0) })) });
    }
    if (q.op === "tickets") {
      const all = (await rpc("ticket_list", { station_id: Number(id) }).catch(() => [])) || [];
      return res.status(200).json({ ok: true, kinds: KINDS, status: STATUS, tickets: all.filter((t) => t.source === "customer").slice(0, 6).map((t) => ({ id: t.id, title: String(t.title || "").replace(/^طلب زبون: /, ""), status: t.status, created_at: t.created_at, closed_at: t.closed_at })) });
    }
    const st = (await stationList()).find((s) => String(s.id) === String(id));
    if (!st) return res.status(404).json({ ok: false, error: "غير موجود" });
    const file = (await rpc("sfile_get", { station_id: Number(id) }).catch(() => null))?.data || {};
    if (q.op === "loc" && req.method === "POST") { // customer confirms the system's location (GPS on site or pin on the map)
      const b = body(req);
      try { await saveCustomerLoc(id, file.customerName || st.name, { ...b, mode: b.mode === "gps" ? "gps" : "map" }); } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
      return res.status(200).json({ ok: true });
    }
    if (q.op === "mreq" && req.method === "POST") {
      try { const ll = await stationLL(st).catch(() => null); return res.status(200).json({ ok: true, ...(await createRequest(id, st, file, ll, body(req))) }); }
      catch (e) { return res.status(e.code || 502).json({ ok: false, error: e.message }); }
    }
    if (q.op === "wx") return res.status(200).json({ ok: true, ...(await customerWx(id)) });
    let forecast = [];
    try { const ll = await stationLL(st); forecast = await forecastKwh(ll.lat, ll.lng, Number(st.installedCapacity) || 0); } catch (e) {}
    const ll = await stationLL(st).catch(() => null);
    const meta = ((await rpc("get_setting", { k: "locmeta" }).catch(() => null)) || {})[String(id)] || null;
    const bot = await rpc("get_setting", { k: "tg_bot" }).catch(() => null);
    return res.status(200).json({ ok: true, station: { id: st.id, name: file.customerName || st.name, kwp: st.installedCapacity, status: st.connectionStatus, lastUpdateTime: st.lastUpdateTime, start: st.startOperatingTime }, forecast, price: file.price || 0.3, loc: ll ? { lat: ll.lat, lng: ll.lng, approx: ll.approx, confirmed: meta?.by === "customer", at: meta?.at || null } : null, tgLink: bot ? `https://t.me/${bot}?start=${subPayload(id)}` : null });
  } catch (e) { res.status(502).json({ ok: false, error: e.message }); }
}
