// Printable bilingual reports (open in a new tab → Print / Save as PDF):
//   type=support  short report to Deye technical support (system + problem)
//   type=service  RMA request to a Deye service centre (unit(s) to repair/replace)
//   type=factory  field observation of abnormal behaviour (one or many systems, ids=a,b,c&code=...)
//   type=study    generator-reduction / upgrade study
// /api/sysreport?type=support&lang=en|ar&id=..&sel=CODE1,CODE2&notes=..&sns=..&done=..&action=..&k=ACCESS
import { guard } from "./deye.js";
import { rpc } from "./db.js";
import { findings } from "./findings.js";
import { upgradeStudy } from "./study.js";
import { pool } from "./devhist.js";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const nf = (v, d = 0) => (v === null || v === undefined || isNaN(v) ? "—" : Number(v).toLocaleString("en-US", { maximumFractionDigits: d }));
const ymd = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : "—");

const T = {
  en: {
    dir: "ltr", support: "Technical Support Request", service: "Service / RMA Request", factory: "Field Observation Report – Abnormal Behaviour", study: "Generator Reduction & System Upgrade Study",
    to: { support: "To: Deye Technical Support", service: "To: Deye Service Center", factory: "To: Deye Factory – Quality / R&D", study: "Prepared for the system owner" },
    sys: "System details", plant: "Plant (Deye Cloud)", sid: "Station ID", loc: "Location", pv: "PV capacity", bat: "Battery capacity", started: "In operation since", inv: "Inverters", sn: "Serial number", rated: "Rated", ph: "Phases", fw: "Firmware (protocol / MAIN / HMI)", bms: "BMS version", batts: "Battery SNs", logger: "Data logger SN",
    problem: "Problem description", find: "Findings from monitoring data", ev: "Evidence", alarms: "Deye alarms (last 30 days)", none: "None", req: "Requests", att: "Attachments", attTxt: "Screenshots / video / logs as available.",
    units: "Unit(s) to send for service", fault: "Fault description", codes: "Fault codes on this unit (30 days)", done: "Troubleshooting already done", action: "Requested action", ship: "Shipping checklist", shipItems: ["Unit in original or equivalent packaging", "Copy of this report inside the box", "Accessories as required by the service center (CTs, Wi-Fi stick, BMS cable)", "Photos of the label and the fault screen"], shipBatt: ["Battery packed as lithium dangerous goods (UN3480, class 9) in original or approved packaging", "Battery breaker OFF, terminals insulated/capped", "Copy of this report inside the box", "Photos of the battery label, BMS LEDs/fault indication and cell readings", "Communication cable and terminal covers if requested"], ret: "Return / contact",
    affected: "Affected units", obs: "Observation", assess: "Our assessment", impact: "Impact", period: "Data period",
    actual: "Current situation (per month)", load: "Consumption", pvp: "PV production", pvpot: "PV potential", gen: "Generator energy", grid: "Grid energy", genh: "Generator hours", starts: "Generator starts", fuel: "Diesel", scen: "Scenarios", s: "Scenario", red: "Reduction", genm: "Backup kWh/month", hrs: "Hours/month", gdays: "Days/month", minsoc: "Avg daily min SOC", saving: "Saving $/month", capex: "Investment $", payback: "Payback (months)", rec: "Recommendation", assume: "Assumptions", perday: "Daily averages",
    contact: "Contact", by: "Eng. Ahmad Mohammad Nasser", date: "Date",
  },
  ar: {
    dir: "rtl", support: "طلب دعم فني", service: "طلب صيانة / إرجاع (RMA)", factory: "تقرير ملاحظة ميدانية – سلوك غير طبيعي", study: "دراسة تقليل المولد وتطوير النظام",
    to: { support: "إلى: الدعم الفني لشركة Deye", service: "إلى: مركز صيانة Deye", factory: "إلى: مصنع Deye – الجودة / البحث والتطوير", study: "مُعدّة لصاحب النظام" },
    sys: "تفاصيل النظام", plant: "اسم النظام (Deye Cloud)", sid: "رقم المحطة", loc: "الموقع", pv: "قدرة الألواح", bat: "سعة البطاريات", started: "بدأ العمل", inv: "الانفرترات", sn: "الرقم التسلسلي", rated: "القدرة", ph: "الفاز", fw: "البرنامج (protocol / MAIN / HMI)", bms: "إصدار BMS", batts: "أرقام البطاريات", logger: "رقم الداتالوجر",
    problem: "وصف المشكلة", find: "ما تُظهره بيانات المراقبة", ev: "الدليل", alarms: "إنذارات Deye (آخر 30 يوماً)", none: "لا يوجد", req: "المطلوب", att: "المرفقات", attTxt: "صور / فيديو / سجلات حسب المتوفر.",
    units: "الأجهزة المرسلة للصيانة", fault: "وصف العطل", codes: "رموز الأعطال على هذا الجهاز (30 يوماً)", done: "الفحوصات التي أُجريت", action: "الإجراء المطلوب", ship: "قائمة الشحن", shipItems: ["الجهاز بتغليفه الأصلي أو ما يعادله", "نسخة من هذا التقرير داخل الصندوق", "الملحقات المطلوبة (CT، Wi-Fi stick، كابل BMS)", "صور الملصق وشاشة العطل"], shipBatt: ["البطارية مغلّفة كبضاعة ليثيوم خطرة (UN3480، الفئة 9) بتغليفها الأصلي أو المعتمد", "قاطع البطارية OFF وأطرافها معزولة/مغطاة", "نسخة من هذا التقرير داخل الصندوق", "صور ملصق البطارية وأضواء الـ BMS/الإنذار وقراءات الخلايا", "كابل الاتصال وأغطية الأطراف إذا طُلبت"], ret: "الإرجاع / التواصل",
    affected: "الأجهزة المعنية", obs: "الملاحظة", assess: "تقييمنا", impact: "التأثير", period: "فترة البيانات",
    actual: "الوضع الحالي (شهرياً)", load: "الاستهلاك", pvp: "إنتاج الألواح", pvpot: "الإنتاج الممكن للألواح", gen: "طاقة المولد", grid: "طاقة الدولة", genh: "ساعات المولد", starts: "مرات تشغيل المولد", fuel: "المازوت", scen: "السيناريوهات", s: "السيناريو", red: "التخفيض", genm: "kWh احتياطي/شهر", hrs: "ساعات/شهر", gdays: "أيام/شهر", minsoc: "معدل أدنى شحن يومي", saving: "التوفير $/شهر", capex: "الكلفة $", payback: "الاسترداد (شهر)", rec: "التوصية", assume: "الافتراضات", perday: "المعدلات اليومية",
    contact: "للتواصل", by: "المهندس أحمد محمد ناصر", date: "التاريخ",
  },
};

async function getFindings(id) {
  const c = await rpc("get_setting", { k: `findings3:${id}` }).catch(() => null);
  if (c && Date.now() - (c.at || 0) < 12 * 3600e3) return c;
  const r = await findings(id, 7); await rpc("set_setting", { k: `findings3:${id}`, v: r }).catch(() => {}); return r;
}
async function getStudy(id, q) {
  const c = await rpc("get_setting", { k: `study:${id}` }).catch(() => null);
  if (c && Date.now() - (c.at || 0) < 24 * 3600e3 && !q.fresh) return c;
  const r = await upgradeStudy(id, q); await rpc("set_setting", { k: `study:${id}`, v: r }).catch(() => {}); return r;
}

function page(L, title, sub, body) {
  const rtl = L.dir === "rtl";
  return `<!DOCTYPE html><html lang="${rtl ? "ar" : "en"}" dir="${L.dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;700&display=swap" rel="stylesheet">
<style>@page{size:A4;margin:12mm 13mm 14mm}body{font-family:Cairo,sans-serif;color:#14222f;font-size:10.3pt;line-height:1.45;margin:0 auto;max-width:900px;padding:10px}
img.wm{position:fixed;top:36%;left:22%;width:55%;opacity:.08;transform:rotate(22deg);z-index:-1}
.hd{display:flex;align-items:center;justify-content:space-between;border-bottom:3px solid #0066A7;padding-bottom:6px}.hd img{height:58px}.co{font-size:9pt;line-height:1.35;text-align:${rtl ? "left" : "right"};direction:ltr}.co b{font-size:11pt;color:#0066A7}.tg{color:#F1471E;font-weight:700;letter-spacing:2px}
h1{color:#0066A7;font-size:16pt;margin:12px 0 2px}.meta{color:#5b6977;font-size:9.5pt;margin-bottom:6px}h2{color:#0066A7;font-size:12pt;margin:12px 0 4px;border-bottom:1px solid #d6dee7;padding-bottom:2px;break-after:avoid}
h3{font-size:10.5pt;margin:8px 0 2px}table{width:100%;border-collapse:collapse;margin:4px 0}td,th{border-bottom:1px solid #d6dee7;padding:3px 5px;vertical-align:top;font-size:9.3pt;text-align:${rtl ? "right" : "left"}}th{background:#0066A7;color:#fff}td.k{width:32%;font-weight:700;color:#0066A7}
.ltr{direction:ltr;unicode-bidi:embed}.sev{display:inline-block;border-radius:4px;padding:0 6px;font-size:8.5pt;color:#fff;margin-${rtl ? "left" : "right"}:6px}.high{background:#d23a2a}.med{background:#F1471E}.low{background:#6b7c8c}.info{background:#0066A7}
.box{background:#f6f9fc;border:1px solid #d6dee7;border-radius:6px;padding:6px 10px;white-space:pre-wrap}ul,ol{margin:2px 0;padding-${rtl ? "right" : "left"}:20px}li{margin:2px 0}.ev{color:#5b6977;font-size:8.8pt}
.ft{margin-top:14px;border-top:1px solid #d6dee7;padding-top:4px;font-size:8.5pt;color:#5b6977;display:flex;justify-content:space-between;direction:ltr}.pb{position:fixed;top:8px;${rtl ? "left" : "right"}:8px}@media print{.pb{display:none}}
.chk li{list-style:none}.chk li:before{content:"☐ ";}</style></head><body>
<button class="pb" onclick="print()" style="background:#0066A7;color:#fff;border:0;border-radius:6px;padding:8px 14px;font-family:Cairo">PDF / Print</button>
<img class="wm" src="/icool-logo.png"><div class="hd"><img src="/icool-logo.png"><div class="co"><b>iCOOL Trading &amp; Contracting</b><br><span class="tg">HVAC • SOLAR • MEP</span><br>ELECTROMECHANICAL SERVICES<br>Tel/WhatsApp: +961 3 715 512 · info.icool.lb@gmail.com</div></div>
<h1>${esc(title)}</h1><div class="meta">${sub}</div>${body}
<h2>${L.contact}</h2><div>${L.by} · iCOOL Trading &amp; Contracting · <span class="ltr">+961 3 715 512</span> · info.icool.lb@gmail.com</div>
<div class="ft"><span>iCOOL Trading &amp; Contracting — COOL YOUR LIFE</span><span>Eng. Ahmad Mohammad Nasser · OEA 36359</span></div></body></html>`;
}

function sysTable(L, info) {
  const inv = info.inverters.map((v) => `<tr><td class="ltr"><b>${esc(v.sn)}</b></td><td>${v.ratedW ? nf(v.ratedW / 1000, 1) + " kW" : "—"}${v.hv ? " HV" : " LV"}</td><td>${v.phases === 3 ? "3" : "1"}</td><td class="ltr">${esc([v.protocol, v.main, v.hmi].filter(Boolean).join(" / ") || "—")}</td><td class="ltr">${esc(v.bmsVer || "—")}</td></tr>`).join("");
  return `<table><tr><td class="k">${L.plant}</td><td>${esc(info.name)}</td></tr><tr><td class="k">${L.sid}</td><td class="ltr">${esc(info.id)}</td></tr>${info.address ? `<tr><td class="k">${L.loc}</td><td>${esc(info.address)}</td></tr>` : ""}
<tr><td class="k">${L.pv}</td><td class="ltr">${nf(info.kwp, 2)} kWp</td></tr><tr><td class="k">${L.bat}</td><td class="ltr">${info.batteryKwh ? "≈ " + nf(info.batteryKwh, 1) + " kWh" : "—"}</td></tr>
${info.started ? `<tr><td class="k">${L.started}</td><td class="ltr">${ymd(info.started * 1000)}</td></tr>` : ""}
<tr><td class="k">${L.batts}</td><td class="ltr">${esc(info.batteries.map((b) => b.sn).join(", ") || "—")}</td></tr><tr><td class="k">${L.logger}</td><td class="ltr">${esc(info.loggers.map((b) => b.sn).join(", ") || "—")}</td></tr></table>
<h3>${L.inv}</h3><table><tr><th>${L.sn}</th><th>${L.rated}</th><th>${L.ph}</th><th>${L.fw}</th><th>${L.bms}</th></tr>${inv}</table>`;
}
const MAXF = 6, MAXEV = 3; // keep every report to 1–2 A4 pages
const findHtml = (L, lang, list) => { if (!list.length) return `<div>${L.none}</div>`; const more = list.length - MAXF;
  return list.slice(0, MAXF).map((x) => `<div style="margin:5px 0;break-inside:avoid"><b><span class="sev ${x.sev}">${x.sev.toUpperCase()}</span>${esc(x[lang].title)}</b><div>${esc(x[lang].detail)}</div>${x.ev?.length ? `<ul class="ev ltr">${x.ev.slice(0, MAXEV).map((e) => `<li>${esc(e)}</li>`).join("")}${x.ev.length > MAXEV ? `<li>… +${x.ev.length - MAXEV}</li>` : ""}</ul>` : ""}</div>`).join("") + (more > 0 ? `<div class="ev">${lang === "ar" ? `+${more} ملاحظات أقل أهمية (في منصة التشخيص)` : `+${more} lower-priority findings (see the monitoring platform)`}</div>` : ""); };
const alarmsHtml = (L, alerts, sns) => { const a = sns ? alerts.filter((x) => sns.includes(String(x.sn))) : alerts; if (!a.length) return `<div>${L.none}</div>`; const by = {}; for (const x of a) { const k = x.name + "|" + x.sn; by[k] = by[k] || { ...x, n: 0, last: 0 }; by[k].n++; by[k].last = Math.max(by[k].last, x.start || 0); } return `<table class="ltr"><tr><th>Alarm</th><th>SN</th><th>×</th><th>Last</th></tr>${Object.values(by).sort((a, b) => b.last - a.last).slice(0, 8).map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.sn)}</td><td>${x.n}</td><td>${x.last ? new Date(x.last * 1000).toISOString().slice(0, 16).replace("T", " ") : "—"}</td></tr>`).join("")}</table>`; };
const packsHtml = (lang, P) => !P || !P.length ? "" : `<h2>${lang === "ar" ? "البطاريات — قراءة مباشرة لكل بطارية" : "Battery packs — live reading per pack"}</h2><table><tr><th>SN</th><th>V</th><th>A</th><th>SOC</th><th>SOH</th><th>${lang === "ar" ? "الخلايا V" : "Cells V"}</th><th>Δ mV</th><th>°C</th><th>${lang === "ar" ? "الحالة" : "Status"}</th></tr>${P.map((c) => `<tr${c.out ? ' style="background:#fde8e6"' : ""}><td class="ltr"><b>${esc(c.sn)}</b></td><td class="ltr">${c.voltage ?? "—"}</td><td class="ltr">${c.current ?? "—"}</td><td class="ltr">${c.soc ?? "—"}%</td><td class="ltr">${c.soh ?? "—"}%</td><td class="ltr">${c.minCell?.v ?? "—"} – ${c.maxCell?.v ?? "—"}</td><td class="ltr">${c.delta ?? "—"}</td><td class="ltr">${c.tempMin?.c ?? "—"}–${c.tempMax?.c ?? "—"}</td><td>${c.out ? (lang === "ar" ? "⚠️ خارج المنظومة" : "⚠️ OUT") : esc(c.status || "—")}</td></tr>`).join("")}</table>`;
const markOut = (R) => { const out = new Set(R.findings.filter((x) => x.code === "BATT_PACK_OUT").map((x) => x.sn)); return (R.packs || []).map((c) => ({ ...c, out: out.has(c.sn) })); };
const reqs = (lang, list, extra) => { const r = []; for (const x of list) for (const t of (lang === "ar" ? x.reqAr : x.reqEn) || []) if (!r.includes(t)) r.push(t); if (extra) r.push(...extra.split("\n").map((s) => s.trim()).filter(Boolean)); return r; };

export default async function handler(req, res) {
  const q = req.query || {};
  if (q.k) req.headers["x-access-code"] = q.k;
  if (!guard(req, res)) return;
  try {
    const lang = q.lang === "ar" ? "ar" : "en", L = T[lang], type = ["support", "service", "factory", "study"].includes(q.type) ? q.type : "support";
    const ids = String(q.ids || q.id || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!ids.length) throw new Error("id required");
    const today = new Date().toISOString().slice(0, 10);
    const sub = `${L.to[type]} · ${L.date} <span class="ltr">${today}</span>`;
    let body = "", title = L[type];
    if (type === "study") {
      const S = await getStudy(ids[0], q);
      const a = S.actualMonth, isGen = S.backup === "gen";
      title += " – " + S.info.name;
      const rows = S.scenarios.map((s, i) => `<tr${i === 0 ? ' style="background:#f6f9fc"' : ""}><td>${esc(lang === "ar" ? s.nameAr : s.name)}</td><td class="ltr">${nf(s.genKwhMonth)}</td><td class="ltr">${i ? "−" + nf(s.reductionPct) + "%" : "—"}</td><td class="ltr">${nf(s.genHoursMonth, 1)}</td><td class="ltr">${nf(s.genDaysMonth)}</td><td class="ltr">${s.avgMinSoc ?? "—"}%</td><td class="ltr">${i ? nf(s.saveUsdMonth) : "—"}</td><td class="ltr">${s.capexUsd ? nf(s.capexUsd) : "0"}</td><td class="ltr">${s.paybackMonths ?? (s.capexUsd ? "—" : (i ? "0" : "—"))}</td></tr>`).join("");
      const rec = [];
      if (S.recommend.free) rec.push(lang === "ar" ? `بدون كلفة: «${S.recommend.free.nameAr}» يخفّض ${isGen ? "المولد" : "الاحتياط"} حوالي ${S.recommend.free.reductionPct}% (حوالي ${nf(S.recommend.free.saveUsdMonth)}$ شهرياً).` : `No cost: "${S.recommend.free.name}" cuts ${isGen ? "generator" : "backup"} energy by about ${S.recommend.free.reductionPct}% (≈ $${nf(S.recommend.free.saveUsdMonth)}/month).`);
      if (S.recommend.best) rec.push(lang === "ar" ? `أفضل استثمار: «${S.recommend.best.nameAr}» — تخفيض ${S.recommend.best.reductionPct}%، كلفة حوالي ${nf(S.recommend.best.capexUsd)}$، استرداد حوالي ${S.recommend.best.paybackMonths} شهر (حسب أشهر مماثلة لفترة الدراسة).` : `Best investment: "${S.recommend.best.name}" — ${S.recommend.best.reductionPct}% reduction, ≈ $${nf(S.recommend.best.capexUsd)}, payback ≈ ${S.recommend.best.paybackMonths} months (for months similar to the study period).`);
      if (S.perDay.kwpForBalance) rec.push(lang === "ar" ? `لتعادل الإنتاج مع الاستهلاك كمعدّل يلزم حوالي ${S.perDay.kwpForBalance} kWp (الحالي ${nf(S.info.kwp, 1)} kWp).` : `To balance PV with consumption on average ≈ ${S.perDay.kwpForBalance} kWp is needed (now ${nf(S.info.kwp, 1)} kWp).`);
      body = `<h2>${L.actual}</h2><table><tr><td class="k">${L.load}</td><td class="ltr">${nf(a.loadKwh)} kWh</td></tr><tr><td class="k">${L.pvp}</td><td class="ltr">${nf(a.pvKwh)} kWh (${L.pvpot}: ${nf(a.pvPotentialKwh)} kWh)</td></tr><tr><td class="k">${L.gen}</td><td class="ltr">${nf(a.genKwh)} kWh · ${nf(a.genHours, 1)} h · ${nf(a.starts)} ×</td></tr><tr><td class="k">${L.grid}</td><td class="ltr">${nf(a.gridKwh)} kWh</td></tr><tr><td class="k">${L.fuel}</td><td class="ltr">≈ ${nf(a.fuelL)} L · $${nf(a.fuelUsd)}</td></tr></table>
<h2>${L.perday}</h2><table><tr><td class="k">${L.load}</td><td class="ltr">${S.perDay.load} kWh/day (night ${S.perDay.night} kWh)</td></tr><tr><td class="k">${L.pvpot}</td><td class="ltr">${S.perDay.pvPotential} kWh/day · ${S.perDay.kwhPerKwp ?? "—"} kWh/kWp</td></tr></table>
<h2>${L.scen}</h2><table><tr><th>${L.s}</th><th>${L.genm}</th><th>${L.red}</th><th>${L.hrs}</th><th>${L.gdays}</th><th>${L.minsoc}</th><th>${L.saving}</th><th>${L.capex}</th><th>${L.payback}</th></tr>${rows}</table>
<h2>${L.rec}</h2><ul>${rec.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>${q.notes ? `<div class="box">${esc(q.notes)}</div>` : ""}
<h2>${L.assume}</h2><ul class="ev"><li>${lang === "ar" ? `الدراسة على ${S.days} يوماً من بيانات الانفرتر كل 5 دقائق وإشعاع شمسي ساعي، ونموذج معايَر ليعيد استهلاك المولد الفعلي.` : `Based on ${S.days} days of 5-minute inverter data and hourly irradiance, with a model calibrated to reproduce the real backup energy.`}</li><li class="ltr">Diesel $${S.price.diesel}/L · ${S.price.lpk} L/kWh · Battery $${S.price.bat}/kWh · PV $${S.price.pv}/kWp · battery ≈ ${nf(S.info.batteryKwh, 1)} kWh (usable ${Math.round(S.model.usableCapacity * 100)}%) · generator start ≈ ${S.model.startSoc}% SOC</li><li>${lang === "ar" ? "النتائج تخص أشهراً مشابهة للفترة المدروسة؛ في الصيف يكون الفائض أكبر والمولد أقل." : "Results apply to months similar to the study period; in summer surplus is higher and generator use lower."}</li></ul>`;
    } else {
      const all = (await pool(ids, 2, (id) => getFindings(id))).filter(Boolean);
      const sel = String(q.sel || "").split(",").filter(Boolean), code = q.code || null, sns = String(q.sns || "").split(",").filter(Boolean);
      const pick = (R) => R.findings.filter((x) => (!sel.length || sel.includes(x.code)) && (!code || x.code === code) && (!sns.length || !x.sn || sns.includes(String(x.sn))));
      if (type === "support") {
        const R = all[0], list = pick(R);
        title += ` – ${R.info.name}`;
        body = `<h2>${L.sys}</h2>${sysTable(L, R.info)}<h2>${L.problem}</h2><div class="box">${esc(q.notes || (list[0] ? list[0][lang].title : ""))}</div><h2>${L.find} <span class="ev">(${L.period}: ${R.days} d)</span></h2>${findHtml(L, lang, list)}${packsHtml(lang, markOut(R))}<h2>${L.alarms}</h2>${alarmsHtml(L, R.alerts || [])}<h2>${L.req}</h2><ol>${reqs(lang, list, q.req).slice(0, 6).map((r) => `<li>${esc(r)}</li>`).join("") || `<li>${lang === "ar" ? "يرجى المساعدة في تشخيص المشكلة أعلاه." : "Please help diagnose the issue above."}</li>`}</ol><h2>${L.att}</h2><div>${esc(q.att || L.attTxt)}</div>`;
      } else if (type === "service") {
        const R = all[0];
        // default unit to send: the faulty battery pack(s) when a pack fault was found, otherwise the inverters
        const badB = [...new Set(R.findings.filter((x) => /^BATT_(PACK_OUT|CELL_LOW|CELL_DELTA)$/.test(x.code)).map((x) => String(x.sn)))];
        const bUnit = (sn) => { const p = (R.packs || []).find((c) => c.sn === sn); return { sn, battery: true, soh: p?.soh, inv: p?.inverter }; };
        const units = sns.length ? R.info.inverters.filter((v) => sns.includes(v.sn)).concat([...new Set([...(R.info.batteries || []).map((b) => b.sn), ...(R.packs || []).map((c) => c.sn)])].filter((b) => sns.includes(b)).map(bUnit))
          : badB.length ? badB.map(bUnit) : R.info.inverters;
        const list = pick(R);
        title += ` – ${R.info.name}`;
        body = `<h2>${L.sys}</h2>${sysTable(L, R.info)}<h2>${L.units}</h2><table><tr><th>${L.sn}</th><th>${L.rated}</th><th>${L.fw}</th><th>${L.started}</th></tr>${units.map((u) => u.battery ? `<tr><td class="ltr"><b>${esc(u.sn)}</b> ${lang === "ar" ? "(بطارية)" : "(battery pack)"}</td><td>${lang === "ar" ? "بطارية Deye LV" : "Deye LV battery"}${u.soh != null ? ` · SOH <span class="ltr">${u.soh}%</span>` : ""}</td><td class="ltr">${esc(u.inv ? "on inverter " + u.inv + " · BMS " + ((R.info.inverters.find((v) => v.sn === u.inv) || R.info.inverters[0] || {}).bmsVer || "—") : "—")}</td>` : `<tr><td class="ltr"><b>${esc(u.sn)}</b></td><td>${u.ratedW ? nf(u.ratedW / 1000, 1) + " kW" : "—"}</td><td class="ltr">${esc([u.protocol, u.main, u.hmi].filter(Boolean).join(" / ") || "—")}</td><td class="ltr">${R.info.started ? ymd(R.info.started * 1000) : "—"}</td></tr>`).join("")}</table>
<h2>${L.fault}</h2><div class="box">${esc(q.notes || (list[0] ? list[0][lang].title : ""))}</div><h2>${L.codes}</h2>${alarmsHtml(L, R.alerts || [], units.some((u) => u.battery) ? R.info.inverters.map((v) => v.sn) : units.map((u) => u.sn))}<h2>${L.find}</h2>${findHtml(L, lang, list)}${packsHtml(lang, markOut(R))}<h2>${L.done}</h2><div class="box">${esc(q.done || "")}</div><h2>${L.action}</h2><div class="box">${esc(q.action || (lang === "ar" ? "فحص وإصلاح، أو استبدال ضمن الكفالة." : "Inspection and repair, or replacement under warranty."))}</div><h2>${L.ship}</h2><ul class="chk">${(units.some((u) => u.battery) ? L.shipBatt : L.shipItems).map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`;
      } else {
        const rows = [], obs = [];
        for (const R of all) for (const x of pick(R)) { const inv = R.info.inverters.find((v) => v.sn === x.sn) || R.info.inverters[0] || {}; rows.push(`<tr><td class="ltr"><b>${esc(x.sn || inv.sn || "—")}</b></td><td>${esc(R.info.name)}</td><td>${inv.ratedW ? nf(inv.ratedW / 1000, 1) + " kW" : "—"}</td><td class="ltr">${esc([inv.protocol, inv.main, inv.hmi].filter(Boolean).join(" / ") || "—")}</td><td class="ltr">${esc(inv.bmsVer || "—")}</td></tr>`); obs.push({ R, x }); }
        const first = obs[0]?.x;
        title += first ? ` – ${first[lang].title.replace(/ \(SN.*\)$/, "")}` : "";
        body = `<div class="meta">${L.period}: ${all[0]?.days || 7} d · ${obs.length} ${lang === "ar" ? "حالة" : "case(s)"}</div><h2>${L.affected}</h2><table><tr><th>${L.sn}</th><th>${L.plant}</th><th>${L.rated}</th><th>${L.fw}</th><th>${L.bms}</th></tr>${rows.join("")}</table>
<h2>${L.obs}</h2>${obs.map(({ R, x }) => `<div style="margin:6px 0;break-inside:avoid"><b class="ltr">${esc(x.sn || R.info.name)}</b> — ${esc(x[lang].detail)}${x.ev?.length ? `<ul class="ev ltr">${x.ev.slice(0, MAXEV).map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}</div>`).slice(0, 12).join("") || L.none}
<h2>${L.assess}</h2><div class="box">${esc(q.notes || (lang === "ar" ? "نفس السلوك يتكرر على أكثر من جهاز بنفس البرنامج، ونرجّح خللاً في البرنامج أو القياس. نرجو تحليل السبب الجذري." : "The same behaviour repeats on more than one unit with the same firmware. We suspect a firmware or metering issue and request a root-cause analysis."))}</div>
<h2>${L.req}</h2><ol>${reqs(lang, obs.map((o) => o.x), q.req).slice(0, 6).map((r) => `<li>${esc(r)}</li>`).join("") || `<li>${lang === "ar" ? "تحليل السبب الجذري واقتراح الحل." : "Root-cause analysis and corrective action."}</li>`}</ol>`;
      }
    }
    res.setHeader("content-type", "text/html; charset=utf-8"); res.setHeader("cache-control", "no-store");
    res.status(200).send(page(L, title, sub, body));
  } catch (e) {
    res.status(502).send(`<pre style="font-family:sans-serif">Report error: ${esc(e.message)}</pre>`);
  }
}
