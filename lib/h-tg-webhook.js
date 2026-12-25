// Telegram webhook: /start owner_<tok> registers the owner; /start s<id>_<tok> subscribes a customer to a system;
// /status shows the live state of the customer's system(s); /stop unsubscribes.
import { rpc } from "./db.js";
import { tgTo } from "./tg.js";
import { ownerTok, staffTok, hookSecret, parseSub } from "./tgtokens.js";
import { parseGroupTg, groupCfg } from "./group.js";
import { tgApi } from "./tg.js";
import { staffList, isTeam, setStatus, portalPath, STATUS } from "./custreq.js";
import { stationLive } from "./live.js";
import { statusText } from "./custalerts.js";
import { onMenuCallback, onCustomerMessage, sendView, REPLY_KB } from "./tgmenu.js";
import { edlTodayText } from "./edl.js";
import { tgSend, esc } from "./tg.js";

async function stationName(id) {
  const files = await rpc("sfile_get", { station_id: Number(id) }).catch(() => null);
  if (files?.data?.customerName) return files.data.customerName;
  const subs = await rpc("sub_list", { station_id: Number(id) }).catch(() => []);
  return subs?.[0]?.station_name || `#${id}`;
}

export default async function (req, res) {
  if (req.headers["x-telegram-bot-api-secret-token"] !== hookSecret()) return res.status(401).end();
  try {
    const upd = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const cq = upd?.callback_query;
    if (cq && /^m:/.test(cq.data || "")) { await onMenuCallback(cq); return res.status(200).json({ ok: true }); }
    if (cq && /^rt:/.test(cq.data || "")) { // customer rating after a finished request
      const mm = /^rt:(\d+):([1-5])$/.exec(cq.data), cchat = String(cq.message?.chat?.id || "");
      const t = mm ? ((await rpc("ticket_list", {}).catch(() => [])) || []).find((x) => String(x.id) === mm[1]) : null;
      const subs = (await rpc("sub_list", { chat_id: cchat }).catch(() => [])) || [];
      if (t && subs.some((s) => String(s.station_id) === String(t.station_id))) {
        await rpc("ticket_save", { id: Number(mm[1]), note: `⭐ تقييم الزبون ${mm[2]}/5` });
        await tgApi("answerCallbackQuery", { callback_query_id: cq.id, text: "شكراً لتقييمك 🙏" });
        await tgApi("editMessageReplyMarkup", { chat_id: cchat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
        await tgTo(cchat, `شكراً لتقييمك ${"⭐".repeat(Number(mm[2]))} 🙏`);
        await tgSend(`${"⭐".repeat(Number(mm[2]))} تقييم الزبون لطلب الصيانة #${mm[1]} — ${esc(await stationName(t.station_id))}`).catch(() => {});
      } else await tgApi("answerCallbackQuery", { callback_query_id: cq.id, text: "غير متاح" });
      return res.status(200).json({ ok: true });
    }
    if (cq) { // team buttons on maintenance requests: tk:<ticket>:<station>:<status>
      const mm = /^tk:(\d+):(\d+):(in_progress|done)$/.exec(cq.data || ""), cchat = String(cq.message?.chat?.id || "");
      const who = [cq.from?.first_name, cq.from?.last_name].filter(Boolean).join(" ");
      if (!mm || !(await isTeam(cchat))) { await tgApi("answerCallbackQuery", { callback_query_id: cq.id, text: "غير مسموح" }); return res.status(200).json({ ok: true }); }
      const n = await setStatus(mm[1], mm[2], mm[3], who);
      await tgApi("answerCallbackQuery", { callback_query_id: cq.id, text: `${STATUS[mm[3]]}${n ? " — أُبلغ الزبون" : ""}` });
      await tgTo(cchat, `${STATUS[mm[3]]} — طلب #${mm[1]} (${who})${n ? "\nتم إبلاغ الزبون على تلغرام." : "\nالزبون غير مشترك بالبوت، أبلغه بالهاتف."}`, { reply_to_message_id: cq.message?.message_id });
      return res.status(200).json({ ok: true });
    }
    const m = upd?.message;
    const chat = m?.chat?.id ? String(m.chat.id) : null, text = (m?.text || "").trim();
    if (!chat || (!text && !m.photo && !m.location)) return res.status(200).json({ ok: true });
    const who = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ") || m.from?.username || "";
    if (/^\/(edl|كهرباء)/.test(text) && (await isTeam(chat))) {
      const [log, state] = await Promise.all([rpc("get_setting", { k: "edl_log" }).catch(() => null), rpc("get_setting", { k: "edl_state" }).catch(() => null)]);
      const d = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Beirut" }).format(new Date());
      await tgTo(chat, edlTodayText(log?.[d] || {}, state || {}));
      return res.status(200).json({ ok: true });
    }
    if (!text.startsWith("/start ") && !text.startsWith("/stop")) {
      const subs = (await rpc("sub_list", { chat_id: chat }).catch(() => [])) || [];
      if (subs.length && (await onCustomerMessage(m, chat, who, subs))) return res.status(200).json({ ok: true });
    }
    if (!text) return res.status(200).json({ ok: true });
    if (text.startsWith("/start")) {
      const p = text.split(/\s+/)[1] || "";
      if (p === `owner_${ownerTok()}`) {
        const prev = (await rpc("get_setting", { k: "telegram_chats" })) || [];
        await rpc("set_setting", { k: "telegram_chats", v: [...new Set([...prev, chat])] });
        await tgTo(chat, "✅ تم ربط هذه المحادثة بمنصة iCOOL كمالك — ستصلك تنبيهات كل الأنظمة هنا.");
      } else if (p === `staff_${staffTok()}`) {
        const prev = await staffList();
        await rpc("set_setting", { k: "staff_chats", v: [...prev.filter((x) => String(x.chat) !== chat), { chat, name: who, at: new Date().toISOString() }] });
        await tgTo(chat, `✅ أهلاً ${who}، تم تسجيلك في فريق صيانة iCOOL.\nستصلك هنا طلبات الصيانة من الزبائن مع حالة النظام والموقع، واستعمل الأزرار «🚗 بالطريق» و«✅ تم» لتحديث الطلب.`);
      } else if (parseGroupTg(p)) { // group page: subscribe this chat to every site of the group
        const gc = await groupCfg(parseGroupTg(p));
        for (const s of gc.sites) await rpc("sub_add", { chat_id: chat, station_id: Number(s.id), name: who });
        await tgTo(chat, `أهلاً ${esc(who)} 👋\nتم تفعيل تنبيهات <b>${esc(gc.title)}</b> لكل المواقع:\n${gc.sites.map((s) => "📍 " + esc(s.label)).join("\n")}\n\nستصلك رسالة فوراً عند:\n🔌 انقطاع أو رجوع كهرباء الدولة\n🛠️ تشغيل أو توقف المولد\n🔴 عطل في الانفرتر أو البطارية\n🌡️ حرارة زائدة في الانفرتر/البطارية والهنغارات\n⚠️ حمل مرتفع\n🛠️⛔ المولد يعمل والانفرتر يرفضه (جهد/تردد)\n☀️ مجموعة ألواح متوقفة\n⛔ انقطاع التيار عن أحمال المزرعة ومدّته\n📡 انقطاع اتصال النظام\n\nلإيقاف التنبيهات أرسل /stop`);
        await tgSend(`🔔 ${esc(who)} فعّل تنبيهات <b>${esc(gc.title)}</b> على تلغرام`).catch(() => {});
      } else if (parseSub(p)) {
        const id = parseSub(p);
        await rpc("sub_add", { chat_id: chat, station_id: Number(id), name: who });
        const name = await stationName(id);
        const sf = (await rpc("sfile_get", { station_id: Number(id) }).catch(() => null))?.data || {};
        await tgTo(chat, `أهلاً ${esc(who)} 👋\nتم تفعيل تنبيهات نظام الطاقة الشمسية: <b>${esc(name)}</b>\n\nستصلك رسالة عند:\n${sf.gridIsGen ? "🛠️ تشغيل أو توقف المولد" : "⚡ انقطاع أو رجوع كهرباء الدولة\n🛠️ تشغيل أو توقف المولد"}\n🔋 وصول البطارية لنسب منخفضة\n⚠️ إذا كانت البطارية لن تكفي حتى الصباح\n⛈️ العواصف والرياح القوية قرب نظامك\n🛠️ تحديثات طلبات الصيانة\n\nاستعمل الأزرار في الأسفل أو القائمة 👇\n\niCOOL — COOL YOUR LIFE`, { reply_markup: REPLY_KB });
        await sendView(chat, id, "menu", { who, subs: [{ station_id: id, name }] });
      } else {
        await tgTo(chat, "أهلاً 👋 هذا بوت iCOOL لمتابعة أنظمة الطاقة الشمسية. استعمل الرابط الذي وصلك من iCOOL لتفعيل تنبيهات نظامك.");
      }
    } else if (text.startsWith("/status")) {
      const subs = (await rpc("sub_list", { chat_id: chat })) || [];
      if (!subs.length) await tgTo(chat, "لا يوجد نظام مرتبط بهذه المحادثة.");
      for (const s of subs) {
        const live = await stationLive(s.station_id).catch(() => null);
        await tgTo(chat, live?.flow?.ok ? statusText(await stationName(s.station_id), live) : "تعذرت قراءة النظام الآن، حاول بعد قليل.");
      }
    } else if (text.startsWith("/maintenance") || text.startsWith("/صيانة") || text === "صيانة") {
      const subs = (await rpc("sub_list", { chat_id: chat })) || [];
      if (!subs.length) await tgTo(chat, "لا يوجد نظام مرتبط بهذه المحادثة. للطوارئ اتصل على 03 715 512");
      for (const s of subs) await tgTo(chat, `🛠️ لطلب صيانة لنظام <b>${await stationName(s.station_id)}</b> اضغط الزر، اختر المشكلة وأرسل. يصل الطلب فوراً لفريق iCOOL.`, { reply_markup: { inline_keyboard: [[{ text: "🛠️ طلب صيانة", url: portalPath(s.station_id) + "#mnt" }]] } });
    } else if (text.startsWith("/stop")) {
      await rpc("sub_del", { chat_id: chat });
      await tgTo(chat, "تم إيقاف التنبيهات. لإعادتها استعمل الرابط من iCOOL مرة أخرى.");
    }
  } catch (e) { /* always 200 so Telegram does not retry forever */ }
  res.status(200).json({ ok: true });
}
