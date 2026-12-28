// Automatic diagnosis of one system from the last N days of 5-minute inverter data + Deye alarms.
// Each finding is bilingual and carries evidence lines and requests for Deye / the factory.
import { batteryPacks, packFindings } from "./battpacks.js";
import { systemInfo, alertsOf, lastDays, invHistory, pool, localHM, localDate, localHour } from "./devhist.js";

const r1 = (v) => Math.round(v * 10) / 10, r2 = (v) => Math.round(v * 100) / 100;
const rng = (a) => (a.length ? `${r1(Math.min(...a))} – ${r1(Math.max(...a))}` : "—");

function analyzeInverter(inv, F, multi) {
  const k = inv.keys, out = [], sn = inv.sn, tag = multi ? ` (SN ${sn})` : "";
  if (!F.length) {
    out.push({ code: "NO_DATA", sev: "med", sn, ar: { title: "لا توجد بيانات من الانفرتر" + tag, detail: "لم تصل أي قراءات خلال الفترة. تحقق من الداتالوجر والإنترنت." }, en: { title: "No data from inverter" + tag, detail: "No readings were received in the period. Check the data logger and internet link." }, ev: [] });
    return out;
  }
  const v = (o, key) => (key ? o[key] : null);
  // logger gaps
  const gaps = []; for (let i = 1; i < F.length; i++) { const d = F[i].t - F[i - 1].t; if (d > 900) gaps.push([F[i - 1].t, F[i].t, Math.round(d / 60)]); }
  const nightGaps = gaps.filter((g) => { const h = localHour(g[0]); return h >= 0 && h < 7; });
  if (gaps.length >= 3) out.push({ code: "LOGGER_GAPS", sev: "low", sn,
    ar: { title: "انقطاع متكرر في إرسال البيانات" + tag, detail: `${gaps.length} انقطاع أطول من 15 دقيقة${nightGaps.length >= 3 ? "، أغلبها ليلاً في وقت متقارب (راوتر أو إنترنت ينطفئ على الأرجح)" : ""}. ليس انقطاع كهرباء.` },
    en: { title: "Repeated data-logger gaps" + tag, detail: `${gaps.length} gaps longer than 15 min${nightGaps.length >= 3 ? ", mostly at night at a similar time (router or internet off)" : ""}. Not a power outage.` },
    ev: gaps.slice(-6).map((g) => `${localHM(g[0])} → ${localHM(g[1])} (${g[2]} min)`) });

  // output cuts
  if (k.load) {
    const cuts = []; let cur = null, prev = null;
    for (const o of F) {
      const lv = v(o, k.load), off = lv !== null && lv < 150;
      if (off && !cur) cur = { a: o.t, soc: prev ? v(prev, k.soc) : v(o, k.soc), grid: (v(o, k.grid) || 0) > 150, gen: (v(o, k.gen) || 0) > 150 };
      if (!off && cur) { cur.b = o.t; cuts.push(cur); cur = null; }
      prev = o;
    }
    if (cur) { cur.b = null; cuts.push(cur); }
    const lowBatt = cuts.filter((c) => !c.grid && (c.soc === null || c.soc <= 20));
    const withSrc = cuts.filter((c) => c.grid || c.gen);
    const other = cuts.filter((c) => !lowBatt.includes(c) && !withSrc.includes(c));
    const fmt = (c) => `${localHM(c.a)} → ${c.b ? localHM(c.b) : "now"} · SOC ${c.soc ?? "—"}%${c.grid ? " · grid ON" : ""}${c.gen ? " · GEN ON" : ""}`;
    if (withSrc.length) out.push({ code: "CUT_WITH_SOURCE", sev: "high", sn,
      ar: { title: "انقطاع عن الأحمال رغم وجود الدولة أو المولد" + tag, detail: `${withSrc.length} مرة فصل الانفرتر الأحمال بينما فولت الدولة/المولد موجود. غالباً عطل يوقف الانفرتر (مثل F56 فولت بطارية منخفض) أو الشحن من المصدر غير مفعّل.` },
      en: { title: "Load output cut while grid/generator present" + tag, detail: `${withSrc.length} times the inverter dropped the load while grid/generator voltage was present. Usually a fault that stops the inverter (e.g. F56 low battery voltage) or charging from the source is disabled.` },
      ev: withSrc.slice(0, 8).map(fmt),
      reqEn: ["Please explain why the load output opens while grid/GEN voltage is present, and the correct settings to keep the bypass active."], reqAr: ["توضيح سبب فصل الأحمال مع وجود الدولة/المولد والإعدادات الصحيحة لإبقاء التمرير."] });
    if (lowBatt.length) out.push({ code: "CUT_LOW_BATTERY", sev: "high", sn,
      ar: { title: "انقطاع بسبب فراغ البطارية" + tag, detail: `${lowBatt.length} انقطاع بعد وصول البطارية لنسبة الفصل بدون دولة أو مولد.` },
      en: { title: "Outage after battery depletion" + tag, detail: `${lowBatt.length} outage(s) after the battery reached cut-off with no grid or generator.` },
      ev: lowBatt.slice(0, 8).map(fmt) });
    if (other.length) out.push({ code: "CUT_OTHER", sev: "med", sn,
      ar: { title: "انقطاعات قصيرة عن الأحمال" + tag, detail: `${other.length} انقطاع والبطارية فوق 20%. قد يكون أثناء التحويل إلى المولد أو حماية حمل زائد.` },
      en: { title: "Short load interruptions" + tag, detail: `${other.length} interruption(s) with battery above 20%. Possibly during transfer to generator or overload protection.` },
      ev: other.slice(0, 8).map(fmt) });
  }

  // GEN reading while grid ON
  if (k.grid && k.gen) {
    const on = F.filter((o) => (v(o, k.grid) || 0) > 150), hi = on.filter((o) => (v(o, k.gen) || 0) > 253 && !(v(o, k.genP) > 50));
    if (hi.length >= 3 && hi.length >= on.length * 0.3) {
      const fr = [...new Set(hi.map((o) => v(o, k.genF)).filter((x) => x !== null))];
      const offV = F.filter((o) => !((v(o, k.grid) || 0) > 150)).map((o) => v(o, k.gen)).filter((x) => x > 150);
      out.push({ code: "GEN_READING_GRID_ON", sev: "med", sn,
        ar: { title: "قراءة غير طبيعية لمدخل المولد أثناء وجود الدولة" + tag, detail: `عند وصل الدولة يقرأ مدخل المولد ${rng(hi.map((o) => v(o, k.gen)))} V وتردد ثابت (${fr.slice(0, 4).join(" / ")} Hz) وقدرة المولد 0. بدون دولة القراءة طبيعية (${rng(offV)} V). الأرجح خلل قياس/برنامج — يُقاس بالأفوميتر للتأكد.` },
        en: { title: "Abnormal GEN-port reading while grid is connected" + tag, detail: `With grid ON the GEN port reads ${rng(hi.map((o) => v(o, k.gen)))} V with a frozen frequency (${fr.slice(0, 4).join(" / ")} Hz) and 0 W generator power. With grid OFF it reads normally (${rng(offV)} V). Likely a metering/firmware issue — to be confirmed with a meter.` },
        ev: [`Grid-ON samples with GEN > 253 V: ${hi.length} / ${on.length}`, `Grid voltage at same time: ${rng(hi.map((o) => v(o, k.grid)))} V`, ...hi.slice(0, 3).map((o) => `${localHM(o.t)} grid ${v(o, k.grid)} V ${v(o, k.gridF) ?? "—"} Hz · GEN ${v(o, k.gen)} V ${v(o, k.genF) ?? "—"} Hz · ${v(o, k.genP) ?? 0} W`)],
        reqEn: [`Please confirm whether this GEN-port reading is a known metering/firmware issue (MAIN ${inv.main || "?"} / HMI ${inv.hmi || "?"}).`, "Please confirm there is no real voltage on the GEN terminals in this state.", "If a firmware update fixes it, please share the version and update procedure."],
        reqAr: ["تأكيد إن كانت قراءة مدخل المولد خللاً معروفاً في البرنامج أو القياس.", "تأكيد عدم وجود فولت حقيقي على أطراف المولد في هذه الحالة.", "إرسال إصدار البرنامج الذي يصلح المشكلة وطريقة التحديث."] });
    }
  }

  // grid quality
  if (k.grid) {
    const gv = F.map((o) => v(o, k.grid)).filter((x) => x > 150);
    let sw = 0, p = null; for (const o of F) { const on = (v(o, k.grid) || 0) > 150; if (p !== null && on !== p) sw++; p = on; }
    const hi = gv.filter((x) => x > 253).length, lo = gv.filter((x) => x < 195).length;
    if (hi >= 3 || lo >= 3 || sw > 40) out.push({ code: "GRID_QUALITY", sev: "low", sn,
      ar: { title: "جودة كهرباء الدولة" + tag, detail: `الفولت ${rng(gv)} V · قراءات أعلى من 253 V: ${hi} · أقل من 195 V: ${lo} · عدد مرات دخول/خروج: ${sw}.` },
      en: { title: "Grid (EDL) power quality" + tag, detail: `Voltage ${rng(gv)} V · samples above 253 V: ${hi} · below 195 V: ${lo} · on/off switches: ${sw}.` }, ev: [] });
  }

  // battery / BMS
  if (k.ccl) {
    const days = {}; let pc = null;
    for (const o of F) { const c = v(o, k.ccl); if (pc > 0 && c === 0 && (v(o, k.soc) || 0) >= 90) { const d = localDate(o.t); days[d] = (days[d] || 0) + 1; } if (c !== null) pc = c; }
    const bad = Object.entries(days).filter(([, n]) => n >= 6); if (bad.length < 2) bad.length = 0;
    if (bad.length) out.push({ code: "BMS_CHARGE_STOPS", sev: "med", sn,
      ar: { title: "الـ BMS يوقف الشحن مراراً قرب الامتلاء" + tag, detail: `حد تيار الشحن ينزل إلى 0 A ثم يعود، حتى ${Math.max(...bad.map((b) => b[1]))} مرة في اليوم عند 95–100%. يدل غالباً على خلية أو بطارية أعلى فولتاً من الباقي (عدم توازن).` },
      en: { title: "BMS repeatedly stops charging near full" + tag, detail: `The charge current limit drops to 0 A and recovers, up to ${Math.max(...bad.map((b) => b[1]))} times per day at 95–100% SOC. Usually a cell or module above the others (imbalance).` },
      ev: bad.slice(0, 7).map(([d, n]) => `${d}: ${n} times`),
      reqEn: ["Please read the BMS alarm/protection log and the max/min cell voltage per module.", "Please confirm the rebalancing procedure and recommended charge voltage."], reqAr: ["قراءة سجل إنذارات الـ BMS وأعلى/أدنى خلية لكل بطارية.", "تأكيد طريقة موازنة البطاريات وفولت الشحن المناسب."] });
  }
  if (k.bV && k.bmsV && k.bI) {
    const idle = F.filter((o) => Math.abs(v(o, k.bI) || 99) < 5 && v(o, k.bV) && v(o, k.bmsV)).map((o) => v(o, k.bV) - v(o, k.bmsV));
    const avg = idle.length ? idle.reduce((a, b) => a + b, 0) / idle.length : 0, mx = idle.length ? Math.max(...idle.map(Math.abs)) : 0;
    if (idle.length > 20 && (Math.abs(avg) > 0.5 || mx > 1.2)) out.push({ code: "BMS_VOLT_MISMATCH", sev: "med", sn,
      ar: { title: "اختلاف بين فولت الانفرتر وفولت الـ BMS" + tag, detail: `بدون تيار تقريباً، الفرق متوسطه ${r2(avg)} V وحتى ${r2(mx)} V. يدل على بطارية لا تُقرأ بشكل صحيح أو عدم توازن أو مشكلة اتصال/وصلات.` },
      en: { title: "Inverter vs BMS battery-voltage mismatch" + tag, detail: `At near-zero current the difference averages ${r2(avg)} V, up to ${r2(mx)} V. Points to a module not read correctly, imbalance, or a communication/connection issue.` }, ev: [] });
  }
  if (k.bT) {
    const t = F.map((o) => v(o, k.bT)).filter((x) => x !== null && x > -20);
    if (t.length && (Math.max(...t) > 45 || Math.min(...t) < 5)) out.push({ code: "BATT_TEMP", sev: "med", sn,
      ar: { title: "حرارة البطارية خارج المجال" + tag, detail: `حرارة الـ BMS ${rng(t)} °C.` }, en: { title: "Battery temperature out of range" + tag, detail: `BMS temperature ${rng(t)} °C.` }, ev: [] });
  }
  if (k.soc) {
    const days = {}; for (const o of F) { const d = localDate(o.t), s = v(o, k.soc); if (s === null) continue; days[d] = Math.min(days[d] ?? 999, s); }
    const low = Object.entries(days).filter(([, s]) => s <= 12);
    if (low.length) out.push({ code: "SOC_LOW", sev: "med", sn,
      ar: { title: "البطارية تصل لنسبة منخفضة جداً" + tag, detail: `${low.length} يوم وصلت البطارية إلى ${Math.min(...low.map((x) => x[1]))}% أو أقل. خطر انقطاع ليلاً؛ راجع تشغيل المولد/الشحن من الدولة والأحمال الليلية.` },
      en: { title: "Battery reaches very low SOC" + tag, detail: `${low.length} day(s) the battery fell to ${Math.min(...low.map((x) => x[1]))}% or lower. Night outage risk; check generator start / grid charging and night loads.` },
      ev: low.slice(0, 7).map(([d, s]) => `${d}: min ${s}%`) });
  }
  // generator runs without charging the battery
  if (k.genP && k.batP) {
    const run = F.filter((o) => (v(o, k.genP) || 0) > 200 && (v(o, k.soc) ?? 100) < 40 && localHour(o.t) < 9);
    const charging = run.filter((o) => (v(o, k.batP) || 0) < -300);
    if (run.length >= 12 && charging.length < run.length * 0.2) out.push({ code: "GEN_NOT_CHARGING", sev: "med", sn,
      ar: { title: "المولد يشتغل ولا يشحن البطارية" + tag, detail: "المولد يغذّي الأحمال فقط والبطارية منخفضة. فعّل شحن البطارية من المولد (Gen charge) بتيار مناسب." },
      en: { title: "Generator runs without charging the battery" + tag, detail: "The generator only carries the load while the battery is low. Enable generator charging (Gen charge) with a suitable current." }, ev: run.slice(0, 3).map((o) => `${localHM(o.t)} GEN ${v(o, k.genP)} W · battery ${v(o, k.batP)} W · SOC ${v(o, k.soc)}%`) });
  }
  return out;
}

export async function findings(id, days = 7) {
  days = Math.min(14, Math.max(2, Number(days) || 7));
  const info = await systemInfo(id);
  const D = lastDays(days);
  const alertsP = alertsOf(id, 30).catch(() => []);
  const packsP = batteryPacks(id).catch(() => []);
  const multi = info.inverters.length > 1;
  const per = await pool(info.inverters, 2, async (inv) => {
    const k = inv.keys;
    const F = await invHistory(inv.sn, D, [k.load, k.grid, k.gen, k.soc, k.genF, k.gridF, k.genP, k.batP, k.bV, k.bmsV, k.bI, k.ccl, k.bT]);
    return { sn: inv.sn, F };
  });
  const list = [];
  info.inverters.forEach((inv, i) => list.push(...analyzeInverter(inv, per[i].F, multi)));
  // parallel SOC imbalance
  if (multi) {
    const a = per[0].F, b = per[1].F, kA = info.inverters[0].keys.soc, kB = info.inverters[1].keys.soc;
    if (kA && kB) {
      const mB = new Map(b.map((o) => [Math.round(o.t / 300), o[kB]])); const d = [];
      for (const o of a) { const s = mB.get(Math.round(o.t / 300)); if (s !== undefined && s !== null && o[kA] !== null) d.push(s - o[kA]); }
      const avg = d.length ? d.reduce((x, y) => x + y, 0) / d.length : 0, mx = d.length ? Math.max(...d.map(Math.abs)) : 0;
      if (d.length > 50 && (Math.abs(avg) > 4 || mx > 15)) list.push({ code: "PARALLEL_SOC_IMBALANCE", sev: "med", sn: null,
        ar: { title: "عدم توازن بين بطاريات الانفرترات المتوازية", detail: `فرق الشحن بين ${info.inverters[0].sn} و ${info.inverters[1].sn} متوسطه ${r1(avg)}% وحتى ${r1(mx)}%. إحدى البطاريات تفرغ قبل الأخرى فيُطلب المولد مبكراً.` },
        en: { title: "SOC imbalance between parallel inverters' batteries", detail: `SOC difference between ${info.inverters[0].sn} and ${info.inverters[1].sn} averages ${r1(avg)}%, up to ${r1(mx)}%. One bank empties first and calls the generator early.` }, ev: [] });
    }
  }
  const packs = await packsP;
  list.push(...packFindings(packs));
  const alerts = await alertsP;
  if (alerts.length) {
    const by = {}; for (const a of alerts) { by[a.name] = by[a.name] || { n: 0, last: 0, sn: a.sn }; by[a.name].n++; by[a.name].last = Math.max(by[a.name].last, a.start || 0); }
    list.unshift({ code: "DEYE_ALARMS", sev: "high", sn: null,
      ar: { title: "إنذارات Deye خلال 30 يوماً", detail: Object.entries(by).map(([n, x]) => `${n} ×${x.n}`).join(" · ") },
      en: { title: "Deye alarms in the last 30 days", detail: Object.entries(by).map(([n, x]) => `${n} ×${x.n}`).join(" · ") },
      ev: Object.entries(by).map(([n, x]) => `${n} · ${x.n} times · last ${x.last ? localHM(x.last) : "—"} · SN ${x.sn || "—"}`) });
  }
  const order = { high: 0, med: 1, low: 2, info: 3 };
  list.sort((a, b) => order[a.sev] - order[b.sev]);
  const { file, ...pub } = info;
  return { packs, info: { ...pub, inverters: info.inverters.map(({ raw, keys, ...x }) => x) }, days, alerts: alerts.slice(-100), findings: list, at: Date.now() };
}
