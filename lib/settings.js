// Live inverter settings (read from the inverter itself via strategy/dynamicControl/read) and a fleet audit.
import { call, callGet, stationDevices, devicesLatest, DeyeError } from "./deye.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (v) => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v));

const FRIENDLY = [[/2104006|offline/i, "الإنفرتر غير متصل للتحكم حالياً (جرّب نهاراً والإنفرتر شغّال)"], [/2104005|not supported/i, "القراءة عبر dynamicControl غير مدعومة لهذا الموديل حالياً"], [/2101040|not found/i, "الجهاز غير موجود على الحساب"]];

// Register map returned by /strategy/dynamicControl/read (hex addr -> value), per working Deye integrations.
const WMODE = { 0: "SELLING_FIRST", 1: "ZERO_EXPORT_TO_LOAD", 2: "ZERO_EXPORT_TO_CT" };
const PROFILES = [[0, 1], [-0x66, 10]]; // [offset, powerScale]; single-phase LP1 base, or 3-phase LP3 shifted
const MARKERS = [0x00f4, 0x00f8];
const onoff = (v) => (v ? "on" : "off");
function decodeRegisters(regs) {
  if (!regs) return null;
  const R = {}; for (const [k, v] of Object.entries(regs)) R[String(k).toUpperCase().padStart(4, "0")] = v;
  const hit = PROFILES.find(([off]) => MARKERS.every((m) => R[(m + off & 0xffff).toString(16).toUpperCase().padStart(4, "0")] !== undefined));
  if (!hit) return null;
  const [off, pscale] = hit;
  const reg = (a) => { const v = R[(a + off & 0xffff).toString(16).toUpperCase().padStart(4, "0")]; const n = Number(v); return v === undefined || isNaN(n) ? null : n; };
  const s = {};
  const wm = reg(0x00f4); if (wm !== null && WMODE[wm | 0] !== undefined) s.workMode = WMODE[wm | 0];
  const sell = reg(0x00f7); if (sell !== null) s.solarSellAction = onoff(sell | 0);
  const gc = reg(0x00e8); if (gc !== null) s.gridChargeAction = onoff(gc | 0);
  const tou = reg(0x00f8); if (tou !== null) s.touAction = onoff((tou | 0) & 1);
  const mc = reg(0x00d2); if (mc !== null) s.maxChargeCurrent = mc | 0;
  const md = reg(0x00d3); if (md !== null) s.maxDischargeCurrent = md | 0;
  const gca = reg(0x00e6); if (gca !== null) s.gridChargeAmpere = gca | 0;
  const msp = reg(0x00f5); if (msp !== null) s.maxSellPower = Math.round(msp / pscale);
  const slots = [];
  for (let i = 0; i < 6; i++) {
    const t = reg(0x00fa + i), p = reg(0x0100 + i), soc = reg(0x010c + i);
    if (t === null || p === null || soc === null) break;
    const hhmm = t | 0; const ch = reg(0x0112 + i);
    slots.push({ time: `${String(Math.floor(hhmm / 100)).padStart(2, "0")}:${String(hhmm % 100).padStart(2, "0")}`, power: Math.round(p / pscale), soc: soc | 0, enableGridCharge: ch === null ? undefined : onoff((ch | 0) & 1) });
  }
  if (slots.length === 6) s.timeUseSettingItems = slots;
  return Object.keys(s).length ? s : null;
}

// /config/system is a stored-copy read that works on many models when dynamicControl does not.
async function readConfigSystem(sn) {
  const j = await call("/v1.0/config/system", { deviceSn: sn }).catch(() => null);
  if (!j || j.success === false) return null;
  const s = {};
  if (j.systemWorkMode) s.workMode = j.systemWorkMode;
  if (j.energyPattern) s.energyPattern = j.energyPattern;
  if (j.maxSellPower != null) s.maxSellPower = num(j.maxSellPower);
  if (j.maxSolarPower != null) s.maxSolarPower = num(j.maxSolarPower);
  return Object.keys(s).length ? s : null;
}

export async function readSettings(sn, waitMs = 28000) {
  let decoded = null, dynErr = null;
  try {
    const r = await call("/v1.0/strategy/dynamicControl/read", { deviceSn: sn });
    const orderId = r.orderId;
    if (orderId) {
      const t0 = Date.now();
      while (Date.now() - t0 < waitMs) {
        await sleep(2500);
        const j = await call("/v1.0/strategy/dynamicControl/readResult", { orderId }).catch(() => null);
        if (!j) continue;
        let regs = j.analysisResult ?? j.registers ?? null;
        if (typeof regs === "string") { try { regs = JSON.parse(regs); } catch { regs = null; } }
        if (regs) { decoded = decodeRegisters(regs); if (decoded) break; }
        if (j.workMode) { const { code, msg, success, requestId, ...data } = j; decoded = data; break; } // legacy shape
      }
    }
  } catch (e) { const f = FRIENDLY.find(([re]) => re.test(e.message)); dynErr = f ? f[1] : e.message; }

  const sys = await readConfigSystem(sn).catch(() => null);
  if (decoded || sys) {
    const merged = { ...(decoded || {}) };
    if (sys) for (const k of ["workMode", "energyPattern", "maxSellPower", "maxSolarPower"]) if (sys[k] != null && merged[k] == null) merged[k] = sys[k];
    merged._source = decoded ? (sys ? "dynamicControl+config/system" : "dynamicControl") : "config/system";
    return merged;
  }
  throw new DeyeError(dynErr || "الإنفرتر لم يرد على أمر القراءة (قد يكون غير متصل)");
}

const LKEYS = ["RatedPower", "BatteryRatedCapacity", "BMSChargeCurrentLimit", "BMSDischargeCurrentLimit", "SOC", "BatteryVoltage", "DCPowerPV1"];
export async function stationSettings(id) {
  const devs = (await stationDevices(id)).filter((d) => /INVERTER/i.test(d.deviceType || ""));
  const latest = devs.length ? await devicesLatest(devs.map((d) => d.deviceSn)).catch(() => []) : [];
  const inverters = await Promise.all(devs.map(async (d) => {
    const l = latest.find((x) => x.deviceSn === d.deviceSn);
    const info = {}; for (const it of l?.dataList || []) if (LKEYS.includes(it.key)) info[it.key] = num(it.value);
    try { return { sn: d.deviceSn, online: d.connectStatus === 1 || d.connectStatus === "1" || d.connectStatus === undefined, info, settings: await readSettings(d.deviceSn) }; }
    catch (e) { return { sn: d.deviceSn, info, error: e.message }; }
  }));
  return { inverters, audit: auditStation(inverters), readAt: Date.now() };
}

const WM = { SELLING_FIRST: "بيع للشبكة أولاً", ZERO_EXPORT_TO_LOAD: "Zero Export للحمل", ZERO_EXPORT_TO_CT: "Zero Export مع CT" };
export const workModeName = (w) => WM[w] || w;
const minTouSoc = (s) => (s.touAction === "on" ? Math.min(...(s.timeUseSettingItems || []).map((x) => num(x.soc)).filter((v) => v !== null)) : null);

export function auditStation(inverters) {
  const F = [];
  const ok = inverters.filter((i) => i.settings);
  for (const inv of ok) {
    const s = inv.settings, tag = inverters.length > 1 ? `[${inv.sn}] ` : "";
    const cap = inv.info.BatteryRatedCapacity;
    const minSoc = minTouSoc(s);
    if (cap && s.maxChargeCurrent && s.maxChargeCurrent / cap > 0.55) F.push({ lvl: "warn", t: `${tag}تيار الشحن الأقصى ${s.maxChargeCurrent}A على بطارية ${cap}Ah (${(s.maxChargeCurrent / cap).toFixed(2)}C) — أعلى من 0.5C الموصى به لليثيوم.` });
    if (cap && s.maxDischargeCurrent && s.maxDischargeCurrent / cap > 0.8) F.push({ lvl: "warn", t: `${tag}تيار التفريغ الأقصى ${s.maxDischargeCurrent}A على بطارية ${cap}Ah — مرتفع بالنسبة لسعة البطارية.` });
    if (s.maxChargeCurrent !== undefined && Number(s.maxChargeCurrent) < 20) F.push({ lvl: "warn", t: `${tag}تيار الشحن الأقصى ${s.maxChargeCurrent}A فقط — منخفض جداً، البطارية لن تشحن كفاية من الألواح.` });
    if (s.gridChargeAction === "on" && cap && s.gridChargeAmpere / cap > 0.3) F.push({ lvl: "info", t: `${tag}الشحن من الشبكة/المولد بتيار ${s.gridChargeAmpere}A — مرتفع؛ قد يحمّل المولد أو الشبكة.` });
    if (s.touAction !== "on") F.push({ lvl: "info", t: `${tag}Time of Use مطفأ — لا يوجد احتياط مضبوط للبطارية حسب الوقت.` });
    if (minSoc !== null && minSoc < 15) F.push({ lvl: "warn", t: `${tag}أدنى SOC في جدول الوقت ${minSoc}% — تفريغ عميق يقصّر عمر البطارية.` });
    if (minSoc !== null && minSoc >= 80) F.push({ lvl: "info", t: `${tag}البطارية محجوزة عند ${minSoc}% في كل الأوقات — جزء كبير من سعتها لا يُستعمل يومياً (مقبول إذا كانت للاحتياط عند الانقطاع).` });
    if (s.workMode === "SELLING_FIRST") F.push({ lvl: "info", t: `${tag}وضع العمل "بيع للشبكة أولاً" — تأكد أن هناك عداد صافي (Net Metering)، وإلا الطاقة تُهدر للشبكة.` });
    if (inv.info.RatedPower && s.maxSolarPower && s.maxSolarPower < inv.info.RatedPower * 0.8) F.push({ lvl: "info", t: `${tag}Max Solar Power مضبوط على ${s.maxSolarPower}W أقل من قدرة الإنفرتر (${inv.info.RatedPower}W) — قد يحدّ الإنتاج.` });
  }
  if (ok.length > 1) {
    const diff = (label, f) => { if (ok.some((i) => f(i) === undefined || f(i) === null)) return; const vals = ok.map(f).map((v) => JSON.stringify(v)); if (new Set(vals).size > 1) F.push({ lvl: "bad", t: `الإنفرترات على التوازي إعداداتها مختلفة في: ${label} (${ok.map((i) => `${i.sn}: ${f(i)}`).join(" / ")})` }); };
    diff("وضع العمل", (i) => i.settings.workMode);
    diff("Time of Use", (i) => i.settings.touAction);
    diff("جدول SOC", (i) => (i.settings.timeUseSettingItems || []).map((x) => `${x.time}:${x.soc}`).join(","));
    diff("تيار الشحن الأقصى", (i) => i.settings.maxChargeCurrent);
    diff("تيار التفريغ الأقصى", (i) => i.settings.maxDischargeCurrent);
    diff("الشحن من الشبكة", (i) => `${i.settings.gridChargeAction}/${i.settings.gridChargeAmpere}A`);
    diff("سعة البطارية المضبوطة (Ah)", (i) => i.info.BatteryRatedCapacity);
  }
  const off = inverters.filter((i) => i.error);
  if (off.length) F.push({ lvl: "info", t: `تعذرت قراءة الإعدادات من ${off.map((i) => i.sn).join("، ")}: ${off[0].error}` });
  const order = { bad: 0, warn: 1, info: 2, good: 3 };
  return F.sort((a, b) => order[a.lvl] - order[b.lvl]);
}

export { callGet };
