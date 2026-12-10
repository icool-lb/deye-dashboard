// iCOOL animated power-flow diagram + battery runtime card (shared by the owner app and the customer portal).
(function () {
  const C = { pv: "#F1471E", grid: "#0066A7", gen: "#6b5bd6", bat: "#1a9b5c", home: "#14222f", off: "#b8c3ce" };
  const fx = (v, d = 2) => (v === null || v === undefined || isNaN(v) ? "—" : Number(v).toLocaleString("en-US", { maximumFractionDigits: d }));
  // ---- Deye LCD-style system screen ----
  const G = { pv: [88, 104], grid: [312, 104], bat: [88, 232], load: [312, 232], inv: [200, 168], gen: [200, 268] };
  const GREEN = "#3cb043", INK = "#1e2328", OFFC = "#a9b0b6";
  const pol = (cx, cy, r, a) => [cx + r * Math.cos((a - 90) * Math.PI / 180), cy + r * Math.sin((a - 90) * Math.PI / 180)];
  const arc = (cx, cy, r, a1, a2) => { const [x1, y1] = pol(cx, cy, r, a1), [x2, y2] = pol(cx, cy, r, a2); return `M${x1.toFixed(1)} ${y1.toFixed(1)} A${r} ${r} 0 ${a2 - a1 > 180 ? 1 : 0} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`; };
  const IC = {
    pv: '<circle cx="-11" cy="-13" r="6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M-11 -23v3M-21 -13h3M-18 -20l2 2M-4 -20l-2 2" stroke="currentColor" stroke-width="1.6"/><path d="M-16 4 L-9 -9 L19 -9 L12 4 Z" fill="currentColor"/><path d="M-13 -2.5 H15 M-2 -9 L-6 4 M8 -9 L4 4" stroke="#e9ece8" stroke-width="1.4"/><path d="M-1 4 V10 M-7 10 H6" stroke="currentColor" stroke-width="2"/>',
    grid: '<path d="M0 -22 L-10 14 M0 -22 L10 14 M-13 -12 H13 M-16 -2 H16 M-7 14 L7 -2 M7 14 L-7 -2 M-6 -12 L6 -2 M6 -12 L-6 -2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M-26 -10 Q-18 -6 -13 -12 M26 -10 Q18 -6 13 -12 M-28 0 Q-21 3 -16 -2 M28 0 Q21 3 16 -2" fill="none" stroke="currentColor" stroke-width="1"/>',
    bat: '<rect x="-20" y="-11" width="38" height="22" rx="3" fill="none" stroke="currentColor" stroke-width="2.6"/><rect x="18" y="-5" width="4" height="10" rx="1" fill="currentColor"/><path d="M-9 4 L2 -2 L-1 -2 L8 -7 L-3 0 L1 0 Z" fill="currentColor"/>',
    load: '<path d="M-19 -2 L0 -20 L19 -2" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linejoin="round"/><path d="M11 -12 V-19 H15 V-8" fill="currentColor"/><rect x="-14" y="-4" width="28" height="20" fill="currentColor"/><rect x="-6" y="2" width="5" height="9" fill="#e9ece8"/><rect x="1" y="2" width="5" height="9" fill="#e9ece8"/>',
    gen: '<rect x="-20" y="-12" width="34" height="22" rx="3" fill="currentColor"/><rect x="-14" y="-17" width="20" height="6" rx="2" fill="currentColor"/><circle cx="-4" cy="-3" r="2.4" fill="#e9ece8"/><circle cx="3" cy="-3" r="2.4" fill="#e9ece8"/><rect x="-16" y="2" width="22" height="3" fill="#e9ece8"/><circle cx="14" cy="11" r="6" fill="#e9ece8" stroke="currentColor" stroke-width="2.6"/><path d="M-18 10 v5" stroke="currentColor" stroke-width="3"/>',
  };
  function gauge(k, v, max, opt = {}) {
    const [x, y] = G[k], r = 38, frac = Math.max(0, Math.min(1, Math.abs(v || 0) / (max || 1)));
    const on = opt.on !== false;
    return `<g class="icf-g" data-k="${k}" style="cursor:pointer;color:${on ? INK : OFFC}">
      <circle cx="${x}" cy="${y}" r="52" fill="transparent"/>
      <path d="${arc(x, y, r, -135, 135)}" fill="none" stroke="${on ? INK : OFFC}" stroke-width="9" stroke-linecap="butt"/>
      ${frac > 0.003 && on ? `<path d="${arc(x, y, r, -135, -135 + 270 * frac)}" fill="none" stroke="${GREEN}" stroke-width="9"/>` : ""}
      ${opt.top ? `<text x="${x}" y="${y - 12}" text-anchor="middle" class="icf-soc">${opt.top}</text>` : ""}
      <g transform="translate(${x},${y + (opt.top ? 8 : 2)})">${IC[opt.icon || k]}</g>
      <text x="${x - 36}" y="${y + 40}" text-anchor="middle" class="icf-sc">0</text><text x="${x + 37}" y="${y + 40}" text-anchor="middle" class="icf-sc">${max}</text>
      <text x="${x}" y="${y + 40}" text-anchor="middle" class="icf-val" fill="${on ? GREEN : OFFC}">${opt.val}</text>
      <text x="${x}" y="${y + 51}" text-anchor="middle" class="icf-u">KW</text></g>`;
  }
  // dotted flow path; dir=1 animates along the path, -1 against it, 0 idle
  function flow(d, dir, end) {
    const act = dir !== 0;
    return `<path d="${d}" fill="none" stroke="${act ? INK : OFFC}" stroke-width="2" stroke-dasharray="2 3" ${act ? `class="icf-run${dir < 0 ? " rev" : ""}"` : ""}/>` +
      (act && end ? `<g transform="translate(${end[0]},${end[1]}) rotate(${end[2]})"><circle cx="-9" cy="0" r="2.6" fill="${GREEN}"/><path d="M-5 -5 L3 0 L-5 5" fill="none" stroke="${INK}" stroke-width="2"/></g>` : "");
  }
  // load current per phase (A) = phase power / phase voltage; single-phase from total load
  const ampsOf = (d) => {
    const V = d.loadV && d.loadV.length ? d.loadV : d.acV || [];
    if (d.loadW && d.loadW.length) return d.loadW.map((w, i) => (V[i] > 100 ? Math.max(0, w) / V[i] : null));
    const v = V[0] > 100 ? V[0] : 230; return d.load !== null && d.load !== undefined ? [Math.max(0, d.load) / v] : [];
  };
  const ratedA = (d) => { const p = d.loadW && d.loadW.length === 3 ? 3 : 1; return d.rated ? d.rated / (230 * p) : null; };
  const nice = (v) => { if (!v) return 8; const s = [1, 2, 3, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 120, 150, 160, 200, 250, 300]; return s.find((x) => x >= v) || Math.ceil(v / 50) * 50; };
  const row = (k, v) => `<tr><td>${k}</td><td class="ltr">${v}</td></tr>`;
  const ph = (arr, u, d = 1) => (arr && arr.length ? arr.map((x, i) => `${arr.length > 1 ? "L" + (i + 1) + " " : ""}${fx(x, d)}${u}`).join(" · ") : "—");
  function detail(k, f) {
    const D = f.devices || [], many = D.length > 1, old = (d) => d.ts && Date.now() / 1000 - d.ts > 40 * 60, nm = (d) => (many ? `<div class="icf-dh">${d.parallel || "Inverter"} · SN ${d.sn}${old(d) ? ` <span style="color:#c0392b">⚠️ آخر قراءة ${new Date(d.ts * 1000).toLocaleTimeString("en-GB", { hour12: false, timeZone: "Asia/Beirut", hour: "2-digit", minute: "2-digit" })}</span>` : ""}</div>` : (old(d) ? `<div class="icf-warn">⚠️ قراءة قديمة</div>` : ""));
    const T = (title, body) => `<div class="icf-dt"><b>${title}</b><button onclick="this.closest('.icf-det').innerHTML=''">✕</button></div>${body}`;
    const tb = (rows) => `<table class="icf-tb">${rows.join("")}</table>`;
    if (k === "pv") return T("☀️ الألواح الشمسية", `<div class="icf-big"><bdi>${fx(f.pv)} kW</bdi></div>` + D.map((d) => nm(d) + tb([
      ...(d.pvStrings || []).filter((s) => (s.v || 0) > 30 || (s.w || 0) > 0).map((s) => row(`MPPT / PV${s.n}`, `${fx(s.v, 1)} V · ${fx(s.a, 1)} A · <b>${fx(s.w, 0)} W</b>`)),
      ...(d.pvStrings || []).filter((s) => !((s.v || 0) > 30 || (s.w || 0) > 0)).map((s) => row(`PV${s.n}`, `<span style="color:#8795a1">غير موصول / ${fx(s.v, 1)} V</span>`)),
      row("إنتاج اليوم", `${fx(d.pvToday, 1)} kWh`), row("الإنتاج الكلي", `${fx(d.pvTotal, 0)} kWh`)])).join(""));
    if (k === "grid") return T(f.gridIsGen ? "🛠️ المولد (على مدخل Grid)" : "⚡ الدولة (Grid)", `<div class="icf-big" style="color:${f.gridOn ? GREEN : "#c0392b"}">${f.gridOn ? (f.grid < -0.05 ? "تصدير " : "") + "<bdi>" + fx(Math.abs(f.grid || 0)) + " kW</bdi>" : f.gridIsGen ? "المولد متوقف" : "مقطوعة — Off grid"}</div>` + D.map((d) => nm(d) + tb([
      row("الجهد", ph(d.gridV, " V")), row("التيار", ph(d.gridA, " A")), ...(d.gridW && d.gridW.length ? [row("القدرة لكل فاز", ph(d.gridW, " W", 0))] : []),
      row("التردد", `${fx(d.gridHz, 2)} Hz`), row("الريليه", d.relay || "—"), ...(d.ctW !== null && d.ctW !== undefined ? [row("CT خارجي", `${fx(d.ctW, 0)} W`)] : []),
      row("استجرار اليوم", `${fx(d.buyToday, 1)} kWh`), row("تصدير اليوم", `${fx(d.sellToday, 1)} kWh`)])).join(""));
    if (k === "gen") return T("🛠️ المولد", `<div class="icf-big" style="color:${f.genOn ? GREEN : "#8795a1"}">${f.genOn ? "يعمل · <bdi>" + fx(f.gen) + " kW</bdi>" : "متوقف"}</div>` + D.map((d) => nm(d) + tb([
      row("الجهد", ph(d.genV, " V")), ...(d.genW && d.genW.length ? [row("القدرة لكل فاز", ph(d.genW, " W", 0))] : []), row("التردد", `${fx(d.genHz, 2)} Hz`),
      row("ساعات التشغيل اليوم", `${fx(d.genRunH, 1)} h`), row("طاقة المولد اليوم", `${fx(d.genToday, 1)} kWh`)])).join("") +
      (f.gridOn && f.devices.some((d) => (d.genHz || 0) > 40 && (d.genV || []).some((v) => v > 150)) && !((f.gen || 0) > 0.1) ? `<div class="icf-warn">مدخل المولد يقرأ جهداً والمولد لا يعطي طاقة — قد يكون مدخل GEN موصولاً بالدولة أو قراءة خاطئة.</div>` : ""));
    if (k === "bat") return T("🔋 البطارية", `<div class="icf-big"><bdi>${f.soc ?? "—"}%</bdi> · ${(f.bat || 0) > 0.05 ? "تفرّغ" : (f.bat || 0) < -0.05 ? "تشحن" : "ثابتة"} <bdi>${fx(Math.abs(f.bat || 0))} kW</bdi></div>` + D.map((d) => nm(d) + tb([
      row("SOC", `${fx(d.soc, 0)}%${d.soc2 ? ` · بطارية 2: ${fx(d.soc2, 0)}%` : ""}`), row("الجهد / التيار", `${fx(d.battV, 2)} V · ${fx(d.batA, 1)} A`), row("القدرة", `${fx(d.bat, 0)} W`),
      row("BMS", `${fx(d.bmsV, 1)} V · ${fx(d.bmsA, 1)} A${d.battV && d.bmsV ? ` · فرق ${fx(Math.abs(d.battV - d.bmsV), 2)} V` : ""}`), row("حد الشحن / التفريغ", `${fx(d.ccl, 0)} A / ${fx(d.dcl, 0)} A`),
      ...(d.bmsChgV ? [row("جهد الشحن من BMS", `${fx(d.bmsChgV, 1)} V`)] : []), row("الحرارة", `${fx(d.battTemp, 1)} °C`), row("السعة المضبوطة", `${fx(d.capAh, 0)} Ah`),
      ...(d.soh ? [row("SOH", `${fx(d.soh, 0)}%`)] : []), row("شحن / تفريغ اليوم", `${fx(d.chgToday, 1)} / ${fx(d.disToday, 1)} kWh`)])).join("") +
      (D.some((d) => d.ccl === 0 && (d.soc || 0) < 100) ? `<div class="icf-warn">الـ BMS أوقف الشحن (حد الشحن = 0 A) قبل الامتلاء — راجع توازن الخلايا.</div>` : ""));
    if (k === "load") return T("🏠 الاستهلاك", `<div class="icf-big"><bdi>${fx(f.load)} kW</bdi>${f.loadA ? ` · <bdi>${fx(f.loadA, 1)} A</bdi>` : ""}</div>` + (many && f.loadA3 ? (() => { const S = [0, 1, 2].map((i) => D.reduce((t, d) => { const A = ampsOf(d); return t + (A.length === 3 ? A[i] || 0 : 0); }, 0)), rA = D.reduce((t, d) => t + (ratedA(d) || 0), 0); return `<div class="icf-dh">مجموع المنزل (كل الإنفرترات)</div><div class="icf-amps">${S.map((a, i) => { const q = rA ? Math.min(100, (a / rA) * 100) : 0; return `<div><span>L${i + 1}</span><bdi><b>${fx(a, 1)}</b> A</bdi><i><u style="width:${q}%;background:${q > 90 ? "#c0392b" : q > 75 ? "#e08a00" : GREEN}"></u></i></div>`; }).join("")}<small>من أصل ${fx(rA, 0)} A لكل فاز${Math.max(...S) > 2.5 * Math.max(1, Math.min(...S)) && Math.max(...S) > 8 ? " — ⚠️ الفازات غير متوازنة" : ""}</small></div>`; })() : "") + D.map((d) => { const A = ampsOf(d), rA = ratedA(d), mx = Math.max(0, ...A.filter((x) => x !== null)), pct = rA ? Math.round((mx / rA) * 100) : null;
      return nm(d) + `<div class="icf-amps">${A.map((a, i) => { const q = rA && a !== null ? Math.min(100, (a / rA) * 100) : 0; return `<div><span>${A.length > 1 ? "L" + (i + 1) : "التيار"}</span><bdi><b>${fx(a, 1)}</b> A</bdi><i><u style="width:${q}%;background:${q > 90 ? "#c0392b" : q > 75 ? "#e08a00" : GREEN}"></u></i></div>`; }).join("")}${rA ? `<small>من أصل ${fx(rA, 0)} A لكل فاز (قدرة الإنفرتر)${pct > 90 ? " — ⚠️ قريب من الحد الأقصى" : ""}</small>` : ""}</div>` + tb([
      ...(d.loadW && d.loadW.length ? [row("القدرة لكل فاز", ph(d.loadW, " W", 0))] : []), row("الجهد", ph(d.loadV, " V")), ...(d.loadHz ? [row("التردد", `${fx(d.loadHz, 2)} Hz`)] : []),
      row("خرج الإنفرتر", ph(d.outW, " W", 0)), ...(d.acA && d.acA.length ? [row("تيار خرج الإنفرتر", ph(d.acA, " A"))] : []), row("استهلاك اليوم", `${fx(d.loadToday, 1)} kWh`)]); }).join("") +
      (D.some((d) => d.loadW && d.loadW.length === 3 && Math.max(...d.loadW) > 3 * Math.max(1, Math.min(...d.loadW)) && Math.max(...d.loadW) > 1500) ? `<div class="icf-warn">الأحمال غير موزعة بالتساوي على الفازات.</div>` : ""));
    if (k === "inv") return T("🟢 الإنفرتر", D.map((d) => nm(d) + tb([
      row("SN", d.sn), row("القدرة الاسمية", `${fx((d.rated || 0) / 1000, 1)} kW`), ...(d.parallel ? [row("التوازي", d.parallel)] : []),
      row("جهد الخرج", ph(d.acV, " V")), row("تردد الخرج", `${fx(d.acHz, 2)} Hz`), row("حرارة AC", `${fx(d.acTemp, 1)} °C`), ...(d.dcTemp !== null && d.dcTemp !== undefined ? [row("حرارة DC", `${fx(d.dcTemp, 1)} °C`)] : []),
      row("البرنامج", `MAIN ${d.main || "—"} · HMI ${d.hmi || "—"}`), row("آخر قراءة", d.ts ? new Date(d.ts * 1000).toLocaleString("en-GB", { hour12: false, timeZone: "Asia/Beirut" }) : "—")])).join(""));
    return "";
  }
  window.icoolFlow = function (el, f) {
    if (!f || !f.ok) { el.innerHTML = `<div class="muted">${(f && f.reason) || "لا توجد بيانات"}</div>`; return; }
    { const ph3 = [0, 0, 0]; let single = 0; for (const d of f.devices || []) { const A = ampsOf(d); if (A.length === 3) A.forEach((a, i) => (ph3[i] += a || 0)); else single += A[0] || 0; } f.loadA = single + Math.max(...ph3); f.loadA3 = ph3.some((x) => x > 0); }
    const R = f.ratedKw || 8, pvMax = nice(R * 1.3), mx = nice(R);
    const pv = f.pv || 0, grid = f.grid || 0, bat = f.bat || 0, load = f.load || 0, gen = f.gen || 0;
    const t = f.ts ? new Date(f.ts * 1000) : new Date();
    const dt = t.toLocaleString("en-US", { timeZone: "Asia/Beirut", month: "2-digit", day: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).replace(",", "");
    const wd = t.toLocaleDateString("en-US", { timeZone: "Asia/Beirut", weekday: "short" });
    const running = !f.stale && (load > 0.01 || pv > 0.01 || Math.abs(bat) > 0.01);
    const led = (lbl, on, col) => `<div class="icf-led"><i style="background:${on ? col : "#2c3a33"};box-shadow:${on ? `0 0 8px ${col}` : "none"}"></i><span>${lbl}</span></div>`;
    el.innerHTML = `<style>
      .icf{font-family:Arial,Helvetica,sans-serif;direction:ltr;max-width:460px;margin:auto}
      .icf-face{background:linear-gradient(#f4f5f3,#dfe2df);border-radius:22px;padding:12px 12px 14px;box-shadow:inset 0 1px 0 #fff,0 2px 6px rgba(0,0,0,.12)}
      .icf-brand{text-align:center;font:800 26px Arial;color:#1f6fd1;letter-spacing:.5px;margin:-2px 0 4px}
      .icf-leds{display:flex;justify-content:space-around;margin:0 6px 8px}
      .icf-led{display:flex;flex-direction:column;align-items:center;gap:3px}.icf-led i{width:13px;height:13px;border-radius:50%;border:2px solid #24443a}.icf-led span{font:700 11px Arial;color:#1f5fae}
      .icf-scr{background:#0d2a52;border-radius:12px;padding:6px}
      .icf svg{width:100%;display:block;background:#e9ece8;border-radius:7px}
      .icf-soc{font:700 15px Arial;fill:${GREEN}}.icf-val{font:700 17px Arial}.icf-u{font:700 8px Arial;fill:#555}.icf-sc{font:12px Arial;fill:#444}
      .icf-hd{font:700 13px Arial;fill:#222}.icf-t{font:700 9px Arial}
      .icf-run{animation:icfm 1s linear infinite}.icf-run.rev{animation-direction:reverse}@keyframes icfm{to{stroke-dashoffset:-10}}
      .icf-g:active{opacity:.6}
      .icf-hint{text-align:center;font:12px Cairo,sans-serif;color:#8795a1;margin-top:6px;direction:rtl}
      .icf-det{direction:rtl;font-family:Cairo,system-ui,sans-serif;margin-top:8px}
      .icf-det:not(:empty){background:#fff;border:1px solid #d6dee7;border-radius:12px;padding:10px 12px}
      .icf-dt{display:flex;justify-content:space-between;align-items:center}.icf-dt b{font-size:15px}.icf-dt button{border:0;background:#f2f4f7;border-radius:8px;padding:2px 9px;cursor:pointer}
      .icf-big{font-size:20px;font-weight:800;margin:4px 0 6px;direction:rtl}.icf-big bdi{direction:ltr;unicode-bidi:isolate}
      .icf-dh{font-size:12px;font-weight:700;color:#0066A7;margin-top:8px}
      .icf-tb{width:100%;border-collapse:collapse;font-size:13px}.icf-tb td{padding:4px 2px;border-bottom:1px solid #eef1f4}.icf-tb td:last-child{text-align:left;direction:ltr;unicode-bidi:isolate}
      .icf-amps{display:grid;gap:6px;margin:6px 0 8px}.icf-amps div{display:grid;grid-template-columns:44px 74px 1fr;align-items:center;gap:6px;font-size:13px}.icf-amps b{font-size:17px}.icf-amps i{height:9px;background:#eef1f4;border-radius:5px;overflow:hidden;display:block}.icf-amps u{display:block;height:100%;border-radius:5px}.icf-amps small{color:#8795a1;font-size:11.5px}
      .icf-warn{background:#fff4e5;color:#8a5300;border-radius:8px;padding:6px 8px;font-size:12.5px;margin-top:8px}
    </style>
    <div class="icf"><div class="icf-face">
      <div class="icf-brand">Deye</div>
      <div class="icf-leds">${led("DC", pv > 0.02, "#45e04f")}${led("AC", running || f.gridOn || f.genOn, "#45e04f")}${led("Normal", !f.stale, "#45e04f")}${led("Alarm", !!f.stale, "#ff3b30")}</div>
      <div class="icf-scr"><svg viewBox="0 0 400 300" role="img" aria-label="System flow">
        <text x="200" y="22" text-anchor="middle" class="icf-hd">${dt}</text><text x="340" y="22" text-anchor="end" class="icf-hd">${wd}</text>
        <g transform="translate(362,17)" fill="#666"><circle r="8"/><circle r="3.5" fill="#e9ece8"/>${[0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<rect x="-2" y="-11" width="4" height="5" transform="rotate(${a})"/>`).join("")}</g>
        ${flow("M126 72 H158 V160 H174", pv > 0.02 ? 1 : 0, pv > 0.02 ? [174, 160, 0] : null)}
        ${flow(grid < -0.02 ? "M226 160 H242 V72 H274" : "M274 72 H242 V160 H226", f.gridOn && Math.abs(grid) > 0.02 ? 1 : 0, f.gridOn && Math.abs(grid) > 0.02 ? (grid < -0.02 ? [274, 72, 0] : [226, 160, 180]) : null)}
        ${f.gridOn ? "" : `<text x="242" y="64" text-anchor="middle" class="icf-t" fill="#c0392b">${f.gridIsGen ? "GEN off" : "Off grid"}</text><path d="M236 106 l12 12 M248 106 l-12 12" stroke="#c0392b" stroke-width="2.2"/>`}
        ${flow(bat < -0.02 ? "M174 176 H158 V262 H126" : "M126 262 H158 V176 H174", Math.abs(bat) > 0.02 ? 1 : 0, Math.abs(bat) > 0.02 ? (bat < -0.02 ? [126, 262, 180] : [174, 176, 0]) : null)}
        ${flow("M226 176 H242 V262 H274", load > 0.01 ? 1 : 0, load > 0.01 ? [274, 262, 0] : null)}
        ${flow("M200 236 V194", f.genOn && gen > 0.02 ? 1 : 0, f.genOn && gen > 0.02 ? [200, 194, -90] : null)}
        <g class="icf-g" data-k="inv" style="cursor:pointer"><circle cx="200" cy="168" r="30" fill="transparent"/><circle cx="200" cy="168" r="24" fill="#e9ece8" stroke="${running ? GREEN : "#999"}" stroke-width="4"/>
          <text x="200" y="175" text-anchor="middle" style="font:700 18px Arial" fill="${running ? GREEN : "#999"}">${running ? "ON" : "OFF"}</text>
          ${(f.devices || []).length > 1 ? `<text x="200" y="134" text-anchor="middle" class="icf-t" fill="#333">×${f.devices.length} parallel</text>` : ""}</g>
        ${gauge("pv", pv, pvMax, { val: fx(pv), on: true })}
        ${gauge("grid", grid, mx, { val: fx(Math.abs(grid)), on: f.gridOn, icon: f.gridIsGen ? "gen" : null })}
        ${gauge("bat", bat, mx, { val: fx(bat), top: (f.soc ?? "—") + "%", on: true })}
        ${gauge("load", load, mx, { val: fx(load), on: true })}
        ${f.loadA ? `<g data-k="load" style="cursor:pointer"><text x="312" y="294" text-anchor="middle" style="font:700 11px Arial" fill="#0066A7">${fx(f.loadA, 1)} A${f.loadA3 ? " max" : ""}</text></g>` : ""}
        <g class="icf-g" data-k="gen" style="cursor:pointer;color:${f.genOn ? INK : "#555"}"><rect x="150" y="232" width="100" height="62" fill="transparent"/>
          <text x="166" y="221" text-anchor="end" class="icf-t" fill="#222">Signal</text><text x="166" y="232" text-anchor="end" class="icf-t" fill="#222">${f.genOn ? "on" : "off"}</text>
          <text x="232" y="220" text-anchor="middle" style="font:700 14px Arial" fill="${f.genOn ? GREEN : "#999"}">${fx(gen)}</text><text x="232" y="230" text-anchor="middle" class="icf-u">KW</text>
          <g transform="translate(198,270)">${IC.gen}</g></g>
      </svg></div></div>
      ${f.stale ? `<div style="text-align:center;color:#c0392b;font:700 12.5px Cairo,sans-serif;margin-top:6px;direction:rtl">⚠️ قيم قديمة — آخر قراءة ${new Date(f.ts * 1000).toLocaleString("en-GB", { hour12: false, timeZone: "Asia/Beirut" })}</div>` : ""}
      <div class="icf-hint">اضغط على أي أيقونة لعرض تفاصيلها</div>
      <div class="icf-det"></div></div>`;
    const det = el.querySelector(".icf-det");
    el.querySelectorAll("[data-k]").forEach((g) => g.addEventListener("click", () => { det.innerHTML = detail(g.dataset.k, f); det.scrollIntoView({ behavior: "smooth", block: "nearest" }); }));
  };
  window.icoolRuntime = function (el, r, opts = {}) {
    if (!r) { el.innerHTML = ""; return; }
    if (!r.ok) { el.innerHTML = `<div class="muted" style="font-size:13px">${r.reason || ""}</div>`; return; }
    const box = (bg, col, html) => `<div style="background:${bg};border-radius:14px;padding:12px 14px;color:${col}">${html}</div>`;
    const foot = `<div style="font-size:11.5px;color:#5b6977;margin-top:6px">طاقة متاحة ${fx(r.usableKwh, 1)} kWh من ${fx(r.capKwh, 1)} kWh (حتى ${r.cutoff}% — Shutdown${r.cutoffSrc === "inverter" ? " من إعدادات البطارية" : ""})${r.genStart ? ` · 🛠️ المولد يشتغل عند ${r.genStart}%${r.genAt ? " (حوالي " + r.genAt + ")" : ""}` : ""}${r.capSuspicious && opts.owner ? " · ⚠️ السعة مأخوذة من إعداد الإنفرتر (200Ah) وقد تكون خطأ — أدخل السعة الحقيقية في ملف النظام" : ""}</div>`;
    if (r.mode === "solar") { el.innerHTML = box("#fff6e5", "#9a5b00", `<b>☀️ الألواح تغطي الاستهلاك الآن</b><div style="font-size:13px">البطارية تُشحن (${r.soc}%).</div>`) + foot; return; }
    const pre = r.mode === "external" ? `<div style="font-size:12px;margin-bottom:4px">النظام الآن على ${r.gridOn && !r.gridIsGen ? "الدولة" : "المولد"} — هذا الحساب إذا انقطعت:</div>` : "";
    if (r.lasts) {
      el.innerHTML = box("#eaf7ef", "#14623b", `${pre}<b style="font-size:16px">✅ البطارية تكفي حتى الصباح</b><div style="font-size:13px;margin-top:4px">حتى تغطي الألواح الاستهلاك حوالي ${r.sunAt} (بعد ${fx(r.hoursToSun, 1)} ساعة) · يلزم ${fx(r.needKwh, 1)} kWh على الاستهلاك المعتاد ${fx(r.avgLoadKw)} kW.</div>`) + foot;
      return;
    }
    if (r.genStart && r.genAt) { el.innerHTML = box("#fff4e5", "#8a4b00", `${pre}<b style="font-size:16px">🛠️ المولد سيشتغل حوالي ${r.genAt}</b>
      <div style="font-size:13px;margin-top:4px">البطارية تصل إلى ${r.genStart}% (نقطة تشغيل المولد) قبل أن تغطي الألواح الاستهلاك حوالي ${r.sunAt}. الفصل عند ${r.cutoff}%.</div>
      <div style="font-size:14px;margin-top:8px">لتأخير تشغيل المولد للصباح: خفّف الاستهلاك إلى <b>${fx(r.targetGenKw ?? r.targetLoadKw)} kW</b> كمعدل (الآن ${fx(r.currentLoadKw)} kW).</div>`) + foot; return; }
    const pct = Math.min(100, Math.round((r.targetLoadKw / Math.max(r.avgLoadKw, r.currentLoadKw, 0.01)) * 100));
    el.innerHTML = box("#fdecea", "#8e2a1e", `${pre}<b style="font-size:16px">⚠️ البطارية تكفي حتى حوالي ${r.cutAt} فقط</b>
      <div style="font-size:13px;margin-top:4px">ستفصل عند ${r.cutoff}% بعد ${fx(r.hoursLeft, 1)} ساعة، والألواح تبدأ تغطي الاستهلاك حوالي ${r.sunAt}.</div>
      <div style="font-size:14px;margin-top:8px">ليصمد النظام حتى الصباح: خفّف الاستهلاك إلى <b>${fx(r.targetLoadKw)} kW</b> كمعدل (المعتاد ${fx(r.avgLoadKw)} kW · الآن ${fx(r.currentLoadKw)} kW)</div>
      <div style="height:10px;background:#f6c9c2;border-radius:6px;margin-top:8px;overflow:hidden"><div style="width:${pct}%;height:100%;background:#1a9b5c"></div></div>
      <div style="font-size:11.5px;margin-top:4px">أطفئ الأحمال الكبيرة: السخان، المكيفات، الغسالة، الفرن الكهربائي، المضخات.</div>`) + foot;
  };
})();
