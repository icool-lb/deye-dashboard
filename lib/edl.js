// EDL (state grid) on/off per region, live: every 5 minutes read the grid input of every online system, group by region,
// and when a region switches (confirmed on two scans) notify the owner. Systems with a generator on the grid input are left out.
import { stationList, devicesLatest } from "./deye.js";
import { rpc } from "./db.js";
import { stationGridSource, regionsFor, gridKeys } from "./gridlog.js";

const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : null; };
export const hmNow = (ms = Date.now()) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
export const dateNow = (ms = Date.now()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut" }).format(new Date(ms));
export const dur = (min) => (min >= 60 ? `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, "0")} س` : `${Math.round(min)} د`);

export async function edlScan() {
  const [sts, files, locs] = await Promise.all([stationList(), rpc("sfile_all").catch(() => ({})), rpc("get_setting", { k: "locations" }).catch(() => ({}))]);
  const live = sts.filter((s) => Date.now() / 1000 - Number(s.lastUpdateTime || 0) < 40 * 60 && !/NO_DEVICE/.test(s.connectionStatus || "") && !files?.[String(s.id)]?.gridIsGen);
  const cache = (await rpc("get_setting", { k: "grid_src" }).catch(() => null)) || {};
  const n0 = Object.keys(cache).length; let looked = 0;
  for (const s of live) { if (!cache[s.id] && looked < 15) { looked++; await stationGridSource(s.id, cache).catch(() => null); } }
  if (Object.keys(cache).length !== n0) await rpc("set_setting", { k: "grid_src", v: cache }).catch(() => {});
  const withSrc = live.filter((s) => cache[s.id]);
  const lat = await devicesLatest(withSrc.map((s) => cache[s.id].sn));
  const regions = await regionsFor(withSrc, files, locs);
  const R = {};
  for (const s of withSrc) {
    const d = lat.find((x) => x.deviceSn === cache[s.id].sn); if (!d) continue;
    const k = gridKeys(d.dataList) || cache[s.id].k, val = Object.fromEntries((d.dataList || []).map((i) => [i.key, i.value]));
    const vs = k.v.map((key) => n(val[key])).filter((x) => x !== null), f = k.f ? n(val[k.f]) : null;
    if (!vs.length) continue;
    const on = Math.max(...vs) > 150 && (f === null || f > 40);
    const reg = regions[String(s.id)] || "غير محدد";
    const r = (R[reg] = R[reg] || { n: 0, on: 0, names: [] });
    r.n++; if (on) r.on++; r.names.push(files?.[String(s.id)]?.customerName || s.name);
  }
  return { at: new Date().toISOString(), regions: R };
}

// compare with the saved state; a switch counts once it is seen on two scans in a row
export function edlStep(scan, state, nowMs = Date.now()) {
  const out = [], hm = hmNow(nowMs);
  for (const [reg, r] of Object.entries(scan.regions)) {
    const cur = r.on / r.n >= 0.5, st = state[reg];
    if (!st) { state[reg] = { on: cur, since: nowMs, sinceHm: hm }; continue; }
    st.n = r.n; st.onN = r.on;
    if (cur === st.on) { delete st.pend; continue; }
    if (!st.pend || st.pend.on !== cur) { st.pend = { on: cur, at: nowMs, hm }; continue; }
    const wasMin = (st.pend.at - st.since) / 60000;
    out.push({ region: reg, on: cur, at: st.pend.hm, wasMin, n: r.n, onN: r.on });
    state[reg] = { on: cur, since: st.pend.at, sinceHm: st.pend.hm, n: r.n, onN: r.on };
  }
  return out;
}

export function edlText(events) {
  return "⚡ <b>كهرباء الدولة حسب المنطقة</b>\n" + events.map((e) => `${e.on ? "✅ رجعت" : "❌ انقطعت"} — <b>${e.region}</b> ${e.at} (${e.onN}/${e.n} أنظمة)${e.wasMin > 1 ? ` · كانت ${e.on ? "مقطوعة" : "موجودة"} ${dur(e.wasMin)}` : ""}`).join("\n");
}

// today's on/off windows per region for the owner (/edl)
export function edlTodayText(log, state) {
  const regs = Object.keys(state).sort((a, b) => a.localeCompare(b, "ar"));
  if (!regs.length) return "لا توجد بيانات بعد — تبدأ المتابعة مع أول قراءة.";
  return "⚡ <b>كهرباء الدولة اليوم حسب المنطقة</b>\n\n" + regs.map((reg) => {
    const st = state[reg], ev = log?.[reg] || [];
    const wins = []; let open = null;
    for (const e of ev) { if (e.on) open = e.at; else { wins.push(`${open || "…"}–${e.at}`); open = null; } }
    if (st.on) wins.push(`${open || st.sinceHm || "…"}–الآن`);
    return `${st.on ? "✅" : "❌"} <b>${reg}</b> ${st.on ? "موجودة" : "مقطوعة"} منذ ${st.sinceHm}${st.n ? ` (${st.onN ?? "?"}/${st.n})` : ""}\n   ${wins.length ? "🕐 " + wins.join("، ") : "لم تأتِ اليوم"}`;
  }).join("\n");
}
