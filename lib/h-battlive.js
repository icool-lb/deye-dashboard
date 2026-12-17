// Live battery snapshot per cluster: cell max/min + which pack (BMU), delta, temps, limits, flags.
import { handler, stationDevices, devicesLatest, DeyeError } from "./deye.js";

const num = (v) => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v));

export default handler(async (q) => {
  if (!q.id) throw new DeyeError("id مطلوب");
  const devs = await stationDevices(q.id);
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

  return { id: String(q.id), clusters };
});
