// Owner: Smart Life (Tuya) per system. GET ?id=<station>&op=status|accounts|devices
// POST {id, op:"link", uid} | {id, op:"unlink"} | {id, dev, code?, on}
import { handler, DeyeError } from "./deye.js";
import { status, linkedAccounts, link, unlink, devices, setSwitch, rawDevice } from "./tuya.js";
export default handler(async (q, req) => {
  if (req.method === "POST") {
    const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const id = String(b.id || "");
    if (b.op === "link") return { linked: true, ...(await link(id, b.uid)) };
    if (b.op === "unlink") { await unlink(id); return { linked: false }; }
    if (!b.dev) throw new DeyeError("dev مطلوب");
    return { done: true, ...(await setSwitch(id, String(b.dev), !!b.on, b.code || null)) };
  }
  const id = String(q.id || "");
  if (q.op === "accounts") return { accounts: await linkedAccounts() };
  if (q.op === "devices") return { devices: await devices(id) };
  if (q.op === "raw") { if (!q.dev) throw new DeyeError("dev مطلوب"); return { device: await rawDevice(q.dev) }; }
  return await status(id);
});
