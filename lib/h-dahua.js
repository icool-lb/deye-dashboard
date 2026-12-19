// Owner: Dahua DoLynk (NVR / VTO). GET ?op=ping → checks the DoLynk keys by asking for an AppAccessToken.
import { handler, DeyeError } from "./deye.js";
import { configured, ping, keyShape, pingVariants, bindInfo } from "./dahua.js";
export default handler(async (q) => {
  if (q.op === "ping") return { configured: configured(), ...(configured() ? await ping() : {}) };
  if (q.op === "diag") return { keys: keyShape(), tries: configured() ? await pingVariants() : null };
  if (q.op === "bind") return { devices: await Promise.all(String(q.sn || "").split(",").filter(Boolean).map(bindInfo)) };
  if (!q.op || q.op === "status") return { configured: configured() };
  throw new DeyeError("op غير معروف");
});
