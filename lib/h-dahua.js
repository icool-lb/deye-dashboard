// Owner: Dahua DoLynk (NVR / VTO).
// GET ?op=ping | diag | bind&sn=A,B | list&id=<station>
// POST {id, op:"add", sn, cat, name, password, account?} | {id, op:"forget", sn}
import { handler, DeyeError } from "./deye.js";
import { configured, ping, keyShape, pingVariants, bindInfo, list, add, forget } from "./dahua.js";
export default handler(async (q, req) => {
  if (req.method === "POST") {
    const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    if (b.op === "add") return await add(b.id, b);
    if (b.op === "forget") return await forget(b.id, b.sn);
    throw new DeyeError("op غير معروف");
  }
  if (q.op === "ping") return { configured: configured(), ...(configured() ? await ping() : {}) };
  if (q.op === "diag") return { keys: keyShape(), tries: configured() ? await pingVariants() : null };
  if (q.op === "bind") return { devices: await Promise.all(String(q.sn || "").split(",").filter(Boolean).map(bindInfo)) };
  if (q.op === "list") return { configured: configured(), devices: configured() ? await list(q.id) : [] };
  if (!q.op || q.op === "status") return { configured: configured() };
  throw new DeyeError("op غير معروف");
});
