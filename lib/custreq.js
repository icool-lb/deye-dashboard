// Customer maintenance requests: saved as tickets and sent at once on Telegram to the owner and the field team
// (staff registered with the staff link), with the system's live state, location and buttons to update the status.
import { rpc } from "./db.js";
import { tgChats, tgApi, tgTo, esc } from "./tg.js";
import { stationLive } from "./live.js";
import { statusText } from "./custalerts.js";
import { portalToken } from "./portal.js";

export const BASE = process.env.PUBLIC_URL || "https://icool-deye-monitor.vercel.app";
export const OWNER_WA = "9613715512";
export const KINDS = {
  outage: "النظام لا يعمل / انقطاع الكهرباء",
  battery: "مشكلة في البطارية",
  gen: "مشكلة في المولد أو التحويل",
  alarm: "رسالة خطأ أو صوت إنذار",
  smell: "رائحة أو دخان أو حرارة زائدة",
  panels: "الألواح (تنظيف، كسر، تثبيت)",
  low: "الإنتاج أقل من المعتاد",
  other: "طلب آخر",
};
export const STATUS = { open: "📥 استلمنا الطلب", in_progress: "🚗 الفني بالطريق / قيد العمل", done: "✅ تم إنجاز الصيانة" };

export async function staffList() { const v = await rpc("get_setting", { k: "staff_chats" }).catch(() => null); return Array.isArray(v) ? v : []; }
export async function teamChats() { return [...new Set([...(await tgChats()), ...(await staffList()).map((s) => String(s.chat))])]; }
export async function isTeam(chat) { return (await teamChats()).includes(String(chat)); }
export const portalPath = (id) => `${BASE}/c.html?s=${id}&t=${portalToken(id)}`;

export async function notifyCustomer(stationId, text, extra = {}) {
  const subs = (await rpc("sub_list", { station_id: Number(stationId) }).catch(() => [])) || [];
  for (const s of subs) await tgTo(s.chat_id, text, extra).catch(() => {});
  return subs.length;
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
const phoneIntl = (p) => { let d = String(p || "").replace(/\D/g, ""); if (!d) return null; if (d.startsWith("00")) d = d.slice(2); if (d.startsWith("0")) d = "961" + d.slice(1); else if (d.length <= 8) d = "961" + d; return d; };

async function sendPhoto(chat_id, b64, caption) {
  const token = process.env.TELEGRAM_TOKEN; if (!token) return null;
  const fd = new FormData();
  fd.append("chat_id", chat_id); if (caption) fd.append("caption", caption);
  fd.append("photo", new Blob([Buffer.from(b64, "base64")], { type: "image/jpeg" }), "photo.jpg");
  const r = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: "POST", body: fd });
  return r.json();
}

export async function createRequest(id, st, file, ll, b) {
  const kind = KINDS[b.kind] ? b.kind : "other";
  const note = String(b.note || "").trim().slice(0, 800);
  const cname = String(b.name || "").trim().slice(0, 80) || file.customerName || "";
  const phone = phoneIntl(b.phone) || phoneIntl(file.customerPhone || file.phone);
  // at most 3 requests per system per 24 h
  const rk = `mreq:${id}`, now = Date.now();
  const recent = ((await rpc("get_setting", { k: rk }).catch(() => null)) || []).filter((t) => now - t < 86400e3);
  if (recent.length >= 3) throw Object.assign(new Error("تم إرسال عدة طلبات اليوم. للحالات الطارئة اتصل مباشرة على 03 715 512"), { code: 429 });
  await rpc("set_setting", { k: rk, v: [...recent, now] });

  const sysName = file.customerName || st.name;
  const urgent = kind === "smell";
  const details = [note, cname ? `الاسم: ${cname}` : "", phone ? `الهاتف: +${phone}` : ""].filter(Boolean).join("\n");
  const t = await rpc("ticket_save", { station_id: Number(id), title: `طلب زبون: ${KINDS[kind]}`, details, priority: urgent ? "high" : "normal", source: "customer" });
  const tid = t?.id;

  let photo = null;
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.photo || ""));
  if (m && m[2].length < 4.2e6) {
    photo = m[2];
    await rpc("file_add", { station_id: Number(id), ticket_id: tid || null, name: `طلب-${tid || ""}.jpg`, mime: `image/${m[1]}`, data: photo }).catch(() => {});
  }

  let live = null;
  try { live = await withTimeout(stationLive(id), 9000); } catch (e) {}
  const stateTxt = live?.flow?.ok ? statusText(sysName, live) : "⚠️ تعذرت قراءة النظام لحظة الطلب (قد يكون غير متصل).";
  const maps = ll && !ll.approx ? `https://maps.google.com/?q=${ll.lat},${ll.lng}` : null;
  const text = [`${urgent ? "🚨 <b>طلب صيانة طارئ</b>" : "🛠️ <b>طلب صيانة جديد</b>"} #${tid || "—"}`,
    `🏠 <b>${esc(sysName)}</b> (${esc(st.name)})`, `📌 ${esc(KINDS[kind])}`, note ? `📝 ${esc(note)}` : "",
    cname || phone ? `👤 ${esc(cname)} ${phone ? `+${phone}` : ""}` : "", "", stateTxt].filter((x) => x !== "").join("\n");
  const kb = [[{ text: "🚗 بالطريق", callback_data: `tk:${tid}:${id}:in_progress` }, { text: "✅ تم", callback_data: `tk:${tid}:${id}:done` }]];
  const links = [];
  if (phone) links.push({ text: "💬 واتساب الزبون", url: `https://wa.me/${phone}` });
  if (maps) links.push({ text: "📍 الموقع", url: maps });
  links.push({ text: "🖥️ المنصة", url: `${BASE}/#s=${id}` });
  kb.push(links);
  const chats = await teamChats();
  for (const c of chats) {
    if (photo) await sendPhoto(c, photo, `صورة مرفقة بالطلب #${tid || ""}`).catch(() => {});
    await tgApi("sendMessage", { chat_id: c, text, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: kb } }).catch(() => {});
  }
  if (!b.viaTelegram) await notifyCustomer(id, `🛠️ استلمنا طلب الصيانة #${tid || ""} لنظام <b>${esc(sysName)}</b>.\nسيتواصل معك فريق iCOOL قريباً.`);
  const waText = `مرحباً iCOOL، أرسلت طلب صيانة #${tid || ""} لنظام ${sysName}: ${KINDS[kind]}${note ? ` — ${note}` : ""}`;
  return { id: tid, sentTo: chats.length, wa: `https://wa.me/${OWNER_WA}?text=${encodeURIComponent(waText)}` };
}

// status change by the team (Telegram button or platform) → note on the ticket + message to the customer
export const rateKb = (tid) => ({ reply_markup: { inline_keyboard: [[{ text: "⭐⭐⭐⭐⭐", callback_data: `rt:${tid}:5` }], [{ text: "⭐⭐⭐⭐", callback_data: `rt:${tid}:4` }, { text: "⭐⭐⭐", callback_data: `rt:${tid}:3` }], [{ text: "⭐⭐", callback_data: `rt:${tid}:2` }, { text: "⭐", callback_data: `rt:${tid}:1` }]] } });
export async function setStatus(tid, stationId, status, who) {
  if (!STATUS[status]) throw new Error("حالة غير صالحة");
  await rpc("ticket_save", { id: Number(tid), status, note: `${STATUS[status]}${who ? ` — ${who}` : ""}` });
  const n = await notifyCustomer(stationId, `${STATUS[status]}\nطلب الصيانة #${tid}${status === "done" ? `${who ? ` — ${who}` : ""}\nشكراً لثقتك بـ iCOOL 🙏\n\nكيف كانت الخدمة؟` : ""}`, status === "done" ? rateKb(tid) : {});
  return n;
}
