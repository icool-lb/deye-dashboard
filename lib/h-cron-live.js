// Every 5 minutes: for stations with subscribed customers, read the live state and send alerts on Telegram.
import { stationList } from "./deye.js";
import { stationLive, recordGenStart } from "./live.js";
import { rpc, cronAuth } from "./db.js";
import { tgTo } from "./tg.js";
import { diff, DEFAULT_PREFS, urgentMsg, quietNow } from "./custalerts.js";
import { applyLoads } from "./smartloads.js";
import { hasLink as ewLinked } from "./ewelink.js";
import { hasAccount as greeLinked } from "./gree.js";
import { hasAccount as tuyaLinked } from "./tuya.js";
import { esc } from "./tg.js";
import { groupOfStations, activeFaults, farmDiff, addEvents, plain, groupCfg, GROUPS } from "./group.js";
import { sensorReadings, sensorDiff, stringCheck, gtiToday, accumulate } from "./farm.js";
import { stationLL } from "./weather.js";
async function pool(items, size, fn) { let i = 0; await Promise.all(Array.from({ length: size }, async () => { while (i < items.length) { const it = items[i++]; try { await fn(it); } catch (e) {} } })); }
export default async function handler(req, res) {
  if (!cronAuth(req, res)) return;
  try {
    const subs = (await rpc("sub_list")) || [];
    const files = (await rpc("sfile_all")) || {};
    // loads run only on the system's own linked accounts
    const links = {};
    for (const k of Object.keys(files).filter((k) => (files[k]?.loads || []).length && files[k]?.loadsOn !== false)) links[k] = { gree: await greeLinked(k), ew: await ewLinked(k), tuya: await tuyaLinked(k) };
    const usableIn = (k) => (l) => (l.kind === "gree" ? links[k]?.gree : l.kind === "tuya" ? links[k]?.tuya : links[k]?.ew);
    const loadIds = Object.keys(links).filter((k) => files[k].loads.some(usableIn(k)));
    const groups = await groupOfStations().catch(() => ({}));
    const ids = [...new Set([...subs.map((s) => String(s.station_id)), ...loadIds, ...Object.keys(groups)])];
    if (!ids.length) return res.status(200).json({ ok: true, stations: 0 });
    const [prev, sts] = await Promise.all([rpc("lstate_get", { ids }), stationList()]);
    let sent = 0;
    await pool(ids, 5, async (id) => {
      const live = await stationLive(id); if (!live.flow?.ok) return;
      const gi = groups[id];
      const file = files?.[id] || {}, prefs = { ...DEFAULT_PREFS, ...(file.alerts || {}), ...(gi?.alerts || {}) };
      const name = gi ? `${gi.title} — ${gi.label}` : file.customerName || sts.find((s) => String(s.id) === id)?.name || id;
      const { msgs, state } = diff(name, live, prev?.[id] || {}, prefs);
      if (gi && prefs.farm) { // farms: inverter fault, overheating, output lost
        const faults = await activeFaults(id).catch(() => null);
        let gti = [], ll = null;
        try { const st0 = sts.find((x) => String(x.id) === id); if (st0) { ll = await stationLL(st0); gti = await gtiToday(ll); } } catch (e) {}
        const H = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
        const fd = farmDiff(name, live, prev?.[id] || {}, prefs, faults, { lat: ll?.lat, lng: ll?.lng, g: gti[H] ?? null });
        msgs.push(...fd.msgs.map((m) => m.text)); Object.assign(state, fd.state);
        await accumulate(id, live.flow).catch(() => {});
        try { // keep learning which PV inputs are used and their best currents (parallel strings)
          const f = live.flow, curt = (f.soc ?? 0) >= 96 && (f.pv || 0) <= (f.load || 0) * 1.15 + 1;
          await stringCheck(f, {}, { gNow: gti[H] ?? 0, curtailed: curt });
        } catch (e) {}
      }
      if (gi && msgs.length) await addEvents(gi.slug, msgs.map((m) => ({ site: gi.label, text: plain(m).split("\n").slice(1).join(" — ") }))).catch(() => {});
      if (state.genStartEvt && state.genStartEvt.ts !== prev?.[id]?.genStartEvt?.ts) await recordGenStart(id, state.genStartEvt.soc).catch(() => {});
      if (loadIds.includes(id)) {
        const acts = await applyLoads(id, file.loads.filter(usableIn(id)), live, state).catch(() => []);
        const okActs = acts.filter((a) => !a.error);
        if (okActs.length) msgs.push(`<b>${esc(name)}</b>\n🔌 تحكم ذكي بالأحمال:\n` + okActs.map((a) => `${a.act === "off" ? "⏸️ فُصل" : "▶️ شُغّل"} ${esc(a.name)} — ${esc(a.why)}`).join("\n"));
      }
      const out = prefs.quiet && quietNow() ? msgs.filter(urgentMsg) : msgs;
      for (const m of out) for (const s of subs.filter((x) => String(x.station_id) === id)) { await tgTo(s.chat_id, m).catch(() => {}); sent++; }
      await rpc("lstate_set", { station_id: Number(id), state });
    });
    // farm climate sensors (Tuya) per group → subscribers of any of the group's sites
    for (const g of Object.keys(GROUPS)) {
      try {
        const cfg = await groupCfg(g); if (!cfg.sensors?.length) continue;
        const rd = await sensorReadings(cfg); const k = `gsens:${g}`;
        const { msgs, state } = sensorDiff(cfg, rd, (await rpc("get_setting", { k }).catch(() => null)) || {});
        await rpc("set_setting", { k, v: state });
        if (!msgs.length) continue;
        const chats = [...new Set(subs.filter((x) => cfg.sites.some((s) => String(s.id) === String(x.station_id))).map((x) => String(x.chat_id)))];
        for (const m of msgs) for (const c of chats) { await tgTo(c, m.text).catch(() => {}); sent++; }
        await addEvents(g, msgs.map((m) => ({ site: m.site, text: plain(m.text).split("\n").slice(1).join(" — ") }))).catch(() => {});
      } catch (e) {}
    }
    res.status(200).json({ ok: true, stations: ids.length, sent });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
}
