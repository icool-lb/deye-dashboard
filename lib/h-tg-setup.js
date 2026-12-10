// Owner: connect the Telegram bot (webhook) and get the link that registers the owner's chat.
import { handler } from "./deye.js";
import { rpc } from "./db.js";
import { tgApi } from "./tg.js";
import { ownerTok, staffTok, hookSecret } from "./tgtokens.js";
import { staffList } from "./custreq.js";
const BASE = process.env.PUBLIC_URL || "https://icool-deye-monitor.vercel.app";
export default handler(async () => {
  if (!process.env.TELEGRAM_TOKEN) return { configured: false, error: "TELEGRAM_TOKEN غير مضاف بعد" };
  const me = await tgApi("getMe");
  if (!me.ok) return { configured: false, error: "Token غير صالح: " + (me.description || "") };
  const hook = await tgApi("setWebhook", { url: `${BASE}/api/tg-webhook`, secret_token: hookSecret(), allowed_updates: ["message", "callback_query"] });
  await tgApi("setMyCommands", { commands: [{ command: "menu", description: "📋 القائمة الرئيسية" }, { command: "status", description: "⚡ حالة النظام الآن" }, { command: "maintenance", description: "🛠️ طلب صيانة" }, { command: "weather", description: "⛈️ الطقس والعواصف" }, { command: "alerts", description: "🔔 إعدادات التنبيهات" }, { command: "safety", description: "⚠️ السلامة" }] });
  await rpc("set_setting", { k: "tg_bot", v: me.result.username });
  const chats = (await rpc("get_setting", { k: "telegram_chats" })) || [];
  return { configured: true, bot: me.result.username, webhook: hook.ok, ownerLink: `https://t.me/${me.result.username}?start=owner_${ownerTok()}`, ownerChats: chats.length, staffLink: `https://t.me/${me.result.username}?start=staff_${staffTok()}`, staff: (await staffList()).map((x) => x.name) };
});
