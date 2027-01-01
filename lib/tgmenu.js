// Customer Telegram menu: one message that is edited in place by inline buttons (callback data m:<station>:<view>[:arg]),
// a persistent reply keyboard, maintenance requests with text/photo, alert preferences, weather, safety.
import { rpc } from "./db.js";
import { tgApi, esc } from "./tg.js";
import { stationList, today, addDays } from "./deye.js";
import { stationLive } from "./live.js";
import { statusText, runtimeLine, DEFAULT_PREFS } from "./custalerts.js";
import { createRequest, KINDS, STATUS, portalPath, OWNER_WA } from "./custreq.js";
import { customerWx, saveCustomerLoc } from "./custshared.js";
import { customerLinks } from "./h-cron-monthly.js";
import { groupOfStations } from "./group.js";
const inGroup = async (sid) => !!(await groupOfStations().catch(() => ({})))[String(sid)];
import { stationLL } from "./weather.js";

export const REPLY_KB = { keyboard: [[{ text: "📋 القائمة" }, { text: "⚡ الحالة" }, { text: "🛠️ صيانة" }]], resize_keyboard: true, is_persistent: true };
const KICON = { outage: "⚫", battery: "🔋", gen: "🛠️", alarm: "🚨", smell: "🔥", panels: "☀️", low: "📉", other: "💬" };
const KSHORT = { outage: "النظام لا يعمل", battery: "البطارية", gen: "المولد / التحويل", alarm: "رسالة خطأ / إنذار", smell: "رائحة / دخان / حرارة", panels: "الألواح", low: "الإنتاج ضعيف", other: "طلب آخر" };
const WD = ["الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const wIcon = (c) => (c >= 95 ? "⛈️" : c >= 85 ? "🌨️" : c >= 80 ? "🌦️" : c >= 71 ? "❄️" : c >= 51 ? "🌧️" : c >= 45 ? "🌫️" : c === 3 ? "☁️" : c >= 1 ? "🌤️" : "☀️");
const f0 = (v) => (v === null || v === undefined || isNaN(v) ? "—" : Math.round(Number(v)).toLocaleString("en-US"));
const f1 = (v) => (v === null || v === undefined || isNaN(v) ? "—" : Number(v).toLocaleString("en-US", { maximumFractionDigits: 1 }));
const B = (text, sid, view) => ({ text, callback_data: `m:${sid}:${view}`.slice(0, 64) });
const U = (text, url) => ({ text, url });
const back = (sid, to = "menu", label = "⬅️ القائمة") => [B(label, sid, to)];
const hm = () => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Beirut", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());

async function ctx(sid) {
  const [sts, sf] = await Promise.all([stationList(), rpc("sfile_get", { station_id: Number(sid) }).catch(() => null)]);
  const st = sts.find((s) => String(s.id) === String(sid)) || { id: sid, name: `#${sid}` };
  const file = sf?.data || {};
  return { st, file, name: file.customerName || st.name };
}
const liveSafe = (sid) => Promise.race([stationLive(sid), new Promise((r) => setTimeout(() => r(null), 9000))]).catch(() => null);
const prefsOf = (file) => ({ ...DEFAULT_PREFS, ...(file.alerts || {}) });

async function draftGet(chat) { const d = await rpc("get_setting", { k: `tgd:${chat}` }).catch(() => null); return d && Date.now() - Date.parse(d.at) < 3600e3 ? d : null; }
const draftSet = (chat, v) => rpc("set_setting", { k: `tgd:${chat}`, v: v ? { ...v, at: new Date().toISOString() } : { at: "1970-01-01T00:00:00Z" } }).catch(() => {});

// ---------- views ----------
const V = {};
V.pick = async (sid, a, c) => ({ t: "اختر النظام:", k: c.subs.map((s) => [B(`🏠 ${s.name}`, s.station_id, "menu")]) });
V.menu = async (sid, a, c) => {
  const { name, st, file } = await ctx(sid), live = await liveSafe(sid), f = live?.flow;
  const ext = f?.ok ? (f.gridIsGen ? `🛠️ المولد ${f.gridOn ? "يعمل ✅" : "متوقف"}` : `⚡ الدولة ${f.gridOn ? "موجودة ✅" : "مقطوعة ❌"}${f.genOn ? " · 🛠️ المولد يعمل" : ""}`) : "";
  const now = f?.ok ? `\n\n☀️ الألواح ${f1(f.pv)} kW\n🔋 البطارية ${f.soc ?? "—"}%\n${ext}` : "\n\n📡 تعذرت قراءة النظام الآن.";
  const k = [
    [B("⚡ حالة النظام", sid, "status"), B("🔋 هل تكفي البطارية؟", sid, "batt")],
    [B("⛈️ الطقس والعواصف", sid, "wx"), B("📊 الإنتاج والتوفير", sid, "prod")],
    [B("🛠️ طلب صيانة", sid, "mnt"), B("📋 طلباتي", sid, "reqs")],
    [B("🔔 إعدادات التنبيهات", sid, "alerts"), B("⚠️ السلامة", sid, "safe")],
    (await inGroup(sid)) ? [U("💬 واتساب iCOOL", `https://wa.me/${OWNER_WA}`)] : [U("📱 صفحة نظامي", portalPath(sid)), U("💬 واتساب iCOOL", `https://wa.me/${OWNER_WA}`)],
  ];
  if ((c.subs || []).length > 1) k.push([B("🔁 نظام آخر", sid, "pick")]);
  return { t: `أهلاً ${esc(c.who || "")} 👋\n🏠 <b>${esc(name)}</b> · ${f1(st.installedCapacity)} kWp${now}\n\nاختر من القائمة:`, k };
};
V.status = async (sid) => {
  const { name } = await ctx(sid), live = await liveSafe(sid);
  const body = live?.flow?.ok ? statusText(name, live) : "📡 تعذرت قراءة النظام الآن، حاول بعد قليل.";
  return { t: `⚡ <b>حالة النظام الآن</b>\n\n${body}\n\n🕐 ${hm()}`, k: [[B("🔄 تحديث", sid, "status"), B("🔋 البطارية", sid, "batt")], back(sid)] };
};
V.batt = async (sid) => {
  const live = await liveSafe(sid), r = live?.runtime;
  let t = "🔋 <b>هل تكفي البطارية حتى الصباح؟</b>\n\n";
  if (!r) t += "📡 تعذرت قراءة النظام الآن.";
  else if (!r.ok) t += esc(r.reason || "");
  else t += `${runtimeLine(r)}\n\n🔋 البطارية ${r.soc}% · الفصل ${r.cutoff}%${r.genStart ? ` · المولد يشتغل عند ${r.genStart}%` : ""}\n💡 الأحمال الكبيرة (سخان، مكيفات، فرن، مضخات) شغّلها وقت الشمس.`;
  return { t, k: [[B("⚡ الحالة", sid, "status"), B("⛈️ الطقس", sid, "wx")], back(sid)] };
};
async function wxView(sid, n) {
  const w = await customerWx(sid).catch(() => null);
  if (!w) return { t: "⛈️ تعذر تحميل الطقس الآن.", k: [back(sid)] };
  const s = w.storm;
  let head = "";
  if (s && (s.level || s.wind)) head = `${s.level === "possible" ? "🌩️ <b>أجواء غير مستقرة واحتمال عواصف رعدية</b>" : s.level ? "⛈️ <b>عاصفة رعدية متوقعة قرب نظامك</b>" : "💨 <b>رياح قوية متوقعة</b>"}${s.level ? (s.startsIn === 0 ? " الآن أو خلال ساعة" : ` خلال حوالي ${s.startsIn} ساعة (${s.startsAt})`) : ""}${s.hail ? " مع احتمال بَرَد" : ""}${s.wind ? ` · رياح حتى ${s.gustMax} كم/س` : ""}\n• لا تصعد إلى السطح ولا تلمس الألواح\n• افصل الأجهزة الحساسة\n• خفّف الاستهلاك ليبقى احتياط بالبطارية\n\n`;
  else head = "✅ لا عواصف رعدية متوقعة قرب نظامك في الساعات القادمة.\n\n";
  const al = (w.alerts || []).slice(0, 3).map((a) => esc(a.text)).join("\n");
  const days = w.days.slice(0, n).map((d, i) => { const dn = i === 0 ? "اليوم" : i === 1 ? "غداً" : WD[new Date(d.date + "T12:00:00Z").getUTCDay()]; return `${dn} ${d.thunderH > 0 ? "⛈️" : wIcon(d.code)} ${f0(d.tmax)}°/${f0(d.tmin)}°${d.rain >= 1 ? ` · 🌧️ ${f0(d.rain)} مم` : ""}${d.gust >= 50 ? ` · 💨 ${d.gust}` : ""}${d.pv !== null ? ` · ☀️ ${f0(d.pv)} kWh` : ""}`; }).join("\n");
  const loc = w.approx ? "\n\n📍 موقع نظامك غير مؤكَّد، فالطقس تقريبي. اضغط «تحديث موقع النظام»." : "\n\n📍 محسوب على موقع نظامك المؤكَّد.";
  return { t: `⛈️ <b>الطقس والعواصف</b>\n\n${head}${al ? al + "\n\n" : ""}${days}\n☀️ = الإنتاج المتوقع لنظامك${loc}`,
    k: [[n > 3 ? B("⛈️ 3 أيام", sid, "wx") : B("📅 7 أيام", sid, "wx7"), U("⚡ خريطة البرق", `https://map.blitzortung.org/#10/${w.lat.toFixed(4)}/${w.lng.toFixed(4)}`)], [B("📍 تحديث موقع النظام", sid, "loc")], back(sid)] };
}
V.wx = (sid) => wxView(sid, 3);
V.wx7 = (sid) => wxView(sid, 7);
V.loc = async (sid, a, c) => {
  await draftSet(c.chat, { sid, loc: true });
  await tgApi("sendMessage", { chat_id: c.chat, text: "📍 اضغط الزر بالأسفل وأنت بجانب الألواح أو الانفرتر لإرسال موقعك.", reply_markup: { keyboard: [[{ text: "📍 أرسل موقعي الآن", request_location: true }], [{ text: "📋 القائمة" }]], resize_keyboard: true, one_time_keyboard: true } });
  return { t: "📍 <b>موقع النظام</b>\n\nلتصلك إنذارات العواصف لموقعك بالضبط، اضغط «📍 أرسل موقعي الآن» في أسفل الشاشة وأنت بجانب النظام.", k: [back(sid)] };
};
V.prod = async (sid) => {
  const { st, file } = await ctx(sid), live = await liveSafe(sid);
  const devs = live?.flow?.devices || [];
  const pvT = devs.reduce((s, d) => s + (Number(d.pvToday) || 0), 0), ldT = devs.reduce((s, d) => s + (Number(d.loadToday) || 0), 0);
  const T = today(), m0 = T.slice(0, 8) + "01";
  const rows = (await rpc("daily", { station_id: Number(sid), from: addDays(T, -365), to: addDays(T, -1) }).catch(() => [])) || [];
  const sum = (a) => a.reduce((s, r) => s + (Number(r.pv_kwh) || 0), 0);
  const month = sum(rows.filter((r) => r.date >= m0)) + pvT, year = sum(rows) + pvT, price = Number(file.price) || 0.3;
  const lm = addDays(m0, -1).slice(0, 7);
  return { t: `📊 <b>الإنتاج والتوفير</b>\n\n☀️ اليوم: ${f0(pvT)} kWh${ldT ? ` · 🏠 استهلاك ${f0(ldT)} kWh` : ""}\n📅 هذا الشهر: ${f0(month)} kWh\n🗓️ آخر 12 شهر: ${f0(year)} kWh\n💵 التوفير التقريبي: $${f0(year * price)}`,
    k: (await inGroup(sid)) ? [back(sid)] : [[U("📄 تقرير الشهر الماضي", customerLinks(st, file, lm).report)], back(sid)] };
};
V.mnt = async (sid, a, c) => {
  await draftSet(c.chat, null);
  const ks = Object.keys(KINDS), rows = [];
  for (let i = 0; i < ks.length; i += 2) rows.push(ks.slice(i, i + 2).map((k) => B(`${KICON[k]} ${KSHORT[k]}`, sid, `k:${k}`)));
  return { t: "🛠️ <b>طلب صيانة</b>\n\nما المشكلة؟ اختر نوعها:", k: [...rows, back(sid)] };
};
V.k = async (sid, kind, c) => {
  if (!KINDS[kind]) kind = "other";
  await draftSet(c.chat, { sid, kind });
  if (kind === "smell") return { t: "🚨 <b>تنبيه سلامة</b>\n\nإذا كان هناك دخان أو نار:\n• ابتعد فوراً ولا تستعمل الماء\n• افصل القواطع فقط إذا كان ذلك آمناً\n• اتصل بالدفاع المدني <b>125</b>\n\nسيصل طلبك كـ <b>طارئ</b> إلى المهندس والفني الآن.\n📞 iCOOL: 03 715 512", k: [[B("🚨 أرسل طلب طارئ", sid, "send")], [U("💬 واتساب iCOOL", `https://wa.me/${OWNER_WA}`), B("✖️ إلغاء", sid, "menu")]] };
  return { t: `🛠️ <b>${KICON[kind]} ${KSHORT[kind]}</b>\n\n✍️ اكتب الآن وصفاً قصيراً للمشكلة كرسالة عادية، ويمكنك إرسال صورة 📷 للشاشة أو المكان.\nثم اضغط «✅ أرسل الطلب».`, k: [[B("✅ أرسل الطلب", sid, "send")], [B("✖️ إلغاء", sid, "menu")]] };
};
V.send = async (sid, a, c) => {
  const d = await draftGet(c.chat);
  if (!d || String(d.sid) !== String(sid) || !d.kind) return V.mnt(sid, a, c);
  const { st, file } = await ctx(sid);
  let photo = null;
  if (d.photo) { try { const g = await tgApi("getFile", { file_id: d.photo }); const r = await fetch(`https://api.telegram.org/file/bot${process.env.TELEGRAM_TOKEN}/${g.result.file_path}`); photo = "data:image/jpeg;base64," + Buffer.from(await r.arrayBuffer()).toString("base64"); } catch (e) {} }
  const ll = await stationLL(st).catch(() => null);
  try {
    const r = await createRequest(sid, st, file, ll, { kind: d.kind, note: d.note || "", name: c.who, photo, viaTelegram: true });
    await draftSet(c.chat, null);
    return { t: `✅ <b>تم إرسال طلبك #${r.id}</b>\n\n📌 ${KICON[d.kind]} ${KSHORT[d.kind]}${d.note ? `\n📝 ${esc(d.note)}` : ""}${photo ? "\n📷 مع صورة" : ""}\n\nوصل الطلب الآن إلى المهندس وفريق الصيانة مع حالة نظامك وموقعه. ستصلك رسالة هنا عندما يكون الفني بالطريق وعند الانتهاء.`, k: [[B("📋 طلباتي", sid, "reqs")], back(sid)] };
  } catch (e) { return { t: `⚠️ ${esc(e.message)}`, k: [back(sid)] }; }
};
V.reqs = async (sid) => {
  const all = ((await rpc("ticket_list", { station_id: Number(sid) }).catch(() => [])) || []).filter((t) => t.source === "customer").slice(0, 6);
  const d = (x) => new Date(x).toLocaleDateString("en-GB", { timeZone: "Asia/Beirut", day: "2-digit", month: "2-digit" });
  const t = all.length ? all.map((x) => `#${x.id} · ${esc(String(x.title || "").replace(/^طلب زبون: /, ""))}\n${STATUS[x.status] || x.status} · ${d(x.created_at)}`).join("\n\n") : "لا توجد طلبات بعد.";
  return { t: `📋 <b>طلباتي</b>\n\n${t}`, k: [[B("🛠️ طلب جديد", sid, "mnt")], back(sid)] };
};
const PK = { gen: "🛠️ المولد", grid: "⚡ الدولة", b50: "🔋 50%", b30: "🔋 30%", b20: "🔋 20%", runtime: "🌙 هل تكفي للصباح", storm: "⛈️ العواصف", offline: "📡 انقطاع الاتصال", quiet: "🤫 هدوء 23:00–07:00" };
V.alerts = async (sid) => {
  const { file } = await ctx(sid), p = prefsOf(file), on = (k) => (/^b\d+$/.test(k) ? (p.battLevels || []).includes(Number(k.slice(1))) : !!p[k]);
  const o = (k) => B(`${on(k) ? "✅" : "⬜"} ${PK[k]}`, sid, `p:${k}`);
  return { t: "🔔 <b>إعدادات التنبيهات</b>\n\nاضغط لتفعيل أو إيقاف كل تنبيه:\n🤫 ساعات الهدوء: لا تصل إلا التنبيهات المهمة (البطارية لن تكفي).", k: [
    file.gridIsGen ? [o("gen")] : [o("grid"), o("gen")], [o("b50"), o("b30"), o("b20")], [o("runtime"), o("storm")], [o("offline"), o("quiet")],
    [B("🔕 إيقاف كل التنبيهات", sid, "stop")], back(sid)] };
};
V.p = async (sid, key, c) => {
  if (!PK[key]) return V.alerts(sid);
  const sf = (await rpc("sfile_get", { station_id: Number(sid) }).catch(() => null))?.data || {};
  const p = prefsOf(sf);
  if (/^b\d+$/.test(key)) { const L = Number(key.slice(1)), s = new Set(p.battLevels || []); s.has(L) ? s.delete(L) : s.add(L); p.battLevels = [...s].sort((x, y) => y - x); }
  else p[key] = !p[key];
  if (sf.gridIsGen && key === "gen") p.grid = p.gen;
  await rpc("sfile_save", { station_id: Number(sid), data: { ...sf, alerts: p } });
  return V.alerts(sid);
};
V.stop = async (sid) => ({ t: "🔕 هل تريد إيقاف كل التنبيهات لهذا النظام؟\nيمكنك إعادتها في أي وقت من رابط iCOOL.", k: [[B("نعم، أوقفها", sid, "stopped"), B("لا", sid, "alerts")]] });
V.stopped = async (sid, a, c) => {
  const subs = (await rpc("sub_list", { chat_id: c.chat }).catch(() => [])) || [];
  await rpc("sub_del", { chat_id: c.chat });
  for (const s of subs.filter((x) => String(x.station_id) !== String(sid))) await rpc("sub_add", { chat_id: c.chat, station_id: Number(s.station_id), name: s.name || c.who });
  return { t: "تم إيقاف التنبيهات 🔕\nلإعادتها استعمل رابط التفعيل من iCOOL.", k: [] };
};
const SAFE = {
  dc: ["⚡ كهرباء DC", "• الألواح تعطي جهداً عالياً قد يتجاوز <b>500 فولت</b> طالما هناك ضوء، حتى لو أطفأت الانفرتر.\n• لا تفك موصلات MC4 ولا تلمس كابلاً مقشوراً.\n• لا تفتح علب الفيوزات أو الحماية.\n• شرارة DC لا تنطفئ بسهولة وقد تسبب حريقاً."],
  bat: ["🔋 البطارية", "• مشحونة دائماً، لا تفتحها ولا تضع عليها أغراضاً.\n• بعيداً عن الماء والحرارة، والتهوية مفتوحة.\n• انتفاخ، رائحة، دخان أو طقطقة: ابتعد، افصل قاطع البطارية إن كان آمناً، واتصل فوراً."],
  off: ["🔌 الإطفاء والتشغيل", "(عند الضرورة فقط أو بطلب من فني iCOOL)\n\nالإطفاء:\n1️⃣ أطفئ الأحمال الكبيرة\n2️⃣ أطفئ الانفرتر\n3️⃣ افصل قواطع AC\n4️⃣ افصل مفتاح الألواح DC\n5️⃣ افصل قاطع البطارية\n\nالتشغيل بالعكس: البطارية ← الألواح DC ← الانفرتر ← AC.\nلا تغيّر إعدادات الانفرتر أو المولد بدون iCOOL."],
  fire: ["🔥 حريق أو دخان", "• <b>لا تستعمل الماء</b> على الانفرتر أو البطارية أو الكابلات.\n• طفاية CO₂ أو بودرة فقط إذا كان صغيراً وآمناً، وإلا اخرج فوراً.\n• اتصل بالدفاع المدني <b>125</b> وأخبرهم بوجود طاقة شمسية وبطاريات، ثم iCOOL 03 715 512."],
  storm: ["⛈️ وقت العواصف", "• لا تصعد إلى السطح ولا تلمس الألواح أو الهيكل أو الكابلات.\n• النظام محمي بالتأريض والـ SPD، لا حاجة لإطفائه.\n• افصل الأجهزة الحساسة وخفّف الاستهلاك.\n• بعد العاصفة: إذا ظهرت رسالة خطأ أرسل طلب صيانة."],
  clean: ["🧽 تنظيف الألواح", "• صباحاً باكراً أو مساءً، بماء عادي وممسحة ناعمة.\n• لا مواد كاشطة ولا ضغط ماء عالي، ولا ماء بارد على ألواح ساخنة.\n• لا تمشِ على الألواح وانتبه لحافة السطح."],
  call: ["🚦 متى تتصل فوراً", "• رائحة حريق أو دخان أو شرارة\n• رسالة Fault لا تزول\n• البطارية لا تشحن والطقس مشمس\n• القواطع تفصل بشكل متكرر\n• تحرك أو كسر بالألواح بعد عاصفة"],
};
V.safe = async (sid) => ({ t: "⚠️ <b>السلامة والتعامل مع النظام</b>\n\nاختر موضوعاً:", k: [[B(SAFE.dc[0], sid, "s:dc"), B(SAFE.bat[0], sid, "s:bat")], [B(SAFE.off[0], sid, "s:off"), B(SAFE.fire[0], sid, "s:fire")], [B(SAFE.storm[0], sid, "s:storm"), B(SAFE.clean[0], sid, "s:clean")], [B(SAFE.call[0], sid, "s:call")], back(sid)] });
V.s = async (sid, key) => { const s = SAFE[key] || SAFE.call; return { t: `<b>${s[0]}</b>\n\n${s[1]}`, k: [[B("⬅️ السلامة", sid, "safe"), B("⬅️ القائمة", sid, "menu")], ...(key === "clean" || key === "call" ? [[B("🛠️ طلب صيانة", sid, "mnt")]] : [])] }; };

export async function renderView(view, sid, arg, c) { const fn = V[view] || V.menu; return fn(sid, arg, c); }
const markup = (k) => ({ inline_keyboard: k || [] });

// send a fresh menu message (optionally a specific view)
export async function sendView(chat, sid, view, c) {
  const v = await renderView(view, sid, null, { ...c, chat });
  return tgApi("sendMessage", { chat_id: chat, text: v.t, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: markup(v.k) });
}

// callback m:<sid>:<view>[:arg] — the chat must be subscribed to that station
export async function onMenuCallback(cq) {
  const chat = String(cq.message?.chat?.id || ""), who = cq.from?.first_name || "";
  const m = /^m:(\d+):([a-z0-9]+)(?::([a-z0-9_]+))?$/.exec(cq.data || "");
  if (!m) return false;
  const subs = (await rpc("sub_list", { chat_id: chat }).catch(() => [])) || [];
  if (!subs.some((s) => String(s.station_id) === m[1])) { await tgApi("answerCallbackQuery", { callback_query_id: cq.id, text: "هذا النظام غير مرتبط بهذه المحادثة" }); return true; }
  await tgApi("answerCallbackQuery", { callback_query_id: cq.id, text: m[2] === "status" ? "🔄" : "" }).catch(() => {});
  const v = await renderView(m[2], m[1], m[3] || null, { chat, who, subs: await withNames(subs) });
  const r = await tgApi("editMessageText", { chat_id: chat, message_id: cq.message.message_id, text: v.t, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: markup(v.k) });
  if (!r.ok && !/not modified/.test(r.description || "")) await tgApi("sendMessage", { chat_id: chat, text: v.t, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: markup(v.k) });
  return true;
}

export async function withNames(subs) {
  const files = (await rpc("sfile_all").catch(() => ({}))) || {};
  const sts = await stationList().catch(() => []);
  return subs.map((s) => ({ ...s, name: files?.[s.station_id]?.customerName || sts.find((x) => String(x.id) === String(s.station_id))?.name || `#${s.station_id}` }));
}

// plain messages from a subscribed customer: reply keyboard words, commands, drafts (text/photo), location
export async function onCustomerMessage(m, chat, who, subs) {
  const text = (m.text || "").trim();
  const named = await withNames(subs);
  const sid = String(named[0].station_id);
  const c = { chat, who, subs: named };
  const first = named.length > 1 ? "pick" : null;
  const go = (view) => sendView(chat, first && view === "menu" ? sid : sid, first && view === "menu" ? "pick" : view, c);
  if (m.location) {
    const d = await draftGet(chat), tsid = d?.loc ? String(d.sid) : sid;
    if (!subs.some((s) => String(s.station_id) === tsid)) return true;
    const { name } = await ctx(tsid);
    try { await saveCustomerLoc(tsid, name, { lat: m.location.latitude, lng: m.location.longitude, acc: m.location.horizontal_accuracy, mode: "telegram" }); await draftSet(chat, null);
      await tgApi("sendMessage", { chat_id: chat, text: "✅ شكراً، تم حفظ موقع نظامك. ستصلك إنذارات العواصف والرياح لهذا الموقع.", reply_markup: REPLY_KB }); }
    catch (e) { await tgApi("sendMessage", { chat_id: chat, text: "⚠️ " + e.message, reply_markup: REPLY_KB }); }
    return true;
  }
  if (/^(\/menu|\/start|📋 القائمة|القائمة|menu)$/i.test(text)) { await go("menu"); return true; }
  if (/^(\/status|⚡ الحالة|الحالة)$/.test(text)) { await sendView(chat, sid, "status", c); return true; }
  if (/^(\/maintenance|\/صيانة|🛠️ صيانة|صيانة)$/.test(text)) { await sendView(chat, sid, "mnt", c); return true; }
  if (/^\/weather/.test(text)) { await sendView(chat, sid, "wx", c); return true; }
  if (/^\/alerts/.test(text)) { await sendView(chat, sid, "alerts", c); return true; }
  if (/^\/safety/.test(text)) { await sendView(chat, sid, "safe", c); return true; }
  // a maintenance draft is open: text becomes the description, a photo is attached
  const d = await draftGet(chat);
  if (d?.kind && (m.photo || (text && !text.startsWith("/")))) {
    if (m.photo) d.photo = m.photo[m.photo.length - 1].file_id;
    if (text) d.note = [d.note, text].filter(Boolean).join("\n").slice(0, 800);
    if (m.caption) d.note = [d.note, m.caption].filter(Boolean).join("\n").slice(0, 800);
    await draftSet(chat, d);
    await tgApi("sendMessage", { chat_id: chat, text: `${m.photo ? "📷 تم إرفاق الصورة." : "✍️ تمت إضافة الوصف."}\nأرسل المزيد أو اضغط «✅ أرسل الطلب».`, reply_markup: markup([[B("✅ أرسل الطلب", d.sid, "send")], [B("✖️ إلغاء", d.sid, "menu")]]) });
    return true;
  }
  return false;
}
