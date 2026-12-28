import { handler } from "./deye.js";
import { rpc } from "./db.js";
import { findings } from "./findings.js";
// /api/findings?id=..&days=7  (&last=1 → stored result)
export default handler(async (q) => {
  if (!q.id) throw new Error("id required");
  if (q.last) return { report: await rpc("get_setting", { k: `findings2:${q.id}` }).catch(() => null) };
  const r = await findings(q.id, q.days);
  if (!q.nosave) await rpc("set_setting", { k: `findings2:${q.id}`, v: r }).catch(() => {});
  return { report: r };
});
