// Owner: Dahua DoLynk (NVR / VTO).
// Open IoT (direct binding): GET ?op=ping | diag | bind&sn=A,B | list&id=  POST {op:"add"|"forget"}
// Open ARC (devices stay in DMSS, entrusted to the iCOOL ARC account):
//   GET ?op=arc-status | arc-areas&type=1|2|3&code= | arc-devices | arc-snap&sn=&ch= | arc-msgs&sn=A,B&hours=
//   POST {op:"arc-code"} | {op:"arc-register", code, password, country, state, city, address} | {op:"arc-pass", password} | {op:"arc-activate", sns:[...], on}
import { handler, DeyeError } from "./deye.js";
import { configured, ping, keyShape, pingVariants, bindInfo, list, add, forget, productDevices, shareUrl, snap, hls, unbind } from "./dahua.js";
import * as arc from "./dahua-arc.js";
export default handler(async (q, req) => {
  if (req.method === "POST") {
    const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    if (b.op === "add") return await add(b.id, b);
    if (b.op === "unbind") return await unbind(b.sn);
    if (b.op === "forget") return await forget(b.id, b.sn);
    if (b.op === "arc-code") return await arc.sendCode();
    if (b.op === "arc-register") return await arc.register(b);
    if (b.op === "arc-forget") return await arc.forgetAccount();
    if (b.op === "arc-pass") return await arc.savePassword(b.password, b.email);
    if (b.op === "arc-activate") return await arc.activate((b.sns || []).map(String), b.on !== false);
    throw new DeyeError("op غير معروف");
  }
  if (q.op === "unbind" && q.confirm === "1") return await unbind(q.sn);
  if (q.op === "snap") return await snap(q.sn, q.ch);
  if (q.op === "hls") return await hls(q.sn, q.ch, q.st);
  if (q.op === "share-url") return await shareUrl(q.id, q.lang || "en-US");
  if (q.op === "devlist") return await productDevices();
  if (q.op === "arc-regprobe") return await arc.regProbe();
  if (q.op === "arc-status") return await arc.status();
  if (q.op === "arc-areas") return { areas: await arc.areas(q.type || 1, q.code || "") };
  if (q.op === "arc-devices") return { devices: await arc.devices() };
  if (q.op === "arc-snap") { if (!q.sn) throw new DeyeError("sn مطلوب"); return await arc.snapshot(q.sn, q.ch || 0); }
  if (q.op === "arc-msgs") return { messages: await arc.messages(String(q.sn || "").split(",").filter(Boolean), Math.min(168, Number(q.hours) || 24)) };
  if (q.op === "ping") return { configured: configured(), ...(configured() ? await ping() : {}) };
  if (q.op === "diag") return { keys: keyShape(), tries: configured() ? await pingVariants() : null };
  if (q.op === "bind") return { devices: await Promise.all(String(q.sn || "").split(",").filter(Boolean).map(bindInfo)) };
  if (q.op === "list") return { configured: configured(), devices: configured() ? await list(q.id) : [] };
  if (!q.op || q.op === "status") return { configured: configured() };
  throw new DeyeError("op غير معروف");
});
