// Live battery snapshot per cluster/pack: cell max/min + which pack (BMU), delta, temps, limits, flags.
import { stationDevices, devicesLatest } from "./deye.js";

const num = (v) => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v));

export async function batteryPacks(id) {
  const devs = await stationDevices(id);
  const batts = devs.filter((d) => /BATTERY/i.test(d.deviceType || ""));
  const byId = Object.fromEntries(devs.map((d) => [d.deviceId, d]));
  const parentInv = (b) => {
    let cur = b, hops = 0;
    while (cur && hops++ < 6) {
      if (/INVERTER/i.test(cur.deviceType || "") && cur !== b) return cur.deviceSn;
      cur = byId[cur.parentId];
    }
    return null;
  };
  const sns = batts.map((b) => b.deviceSn);
  const latest = sns.length ? await devicesLatest(sns).catch(() => []) : [];
  const byn = (L) => Object.fromEntries((L?.dataList || []).map((p) => [p.key, p.value]));

  const clusters = batts
    .map((b) => {
      const L = latest.find((x) => x.deviceSn === b.deviceSn);
      if (!L) return null;
      const m = byn(L);
      const maxV = num(m.MaxCellV), minV = num(m.MinCellV);
      return {
        sn: b.deviceSn,
        inverter: parentInv(b),
        online: b.connectStatus === 1 || b.connectStatus === "1",
        time: L.collectionTime ? Number(L.collectionTime) : null,
        packs: num(m.PackNumber),
        status: m.BatteryStatus || null,
        voltage: num(m.BatteryVoltage),
        current: num(m.BatteryCurrent),
        soc: num(m.BatterySOC),
        soh: num(m.BatterySOH),
        maxCell: { v: maxV, pack: num(m.VoltageCellMaxBMU), cell: num(m.VoltageCellMaxLocal) },
        minCell: { v: minV, pack: num(m.VoltageCellMinBMU), cell: num(m.VoltageCellMinLocal) },
        delta: maxV != null && minV != null ? Math.round((maxV - minV) * 1000) : null,
        tempMax: { c: num(m.TemperatureCellMax), pack: num(m.TemperatureCellMaxBMU) },
        tempMin: { c: num(m.TemperatureCellMin), pack: num(m.TemperatureCellMinBMU) },
        bmsTemp: num(m.BMSTemp),
        chargeLimit: num(m.ChargeCurrentLimit),
        dischargeLimit: num(m.DischargeCurrentLimit),
        chargeOk: m.ChargeForbiddenMark || null,
        dischargeOk: m.DisChargeForbiddenMark || null,
        cycles: num(m.CycleTimes),
        overCharge: num(m.OverChargeTimes),
        overDischarge: num(m.OverDischargeTimes),
      };
    })
    .filter(Boolean);

  return clusters;
}

const med = (a) => { const b = a.filter((x) => x != null).sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : null; };
const r1 = (v) => (v == null ? "—" : Math.round(v * 10) / 10);
// Findings from the live per-pack readings: a pack that is out of the bank (isolated, BMS off, breaker off),
// over-discharged cells, large cell spread, a pack far from the others.
export function packFindings(C) {
  const out = []; if (!C || !C.length) return out;
  const ev = (c) => `SN ${c.sn} · ${r1(c.voltage)} V · ${r1(c.current)} A · SOC ${r1(c.soc)}% · SOH ${r1(c.soh)}% · cells ${c.minCell.v ?? "—"}–${c.maxCell.v ?? "—"} V (Δ ${c.delta ?? "—"} mV) · ${c.tempMin.c ?? "—"}–${c.tempMax.c ?? "—"} °C · ${c.status || "no status"}`;
  const Vm = med(C.map((c) => c.voltage)), Sm = med(C.map((c) => c.soc)), Im = med(C.map((c) => (c.current == null ? null : Math.abs(c.current))));
  const multi = C.length >= 2, all = C.map(ev);
  const outP = multi ? C.filter((c) => (Vm != null && c.voltage != null && c.voltage < Vm - 2) || (Sm != null && c.soc != null && c.soc <= Sm - 25) || (Im != null && Im >= 1 && c.current != null && Math.abs(c.current) < 0.3 && !c.status)) : [];
  for (const c of outP) out.push({ code: "BATT_PACK_OUT", sev: "high", sn: c.sn,
    ar: { title: `بطارية خارج المنظومة (SN ${c.sn})`, detail: `هذه البطارية لا تشارك مع الباقي: جهدها ${r1(c.voltage)} V مقابل ${r1(Vm)} V للباقي، وشحنها ${r1(c.soc)}% مقابل ${r1(Sm)}%، وتيارها ${r1(c.current)} A بينما الباقي ${c.current != null && Im ? "تشحن/تفرّغ بحوالي " + r1(Im) + " A" : "تعمل"}. الخلايا ${c.minCell.v ?? "—"}–${c.maxCell.v ?? "—"} V (فرق ${c.delta ?? "—"} mV). على الأرجح قاطعها مفصول أو الـ BMS فصلها للحماية أو كابل/وصلة مقطوعة. البطاريات الباقية تحمل كل الحمل والسعة الفعلية أقل.` },
    en: { title: `Battery pack out of the bank (SN ${c.sn})`, detail: `This pack is not taking part: ${r1(c.voltage)} V vs ${r1(Vm)} V for the others, SOC ${r1(c.soc)}% vs ${r1(Sm)}%, current ${r1(c.current)} A while the others carry about ${r1(Im)} A. Cells ${c.minCell.v ?? "—"}–${c.maxCell.v ?? "—"} V (Δ ${c.delta ?? "—"} mV). Likely its breaker is off, the BMS has isolated it for protection, or a power/link cable is open. The other packs carry the whole load and usable capacity is reduced.` },
    ev: all, reqAr: ["يرجى توضيح سبب فصل هذه البطارية من الـ BMS، وطريقة إعادة شحنها بأمان من جهد خلايا منخفض، أو استبدالها ضمن الكفالة."], reqEn: ["Please explain why the BMS isolated this pack, how to safely recover it from the low cell voltage, or replace it under warranty."] });
  for (const c of C) {
    if (c.minCell.v != null && c.minCell.v < 2.9 && !outP.includes(c)) out.push({ code: "BATT_CELL_LOW", sev: "high", sn: c.sn,
      ar: { title: `خلية بجهد منخفض جداً (SN ${c.sn})`, detail: `أدنى خلية ${c.minCell.v} V — تحت حد التفريغ العميق.` }, en: { title: `Cell below deep-discharge limit (SN ${c.sn})`, detail: `Lowest cell ${c.minCell.v} V.` }, ev: [ev(c)] });
    else if (c.delta != null && c.delta >= 100 && !outP.includes(c)) out.push({ code: "BATT_CELL_DELTA", sev: "med", sn: c.sn,
      ar: { title: `عدم توازن خلايا (SN ${c.sn})`, detail: `فرق الخلايا ${c.delta} mV (الطبيعي أقل من 50).` }, en: { title: `Cell imbalance (SN ${c.sn})`, detail: `Cell spread ${c.delta} mV (normal < 50 mV).` }, ev: [ev(c)] });
  }
  return out;
}
