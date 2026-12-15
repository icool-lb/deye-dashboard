// Owner: Gree+ per system. GET ?id=<station>&op=status|devices|state&mac=|probe&mac=
// POST {id, op:"link", user, pass, region?} | {id, op:"unlink"} | {id, mac, on?, mode?, setC?, fan?, quiet?, turbo?}
import { handler, DeyeError } from "./deye.js";
import { status, devices, state, set, probe, link, unlink } from "./gree.js";
export default handler(async (q, req) => {
  if (req.method === "POST") {
    const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const id = String(b.id || "");
    if (b.op === "link") return { linked: true, ...(await link(id, b.user, b.pass, b.region)) };
    if (b.op === "unlink") { await unlink(id); return { linked: false }; }
    if (!b.mac) throw new DeyeError("mac مطلوب");
    const want = {};
    for (const k of ["on", "mode", "setC", "fan", "quiet", "turbo", "light", "swingV", "swingH", "sleep", "xfan", "health"]) if (b[k] !== undefined) want[k] = b[k];
    return { done: true, ...(await set(id, String(b.mac), want)) };
  }
  const id = String(q.id || "");
  if (q.op === "devices") return { devices: (await devices(id)).map(({ key, ...d }) => d) };
  if (q.op === "state") { if (!q.mac) throw new DeyeError("mac مطلوب"); const { raw, ...s } = await state(id, String(q.mac)); return { state: s }; }
  if (q.op === "probe") { if (!q.mac) throw new DeyeError("mac مطلوب"); return await probe(id, String(q.mac)); }
  return await status(id);
});
