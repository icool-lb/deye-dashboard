import { handler } from "./deye.js";
import { rpc } from "./db.js";
import { upgradeStudy } from "./study.js";
// /api/study?id=..&days=14&diesel=1.05&lpk=0.3&bat=220&pv=450  (&last=1 → stored result)
export default handler(async (q) => {
  if (!q.id) throw new Error("id required");
  if (q.last) return { report: await rpc("get_setting", { k: `study:${q.id}` }).catch(() => null) };
  const r = await upgradeStudy(q.id, q);
  await rpc("set_setting", { k: `study:${q.id}`, v: r }).catch(() => {});
  return { report: r };
});
