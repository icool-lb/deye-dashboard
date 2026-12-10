// Public web-app manifest for the customer page, so "Add to Home Screen" opens that customer's own page with the iCOOL icon.
export default async function (req, res) {
  const s = String(req.query.s || "").replace(/\D/g, ""), t = String(req.query.t || "").replace(/[^A-Za-z0-9_-]/g, "");
  const start = s && t ? `/c.html?s=${s}&t=${t}` : "/c.html";
  res.setHeader("content-type", "application/manifest+json; charset=utf-8");
  res.setHeader("cache-control", "public, max-age=86400");
  res.status(200).send(JSON.stringify({
    name: "iCOOL — نظام الطاقة الشمسية", short_name: "iCOOL", lang: "ar", dir: "rtl",
    start_url: start, scope: "/", display: "standalone", background_color: "#ffffff", theme_color: "#0066A7",
    icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" }, { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" }],
  }));
}
