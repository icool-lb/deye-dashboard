// Every 5 minutes: EDL on/off per region → owner Telegram on each confirmed switch; keeps today's log for /edl.
import { rpc, cronAuth } from "./db.js";
import { tgSend } from "./tg.js";
import { edlScan, edlStep, edlText, dateNow } from "./edl.js";
export default async function handler(req, res) {
  if (!cronAuth(req, res)) return;
  try {
    const scan = await edlScan();
    const state = (await rpc("get_setting", { k: "edl_state" }).catch(() => null)) || {};
    const events = edlStep(scan, state);
    await rpc("set_setting", { k: "edl_state", v: state });
    if (events.length) {
      const log = (await rpc("get_setting", { k: "edl_log" }).catch(() => null)) || {}, d = dateNow();
      for (const k of Object.keys(log)) if (k < d && k !== "prev") delete log[k];
      log[d] = log[d] || {};
      for (const e of events) (log[d][e.region] = log[d][e.region] || []).push({ on: e.on, at: e.at });
      await rpc("set_setting", { k: "edl_log", v: log });
      const notify = await rpc("get_setting", { k: "edl_notify" }).catch(() => null);
      if (notify !== false) await tgSend(edlText(events)).catch(() => {});
    }
    res.status(200).json({ ok: true, regions: Object.keys(scan.regions).length, events });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
}
