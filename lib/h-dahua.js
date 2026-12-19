// Owner: Dahua DoLynk (NVR / VTO). GET ?op=ping → checks the DoLynk keys by asking for an AppAccessToken.
import { handler, DeyeError } from "./deye.js";
import { configured, ping } from "./dahua.js";
export default handler(async (q) => {
  if (q.op === "ping") return { configured: configured(), ...(configured() ? await ping() : {}) };
  if (!q.op || q.op === "status") return { configured: configured() };
  throw new DeyeError("op غير معروف");
});
