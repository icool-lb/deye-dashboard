// Owner: eWeLink per system. GET ?id=<station>&op=status|login|devices ; POST {id, op:"unlink"} | {id, dev, outlet, on}
import { handler, DeyeError } from "./deye.js";
import { status, loginUrl, devices, setSwitch, configured, unlink, REDIRECT } from "./ewelink.js";
export default handler(async (q, req) => {
  if (req.method === "POST") {
    const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const sid = String(b.id || "");
    if (!/^\d+$/.test(sid)) throw new DeyeError("رقم النظام مطلوب");
    if (b.op === "unlink") { await unlink(sid); return { linked: false }; }
    if (!b.dev) throw new DeyeError("dev مطلوب");
    await setSwitch(sid, String(b.dev), !!b.on, b.outlet ?? null);
    return { done: true };
  }
  const sid = String(q.id || "");
  if (!/^\d+$/.test(sid)) throw new DeyeError("رقم النظام مطلوب");
  if (q.op === "login") { if (!configured()) throw new DeyeError("EWELINK_APPID / EWELINK_SECRET غير مضافة بعد"); return { url: loginUrl(sid), redirect: REDIRECT }; }
  if (q.op === "devices") return { devices: await devices(sid) };
  return { ...(await status(sid)), redirect: REDIRECT };
});
