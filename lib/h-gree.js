// Owner: Gree+ cloud link. GET ?op=status|login|devices|state&mac= ; POST {mac, on?, mode?, setC?, fan?, quiet?, turbo?}
import { handler, DeyeError } from "./deye.js";
import { status, session, devices, state, set, configured, probe } from "./gree.js";
export default handler(async (q, req) => {
  if (req.method === "POST") {
    const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    if (!b.mac) throw new DeyeError("mac مطلوب");
    const want = {};
    for (const k of ["on", "mode", "setC", "fan", "quiet", "turbo"]) if (b[k] !== undefined) want[k] = b[k];
    const r = await set(String(b.mac), want);
    return { done: true, ...r };
  }
  if (q.op === "login") { if (!configured()) throw new DeyeError("GREE_USER / GREE_PASS غير مضافة بعد"); const s = await session(true); return { region: s.region, uid: s.uid }; }
  if (q.op === "devices") return { devices: (await devices()).map(({ key, ...d }) => d) };
  if (q.op === "state") { if (!q.mac) throw new DeyeError("mac مطلوب"); const { raw, ...s } = await state(String(q.mac)); return { state: s, raw: q.raw ? raw : undefined }; }
  if (q.op === "probe") { if (!q.mac) throw new DeyeError("mac مطلوب"); return await probe(String(q.mac)); }
  return await status();
});
