// Daily ~17:00 Beirut: weather outlook for every system with a location — owner digest on Telegram for the
// next 3 days, and a heads-up to subscribed customers for tomorrow / the day after (once per alert).
import { rpc, cronAuth } from "./db.js";
import { addDays, today } from "./deye.js";
import { stationsWithLL } from "./storm.js";
import { omFetch, wxDays, buildModel, forecastBalance, wxAlerts, dayName } from "./wx.js";
import { tgSend, tgTo, esc } from "./tg.js";
import { systemInfo } from "./devhist.js";
async function pool(items, size, fn) { let i = 0; await Promise.all(Array.from({ length: size }, async () => { while (i < items.length) { const it = items[i++]; try { await fn(it); } catch (e) {} } })); }
export default async function handler(req, res) {
  if (!cronAuth(req, res)) return;
  try {
    const dry = !!req.query?.dry;
    const T = today(), horizon = addDays(T, 2), tomorrow = addDays(T, 1);
    const st = (await stationsWithLL()).filter((s) => s.online);
    const cellKey = (s) => `${(Math.round(s.lat * 20) / 20).toFixed(2)},${(Math.round(s.lng * 20) / 20).toFixed(2)}`;
    const cells = {}; for (const s of st) (cells[cellKey(s)] = cells[cellKey(s)] || []).push(s);
    const keys = Object.keys(cells);
    const om = await omFetch(keys.map((k) => ({ lat: Number(k.split(",")[0]), lng: Number(k.split(",")[1]) })));
    const W = Object.fromEntries(keys.map((k, i) => [k, wxDays(om[i])]));
    const files = (await rpc("sfile_all").catch(() => ({}))) || {};
    const subs = (await rpc("sub_list").catch(() => [])) || [];
    const sent = (await rpc("get_setting", { k: "wx_sent" }).catch(() => null)) || {};
    const digest = []; let custMsgs = 0;
    await pool(st, 6, async (s) => {
      const w = W[cellKey(s)], file = files?.[s.id] || {};
      let bk = Number(file.batteryKwh) || null;
      if (!bk) { const c = await rpc("get_setting", { k: `batt:${s.id}` }).catch(() => null); bk = c?.kwh || null;
        if (!c || Date.now() - Date.parse(c.at) > 7 * 86400e3) { try { const inf = await systemInfo(s.id); if (inf.batteryKwh) { bk = Math.round(inf.batteryKwh * 10) / 10; await rpc("set_setting", { k: `batt:${s.id}`, v: { kwh: bk, at: new Date().toISOString() } }); } } catch (e) {} } }
      const rows = (await rpc("daily", { station_id: Number(s.id), from: addDays(T, -42), to: addDays(T, -1) }).catch(() => [])) || [];
      const model = buildModel(rows, w);
      const days = Object.values(w).filter((d) => d.date >= addDays(T, -14)).map((d) => ({ ...d }));
      forecastBalance(days, model, bk);
      const alerts = wxAlerts(days, { model, batteryKwh: bk, backup: rows.some((r) => Number(r.import_kwh) > 0.5) ? "grid" : "gen" })
        .filter((a) => a.from <= horizon && a.sev !== "low");
      await rpc("set_setting", { k: `wx:${s.id}`, v: { at: new Date().toISOString(), alerts } }).catch(() => {});
      if (!alerts.length) return;
      const name = file.customerName || s.name;
      digest.push(`• <b>${esc(name)}</b>\n  ${alerts.map((a) => esc(a.ar)).join("\n  ")}`);
      if (file.wxAlerts === false) return;
      const mine = subs.filter((x) => String(x.station_id) === s.id);
      const fresh = alerts.filter((a) => a.cust && a.from <= horizon && !sent[`${s.id}:${a.code}:${a.from}`]);
      if (!mine.length || !fresh.length) return;
      if (dry) { custMsgs += mine.length; return; }
      const text = `🌦️ <b>توقعات الطقس لنظامك — ${esc(name)}</b>\n\n${fresh.map((a) => esc(a.cust)).join("\n\n")}\n\niCOOL — COOL YOUR LIFE`;
      for (const sub of mine) { await tgTo(sub.chat_id, text).catch(() => {}); custMsgs++; }
      for (const a of fresh) sent[`${s.id}:${a.code}:${a.from}`] = T;
    });
    if (dry) return res.status(200).json({ ok: true, dry: true, systems: st.length, cells: keys.length, withAlerts: digest.length, wouldMessageCustomers: custMsgs, sample: digest.slice(0, 3) });
    if (digest.length) {
      const head = `🌦️ <b>توقعات الطقس للأنظمة (${dayName(tomorrow)} وما بعده)</b>\n`;
      let buf = head;
      for (const d of digest) { if ((buf + d).length > 3800) { await tgSend(buf).catch(() => {}); buf = head; } buf += d + "\n"; }
      await tgSend(buf).catch(() => {});
    }
    await rpc("set_setting", { k: "wx_sent", v: Object.fromEntries(Object.entries(sent).filter(([, v]) => v >= addDays(T, -5))) });
    res.status(200).json({ ok: true, systems: st.length, cells: keys.length, withAlerts: digest.length, customerMessages: custMsgs });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
}
