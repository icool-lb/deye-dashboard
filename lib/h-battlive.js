// Live battery snapshot per cluster: cell max/min + which pack (BMU), delta, temps, limits, flags.
import { handler, DeyeError } from "./deye.js";
import { batteryPacks } from "./battpacks.js";

export default handler(async (q) => {
  if (!q.id) throw new DeyeError("id مطلوب");
  return { id: String(q.id), clusters: await batteryPacks(q.id) };
});
