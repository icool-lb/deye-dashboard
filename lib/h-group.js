// Group page API (/y.html): ?g=<group>&t=<link token>, then name + PIN → session.
//   GET  op=info | status&ses= | events&ses= | log&ses= | link (owner)
//   POST op=login {name,pin} | setpin {pin} (owner access code)
import crypto from "node:crypto";
import { stationLive } from "./live.js";
import { rpc } from "./db.js";
import { tgSend, esc } from "./tg.js";
import { runtimeLine } from "./custalerts.js";
import { groupCfg, linkOk, groupToken, groupTgPayload, setPin, tryLogin, readSession, accessLog, logAccess, visitor, where, events, plain } from "./group.js";

const body = (req) => (typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {});
function ownerOk(req) {
  const code = process.env.ACCESS_CODE; if (!code) return false;
  const a = Buffer.from(String(req.headers["x-access-code"] || req.query?.k || "")), b = Buffer.from(code);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const r1 = (v) => (v === null || v === undefined ? null : Math.round(v * 10) / 10);

async function siteStatus(site, lst) {
  let live = null;
  try { live = await stationLive(site.id); } catch (e) { return { ...site, ok: false, error: "تعذرت القراءة" }; }
  const f = live.flow || {};
  if (!f.ok) return { ...site, ok: false, error: f.reason || "تعذرت القراءة" };
  const st = lst || {}, fresh = f.ts && Date.now() / 1000 - f.ts < 40 * 60;
  const invs = (f.devices || []).map((d) => ({ sn: d.sn, temp: Math.max(d.acTemp ?? -99, d.dcTemp ?? -99) > -99 ? Math.max(d.acTemp ?? -99, d.dcTemp ?? -99) : null, out: d.loadV && d.loadV.length ? Math.round(Math.max(...d.loadV)) : null, kw: d.load !== null ? r1(d.load / 1000) : null }));
  return {
    ...site, ok: true, online: !!fresh, ts: f.ts,
    gridOn: f.gridOn, genOn: f.genOn, gridIsGen: !!f.gridIsGen,
    soc: f.soc, pv: r1(f.pv), load: r1(f.load), bat: r1(f.bat), grid: r1(f.grid), gen: r1(f.gen), battTemp: f.battTemp,
    invTemp: Math.max(-99, ...invs.map((i) => i.temp ?? -99)) > -99 ? Math.max(...invs.map((i) => i.temp ?? -99)) : null,
    outputOk: !invs.some((i) => i.out !== null) || invs.some((i) => (i.out ?? 0) >= 150),
    faults: Object.values(st.faultNames || {}), hotInv: !!st.hotInv, hotBat: !!st.hotBat,
    inverters: invs, runtime: live.runtime?.ok ? plain(runtimeLine(live.runtime)) : null,
  };
}

export default async function (req, res) {
  res.setHeader("cache-control", "no-store");
  const q = req.query || {}, b = req.method === "POST" ? body(req) : {};
  const g = String(q.g || b.g || ""), op = String(q.op || b.op || "");
  try {
    if (op === "link") { // owner: page link
      if (!ownerOk(req)) return res.status(401).json({ ok: false, error: "رمز الدخول غير صحيح" });
      if (!(await groupCfg(g))) return res.status(404).json({ ok: false, error: "غير موجود" });
      return res.status(200).json({ ok: true, path: `/y.html?g=${g}&t=${groupToken(g)}` });
    }
    if (!linkOk(g, q.t || b.t)) return res.status(401).json({ ok: false, error: "الرابط غير صالح" });
    const cfg = await groupCfg(g);
    if (op === "info") return res.status(200).json({ ok: true, title: cfg.title, name: cfg.name, sub: cfg.sub, sites: cfg.sites.map((s) => ({ label: s.label, note: s.note })), hasPin: !!cfg.pin });
    if (op === "setpin" && req.method === "POST") {
      if (!ownerOk(req)) return res.status(401).json({ ok: false, error: "رمز المالك غير صحيح" });
      await setPin(g, b.pin);
      await tgSend(`🔑 تم تغيير الرقم السري لصفحة <b>${esc(cfg.title)}</b> — خرج كل المستخدمين ويجب الدخول من جديد.`).catch(() => {});
      return res.status(200).json({ ok: true });
    }
    if (op === "login" && req.method === "POST") {
      const r = await tryLogin(cfg, req, b.name, b.pin);
      if (!r.ok) {
        if (r.fails === 3 || r.fails === 6) await tgSend(`⚠️ محاولات خاطئة (${r.fails}) لدخول صفحة <b>${esc(cfg.title)}</b> باسم «${esc(b.name || "")}»`).catch(() => {});
        return res.status(401).json({ ok: false, error: "الرقم السري غير صحيح" });
      }
      await tgSend(`👤 دخل <b>${esc(r.name)}</b> إلى صفحة <b>${esc(cfg.title)}</b>\n📱 ${esc(r.v.dev)}${r.v.br ? " · " + esc(r.v.br) : ""} · 📍 ${esc(where(r.v))}`).catch(() => {});
      return res.status(200).json({ ok: true, session: r.session, name: r.name });
    }
    const ses = readSession(cfg, q.ses || b.ses) || (ownerOk(req) ? { n: "iCOOL (المالك)" } : null);
    if (!ses) return res.status(401).json({ ok: false, error: "انتهت الجلسة — أدخل الرقم السري", relogin: true });
    if (op === "status") {
      if (q.open === "1") { // log page opens (at most once per 30 min per person)
        const last = (await accessLog(g)).find((x) => x.name === ses.n);
        if (!last || Date.now() - Date.parse(last.at) > 30 * 60e3) await logAccess(g, { kind: "open", name: ses.n, ...visitor(req) }).catch(() => {});
      }
      const lst = (await rpc("lstate_get", { ids: cfg.sites.map((s) => String(s.id)) }).catch(() => null)) || {};
      const sites = await Promise.all(cfg.sites.map((s) => siteStatus(s, lst[String(s.id)])));
      const bot = await rpc("get_setting", { k: "tg_bot" }).catch(() => null);
      return res.status(200).json({ ok: true, at: new Date().toISOString(), me: ses.n, sites, tgLink: bot ? `https://t.me/${bot}?start=${groupTgPayload(g)}` : null });
    }
    if (op === "events") return res.status(200).json({ ok: true, events: (await events(g)).slice(0, 80) });
    if (op === "log") return res.status(200).json({ ok: true, log: (await accessLog(g)).slice(0, 100) });
    return res.status(400).json({ ok: false, error: "طلب غير معروف" });
  } catch (e) { res.status(e.code && e.code < 600 ? e.code : 502).json({ ok: false, error: e.message }); }
}
