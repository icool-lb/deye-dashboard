// eWeLink OAuth redirect target: exchanges the code for tokens of the system named in "state", then back to that system.
import { exchange, stateSid } from "./ewelink.js";
export default async function (req, res) {
  const q = req.query || {};
  const sid = stateSid(q.state);
  if (!sid || !q.code) return res.status(400).send("رابط غير صالح");
  try { await exchange(String(q.code), String(q.region || "eu"), sid); res.redirect(302, `/?ewelink=ok#s=${sid}`); }
  catch (e) { res.status(500).send("فشل ربط eWeLink: " + String(e.message).replace(/[<>&]/g, "")); }
}
