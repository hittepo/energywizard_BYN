// EnergyWizard Webdashboard - Fas B: Översikt-sidan med riktig data (portad från
// smartdashboard/app.py:s page_overview()). Resten av sidorna byggs i senare steg.
let moneyCurrency = "SEK", moneySymbol = "kr";
const moneyUnit = () => moneySymbol;
let PAGES = [];
let currentPage = null;

// Glas + dygnsfärger på som standard - samma designspråk som ewapp (html[data-glass]/
// html[data-ambient][data-tod]), inte en egen plattare stil. localStorage-nycklarna är
// delade namn med ewapp men EGEN lagring (skild origin) - "0" = avstängt av användaren.
(function applyAmbientTheme() {
  if (typeof window !== "undefined" && window.EWCommon && window.EWCommon.applyAmbientTheme) { window.EWCommon.applyAmbientTheme(document); return; }
  const de = document.documentElement;
  const todOf = (h) => (h >= 5 && h < 10 ? "morning" : h >= 10 && h < 16 ? "day" : h >= 16 && h < 21 ? "evening" : "night");
  let glass = "1", amb = "1";
  try { glass = localStorage.getItem("ew_glass") ?? "1"; amb = localStorage.getItem("ew_ambient") ?? "1"; } catch (e) { /* privat läge etc - kör med standard */ }
  if (glass !== "0") de.setAttribute("data-glass", "1"); else de.removeAttribute("data-glass");
  if (amb !== "0") { de.setAttribute("data-ambient", "1"); de.setAttribute("data-tod", todOf(new Date().getHours())); } else { de.removeAttribute("data-ambient"); de.removeAttribute("data-tod"); }
})();

// #774: pris är alltid två decimaler och valutatecknet, aldrig öre. Anroparen lägger till /kWh.
function fmtKrOre(v) {
  if (v == null || v !== v) return "–";
  return fmt(v, 2, " " + moneyUnit());
}
// aldrig "-0" eller "-0.0": ett litet minus blir 0. Komma på svenska och tjeckiska, punkt på engelska. Raden får inte sluta med en kommentar och måste vara en rad: testerna läser den radvis.
function fmt(v, dec, unit) { if (v == null || v !== v) return "–"; const s = v.toFixed(dec); const t = /^-0(\.0+)?$/.test(s) ? s.slice(1) : s; const lang = (typeof window !== "undefined" && window.I18N && window.I18N.lang) || "sv"; return `${lang === "en" ? t : t.replace(".", ",")}${unit}`; }
// Effekt: under 1 kW i watt. 80 W blir "80 W", aldrig "0,0 kW".
function effekt(w) { if (w == null || w !== w) return "–"; const sign = w < 0 ? "-" : "", a = Math.abs(w); if (a < 1000) { let n = Math.round(a); if (n === 0 && a > 0) n = 1; return `${sign}${n} W`; } return `${sign}${fmt(a / 1000, 1, " kW")}`; }
function pct(v) { if (v == null || v !== v) return "–"; const n = fmt(v, 0, ""); const lang = (typeof window !== "undefined" && window.I18N && window.I18N.lang) || "sv"; return lang === "en" ? `${n}%` : `${n} %`; }

function metricCard(icon, label, value, sub) {
  return `<div class="card"><div class="note">${icon} ${label}</div><h2 style="margin-top:6px">${value}</h2>${sub ? `<div class="note">${sub}</div>` : ""}</div>`;
}

function heatBatteryHtml(hb, compact) {
  if (!hb) return "";
  const icon = hb.status === "Laddar" ? "🔥" : hb.status === "Vilar" ? "💤" : "🧊";
  const cls = hb.status === "Tömmer" ? " tomrer" : "";
  return `
    <div class="heatbatt${compact ? " compact" : ""}${cls}">
      <div class="tank"><div class="fill" style="height:${hb.charge_pct}%"></div></div>
      <div class="info">
        <div><b>${pct(hb.charge_pct)}</b> <span class="note">${icon} ${hb.status}</span></div>
        <div class="note">${hb.water_temp.toFixed(0)}°C (${hb.floor.toFixed(0)}–${hb.ceiling.toFixed(0)}°C)</div>
      </div>
    </div>`;
}

// ---------- Besparing (inspirerat av FTW:s savings-kort, egen implementation) ----------
// Vad samma el hade kostat i ett vanligt hushåll utan styrning (toppar morgon och kväll), minus vad den kostade,
// inklusive moms (smartbox/savings.py). Negativa dagar visas som de är.
const SAVINGS_PERIODS = [["today", "Idag"], ["week", "7 dagar"], ["month", "Månad"], ["all", "Totalt"]];
let savingsPeriod = "week";
try { savingsPeriod = localStorage.getItem("ew_savings_period") || "week"; } catch (e) { /* privat läge */ }


// Sparat sedan EnergyWizard startade, alltid synligt under siffran (samma för alla installationer), med alla poster
const BENEFIT_LABELS = { timing: ["Prisstyrning av köpt el", "mot vanligt hushåll + kvällsladdning (17–21)"],
  solar_self: ["Solel som huset använt", "värderad till fullt köppris (nät, skatt, moms)"],
  solar_sold: ["Såld solel", "intäkt för el som exporterats"],
  spa_eco: ["Spabadets eco-styrning", "sparade kWh vid badtider (inkl. nät, skatt, moms)"],
  neg_export: ["Undviken minusprisexport", "strypt export när spotpriset var negativt"],
  support: ["Uppskattat elstöd", "ersättning för köpt el, betalas ut separat"] };
function benefitRowsHtml(b) {
  const sgn = (v) => (v > 0 ? "+" : v < 0 ? "−" : "");
  const col = (v) => (v >= 0 ? "var(--acc)" : "var(--bad)");
  const rows = b.items.map((it) => `<div style="display:flex;justify-content:space-between;gap:10px;padding:5px 0;border-top:1px solid var(--line)">
    <div><div>${BENEFIT_LABELS[it.key] ? BENEFIT_LABELS[it.key][0] : it.key}</div><div class="note">${BENEFIT_LABELS[it.key] ? BENEFIT_LABELS[it.key][1] : ""}${it.kwh ? " · " + it.kwh.toLocaleString("sv-SE") + " kWh" : ""}</div></div>
    <b style="color:${col(it.kr)};white-space:nowrap;font-variant-numeric:tabular-nums">${sgn(it.kr)}${Math.abs(it.kr).toLocaleString("sv-SE")} ${moneyUnit()}</b></div>`).join("");
  const flex = b.flexible ? `<div class="note" style="margin-top:4px">Varav sol som gick till elbil och spabad: ${b.flexible.kr.toLocaleString("sv-SE")} ${moneyUnit()} (${b.flexible.ev_kwh.toLocaleString("sv-SE")} kWh elbil, ${b.flexible.spa_kwh.toLocaleString("sv-SE")} kWh spabad).</div>` : "";
  return `<div style="margin-top:6px">${rows}</div>${flex}
    <div class="note" style="margin-top:4px">Prisstyrning och eco-styrning är det EnergyWizard styr. Solposterna är vad solcellerna ger, och summan lägger ihop alla poster.</div>
    ${b.support_pending ? `<div class="note" style="margin-top:4px">Spotpriserna saknades för minst en månad med elstöd, och den är inte med i summan.</div>` : ""}`;
}
// Ren fintech-odometer (sifferhjul). Rullar lugnt vid första inladdning (två varv med fördröjning per siffra)
// och mjukt vid periodbyte (Idag / 7 dagar / Månad / Totalt). Respekterar prefers-reduced-motion.
const _odoPrev = {};
function renderOdometer(el, text, key, forceFromZero = false) {
  if (!el || !text) return;
  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const prev = forceFromZero ? null : _odoPrev[key];
  _odoPrev[key] = text;
  if (reduced) { el.textContent = text; return; }
  const firstRoll = !prev;
  const seq = firstRoll ? "01234567890123456789" : "0123456789";
  const digits = seq.split("").map((n) => `<span>${n}</span>`).join("");
  let dIdx = 0;
  const html = [...text].map((ch, idx) => {
    if (ch < "0" || ch > "9") return `<span class="ew-odo-c">${ch === " " ? "&nbsp;" : ch}</span>`;
    const pCh = !firstRoll && prev[idx] >= "0" && prev[idx] <= "9" ? Number(prev[idx]) : 0;
    const to = firstRoll ? (10 + Number(ch)) : Number(ch);
    const delay = firstRoll ? (dIdx++ * 90) : (dIdx++ * 45);
    return `<span class="ew-odo-d"><span class="ew-odo-s" data-to="${to}" style="transform:translateY(-${pCh * 1.15}em);transition-delay:${delay}ms">${digits}</span></span>`;
  }).join("");
  el.innerHTML = `<span class="ew-odo">${html}</span>`;
  void el.offsetHeight;
  el.querySelectorAll(".ew-odo-s").forEach((s) => { s.style.transform = `translateY(-${Number(s.dataset.to) * 1.15}em)`; });
  clearTimeout(el._odoTimer);
  el._odoTimer = setTimeout(() => { if (el.isConnected && el.dataset.val === text) el.textContent = text; }, 1680 + dIdx * (firstRoll ? 90 : 45));
}

function savAvgPillsHtml(b) {
  if (!b || !b.days || b.days < 14 || b.monthly_kr == null) return "";
  const u = moneyUnit();
  const mon = Math.round(b.monthly_kr).toLocaleString("sv-SE");
  const yr = b.yearly_kr != null ? Math.round(b.yearly_kr).toLocaleString("sv-SE") : null;
  const stMon = b.steering_monthly_kr != null ? Math.round(b.steering_monthly_kr).toLocaleString("sv-SE") : null;
  const hasExtra = stMon != null && Math.round(b.steering_monthly_kr) !== Math.round(b.monthly_kr);
  return `<div class="w2-sav-pills" data-noi18n>
    <span class="w2-sav-pill">≈ ${mon} ${u}/mån</span>
    ${yr ? `<span class="w2-sav-pill mut">≈ ${yr} ${u}/år</span>` : ""}
    ${hasExtra ? `<span class="w2-sav-pill mut">varav ≈ ${stMon} ${u}/mån smartstyrning</span>` : ""}
  </div>`;
}

function savingsSinceStart(d) {
  const b = d.benefit, a = d.periods && d.periods.all;
  const sgn = (v) => (v > 0 ? "+" : v < 0 ? "−" : "");
  const col = (v) => (v >= 0 ? "var(--acc)" : "var(--bad)");
  if (b && b.items && b.items.length > 1) {
    const valTxt = `${sgn(b.total_kr)}${Math.abs(Math.round(b.total_kr)).toLocaleString("sv-SE")} ${moneyUnit()}`;
    return `<div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--line)"><span class="note">Total nytta sedan start${b.since ? " (" + b.since + ")" : ""}</span>
      <div style="font-size:1.5rem;font-weight:800;color:${col(b.total_kr)};font-variant-numeric:tabular-nums"><span id="savnum2" data-val="${valTxt}" data-noi18n>${valTxt}</span></div>
      ${savAvgPillsHtml(b)}${benefitRowsHtml(b)}</div>`;
  }
  if (!a || !a.days) return "";
  const valTxt = `${sgn(a.saved_kr)}${Math.abs(Math.round(a.saved_kr)).toLocaleString("sv-SE")} ${moneyUnit()}`;
  return `<div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--line)"><span class="note">Sparat sedan start${a.since ? " (" + a.since + ")" : ""}</span>
    <div style="font-size:1.4rem;font-weight:800;color:${col(a.saved_kr)};font-variant-numeric:tabular-nums"><span id="savnum2" data-val="${valTxt}" data-noi18n>${valTxt}</span></div>
    <div class="note">${a.days} dagar med data${a.pct != null ? ` · ${a.pct > 0 ? "+" : ""}${a.pct.toFixed(0)} % billigare än ett vanligt hushåll` : ""}</div></div>`;
}

function savingsCardHtml(d) {
  const p = d.periods[savingsPeriod] || d.periods.week;
  const b = d.benefit;
  const useBenefitHero = savingsPeriod === "all" && b && b.items && b.items.length > 1;
  const support = p.support_kr ? p.support_kr : 0;
  const shown = useBenefitHero ? b.total_kr : (p.saved_kr + support);
  const pos = shown >= 0;
  const sign = shown > 0 ? "+" : shown < 0 ? "−" : "";
  const kr = `${sign}${Math.abs(Math.round(shown)).toLocaleString("sv-SE")} ${moneyUnit()}`;
  const pct = !useBenefitHero && !support && p.pct != null ? ` <span style="font-size:1rem;font-weight:700;opacity:.8">(${p.pct > 0 ? "+" : ""}${p.pct.toFixed(0)} %)</span>` : "";
  const sub = useBenefitHero
    ? `Total ekonomisk nytta sedan ${b.since || "start"} · ${b.days} dagar med data`
    : (p.days
      ? `${p.kwh.toFixed(0)} kWh köpt för ${p.paid_kr.toFixed(0)} ${moneyUnit()}, mot ${(p.paid_kr + p.saved_kr).toFixed(0)} ${moneyUnit()} utan styrning (inkl. moms)${p.days > 1 ? ` · ${p.days} dagar med data` : ""}`
      : (support ? "" : "Ingen mätdata för perioden än."));
  const hasBenefitSupport = Boolean(b && b.items && b.items.some((it) => it.key === "support"));
  const supportNote = useBenefitHero ? "" : (support
    ? `<div class="note"><span>Varav</span> <span data-noi18n>${Number(p.saved_kr).toFixed(0)} ${moneyUnit()}</span> <span>genom tajmning och</span> <span data-noi18n>${Number(p.support_kr).toFixed(0)} ${moneyUnit()}</span> <span>uppskattat elstöd. Elstödet betalas ut separat och timpriserna för styrningen ändras inte.</span></div>`
    : ((savingsPeriod === "month" || (savingsPeriod === "all" && !hasBenefitSupport)) && d.periods.support_pending ? `<div class="note">Elstödet är inte inräknat än.</div>` : ""));
  const title = useBenefitHero ? "Total ekonomisk nytta" : (support ? "Sparat" : "Sparat genom smart tajmning");
  return `
    <div class="card" id="savingscard">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
        <h2 style="margin:0">💰 ${title}</h2>
        <div class="seg" id="savingsseg">${SAVINGS_PERIODS.map(([k, l]) => `<button data-p="${k}" class="${k === savingsPeriod ? "on" : ""}">${l}</button>`).join("")}</div>
      </div>
      <div style="font-size:2.2rem;font-weight:800;margin-top:10px;color:${pos ? "var(--acc)" : "var(--bad)"};font-variant-numeric:tabular-nums"><span id="savnum" data-val="${kr}" data-noi18n>${kr}</span>${pct}</div>
      ${useBenefitHero ? savAvgPillsHtml(b) : ""}
      <div class="note" style="margin-top:6px">${sub}</div>
      ${supportNote}
      ${useBenefitHero ? benefitRowsHtml(b) : savingsSinceStart(d)}
      <div id="savingsbars" style="height:90px;margin-top:8px"></div>
    </div>`;
}

// Kostnad per dag och besparingsgrafer (costBars, savingsBars) ligger i static/charts.js.

async function mountSavings(slotId, tries = 0) {
  const slot = document.getElementById(slotId);
  if (!slot) return;
  let d;
  try { d = await api("api/savings"); } catch (e) { slot.innerHTML = ""; return; }
  if (!d.ok) { slot.innerHTML = ""; return; }
  const draw = () => {
    slot.innerHTML = savingsCardHtml(d);
    const numEl = slot.querySelector("#savnum");
    if (numEl) renderOdometer(numEl, numEl.dataset.val, slotId);
    const numEl2 = slot.querySelector("#savnum2");
    if (numEl2) renderOdometer(numEl2, numEl2.dataset.val, slotId + "_total");
    const n = savingsPeriod === "today" ? 1 : savingsPeriod === "week" ? 7 : d.days.filter((r) => r.day.startsWith(d.today.slice(0, 7))).length;
    savingsBars("savingsbars", d.days.slice(-Math.max(n, 7)));
    slot.querySelectorAll("#savingsseg button").forEach((b) => b.onclick = () => {
      savingsPeriod = b.dataset.p;
      try { localStorage.setItem("ew_savings_period", savingsPeriod); } catch (e) { /* privat läge */ }
      draw();
    });
  };
  draw();
  const warming = !d.benefit || (d.periods && d.periods.support_pending);
  if (tries < 6 && warming) setTimeout(() => { if (document.getElementById(slotId)) mountSavings(slotId, tries + 1); }, 3000);
  return d;
}

// ---------- Planen framåt i klartext (inspirerat av FTW:s plan brief) ----------
// Beskriver motorns egen plan - elbilens laddpass och värmepumpens grundläge enligt
// elpriset (smartbox/plan_brief.py). Inga nya beslut fattas här.
// Solprognos per dygn (smartbox/solar_days.py): samma timprognos som motorn planerar efter.
function sunDaysHtml(sd) {
  if (!sd || sd.today_kwh == null) return "";
  const f = (v) => v == null ? "–" : (v >= 10 ? v.toFixed(0) : v.toFixed(1).replace(".", ","));
  const tile = (label, v, sub) => `<div class="stat" style="flex:1;min-width:110px;padding:10px 12px">
      <div class="note">${label}</div><div style="font-size:1.25rem;font-weight:700">${f(v)} <span class="note">kWh</span></div>
      ${sub ? `<div class="note">${sub}</div>` : ""}</div>`;
  const today = [sd.today_left_kwh != null ? `${f(sd.today_left_kwh)} kvar` : "", sd.produced_today_kwh != null ? `${f(sd.produced_today_kwh)} hittills` : ""].filter(Boolean).join(" · ");
  return `<div style="margin:0 0 10px"><div class="note" style="margin-bottom:6px">☀️ Solprognos</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">${tile("Idag", sd.today_kwh, today)}${tile("Imorgon", sd.tomorrow_kwh)}${sd.day_after_kwh != null ? tile("I övermorgon", sd.day_after_kwh) : ""}</div></div>`;
}

// ---------- Planklockan (idé från FTW, egen implementation) ----------
// De kommande 24 timmarna som en urtavla: ett streck per kvart, färgat efter priset (grönt billigt, rött dyrt),
// visaren på nu. Ringar innanför: värmepumpen laddar huset, elbilarna laddar, batteriet laddar/laddar ur.
// Under: en remsa för de närmaste 12 timmarna och bilarnas mål. Spot/totalt växlar priset (totalt = inkl.
// moms, nätavgift och skatt, samma som motorn räknar med). Bara visning - inga nya beslut fattas här.
let clockPriceMode = localStorage.getItem("ew_clock_price") || "total";
const CLOCK_COL = { cheap: "#22d3a0", mid: "#38bdf8", dear: "#f87171", heat: "#fb923c", charge: "#22d3a0", discharge: "#fbbf24",
  hold: "#38bdf8", idle: "#94a3b8", standby: "#94a3b8", export: "#d946ef" };   // export = laddar ur och säljer överskottet (egen färg, Anders på Discord)
const CAR_COL = ["#38bdf8", "#a78bfa", "#f472b6", "#22d3a0"];
const kr = (v) => v == null ? "–" : v.toFixed(2).replace(".", ",");
// Legionella: när varmvattnet senast nådde temperaturen (värmepumpssidan)
function legLast(iso) {
  if (!iso) return "Inte uppnådd de senaste 90 dygnen.";
  const t = new Date(iso), days = Math.floor((Date.now() - t.getTime()) / 86400000);
  const when = t.toLocaleString("sv-SE", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
  return days >= 1 ? `Senast uppnådd ${when}, ${days} dygn sedan.` : `Senast uppnådd ${when}.`;
}
const hhmm = (t) => new Date(t).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });

function priceColor(p, lo, hi) {
  if (hi - lo < 1e-6) return CLOCK_COL.mid;
  const x = (p - lo) / (hi - lo);
  return x < 0.33 ? CLOCK_COL.cheap : x < 0.66 ? CLOCK_COL.mid : CLOCK_COL.dear;
}

function planClockHtml(d) {
  if (!d.prices || !d.prices.length) return "";
  const C = 170, now = new Date(d.now), key = clockPriceMode === "spot" ? "spot" : "total";
  const ang = (t) => { const x = new Date(t); return ((x.getHours() + x.getMinutes() / 60) / 24) * 2 * Math.PI - Math.PI / 2; };
  const pt = (a, r) => [C + r * Math.cos(a), C + r * Math.sin(a)];
  const vals = d.prices.map((p) => p[key]), lo = Math.min(...vals), hi = Math.max(...vals);
  let ticks = "";
  d.prices.forEach((p) => {
    const a = ang(p.t), [x1, y1] = pt(a, 122), [x2, y2] = pt(a, 150);
    ticks += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${priceColor(p[key], lo, hi)}" stroke-width="5.2" stroke-linecap="round"><title>${hhmm(p.t)} · ${kr(p[key])} ${moneyUnit()}/kWh</title></line>`;
  });
  const end24 = new Date(now.getTime() + 24 * 3600e3);
  const arc = (start, end, r, col, w, title) => {
    const s = new Date(Math.max(new Date(start), now)), e = new Date(Math.min(new Date(end), end24));
    if (e <= s) return "";
    let a0 = ang(s), a1 = ang(e);
    if (a1 <= a0) a1 += 2 * Math.PI;
    const [x0, y0] = pt(a0, r), [xe, ye] = pt(a1, r), large = a1 - a0 > Math.PI ? 1 : 0;
    return `<path d="M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 ${large} 1 ${xe.toFixed(1)} ${ye.toFixed(1)}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round"><title>${esc(title)}</title></path>`;
  };
  const cars = [...new Set(d.items.filter((i) => i.kind === "ev").map((i) => i.car))];
  const rings = [];
  if (d.items.some((i) => i.kind === "heat")) rings.push({ kind: "heat" });
  cars.forEach((c, k) => rings.push({ kind: "ev", car: c, col: CAR_COL[k % CAR_COL.length] }));
  if (d.items.some((i) => i.kind === "battery")) rings.push({ kind: "battery" });
  let ringSvg = "";
  rings.slice(0, 4).forEach((rg, k) => {
    const r = 106 - k * 15;
    ringSvg += `<circle cx="${C}" cy="${C}" r="${r}" fill="none" stroke="var(--line)" stroke-width="8"/>`;
    d.items.filter((i) => i.kind === rg.kind && (rg.kind !== "ev" || i.car === rg.car)).forEach((i) => {
      if (rg.kind === "heat" && i.mode !== "CHEAP") return;
      const col = rg.kind === "heat" ? CLOCK_COL.heat : rg.kind === "ev" ? rg.col : (CLOCK_COL[i.action] || CLOCK_COL.hold);
      ringSvg += arc(i.start, i.end, r, col, 8, `${i.title} ${i.when}`);
    });
  });
  let labels = "";
  [0, 3, 6, 9, 12, 15, 18, 21].forEach((h) => {
    const a = (h / 24) * 2 * Math.PI - Math.PI / 2, [x, y] = pt(a, 162), big = h % 6 === 0;
    labels += `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="middle" font-size="${big ? 12 : 10}" font-weight="${big ? 700 : 400}" fill="var(--mut)">${String(h).padStart(2, "0")}</text>`;
  });
  const an = ang(now), [hx, hy] = pt(an, 152);
  const cur = d.prices.find((p) => new Date(p.t) <= now && now < new Date(new Date(p.t).getTime() + 15 * 60e3)) || d.prices[0];
  const hand = `<line x1="${(C + 58 * Math.cos(an)).toFixed(1)}" y1="${(C + 58 * Math.sin(an)).toFixed(1)}" x2="${hx.toFixed(1)}" y2="${hy.toFixed(1)}" stroke="var(--txt)" stroke-width="2.5" stroke-linecap="round" opacity=".85"/>
    <circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="5" fill="var(--txt)"/>`;
  const cr = Math.max(30, 106 - Math.min(rings.length, 4) * 15 - 6);
  const center = `<circle cx="${C}" cy="${C}" r="${cr}" fill="var(--bg)"/><circle cx="${C}" cy="${C}" r="${cr}" fill="var(--card2)"/>
    <text x="${C}" y="${C - 2}" text-anchor="middle" font-size="26" font-weight="800" fill="${priceColor(cur[key], lo, hi)}">${kr(cur[key])}</text>
    <text x="${C}" y="${C + 18}" text-anchor="middle" font-size="11" fill="var(--mut)">${moneyUnit()}/kWh ${key === "spot" ? "spot" : "totalt"}</text>`;
  const legend = [["Billigt", CLOCK_COL.cheap], ["Mellan", CLOCK_COL.mid], ["Dyrt", CLOCK_COL.dear]].map(([t, c]) =>
    `<span style="display:inline-flex;align-items:center;gap:5px;margin-right:12px"><span style="width:10px;height:10px;border-radius:3px;background:${c}"></span>${t}</span>`).join("")
    + rings.slice(0, 4).map((rg) => {
      const [t, c] = rg.kind === "heat" ? ["Värmepumpen laddar huset", CLOCK_COL.heat] : rg.kind === "ev" ? [`${rg.car.charAt(0).toUpperCase() + rg.car.slice(1)} laddar`, rg.col]
        : ["Batteriet", CLOCK_COL.charge];
      return `<span style="display:inline-flex;align-items:center;gap:5px;margin-right:12px"><span style="width:14px;height:4px;border-radius:2px;background:${c}"></span>${t}</span>`;
    }).join("")
    + [["discharge", "Laddar ur (eget bruk)"], ["export", "Laddar ur och säljer"], ["standby", "Standby"]].filter(([a]) => d.items.some((i) => i.kind === "battery" && i.action === a))
      .map(([a, t]) => `<span style="display:inline-flex;align-items:center;gap:5px;margin-right:12px"><span style="width:14px;height:4px;border-radius:2px;background:${CLOCK_COL[a]}"></span>${t}</span>`).join("");
  const svg = `<svg viewBox="0 0 340 340" style="width:100%;max-width:340px;height:auto;display:block;margin:0 auto" role="img" aria-label="Planklocka: de kommande 24 timmarna">${labels}${ticks}${ringSvg}${hand}${center}</svg>`;
  return `<div class="planclock" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:16px;align-items:center;margin:4px 0 14px">
      <div>${svg}<div class="note" style="text-align:center;margin-top:6px">${legend}</div>
        <div style="display:flex;justify-content:center;gap:6px;margin-top:8px">
          <button class="icobtn" data-clockprice="total"${key === "total" ? ` style="border-color:var(--acc);color:var(--acc)"` : ""}>Totalt pris</button>
          <button class="icobtn" data-clockprice="spot"${key === "spot" ? ` style="border-color:var(--acc);color:var(--acc)"` : ""}>Spotpris</button></div></div>
      <div>${planStripHtml(d, now)}</div>
    </div>`;
}

// Remsan: de närmaste 12 timmarna, en rad per sak som planeras, med rutor "Ladda 01:00–03:45".
// Batteriraden i planklockan: "Laddar ur till 09:45 · 80→35 % · 8,6 kWh · toppris 4,31 kr" (önskemål från HannesB).
const BAT_VERB = { charge: "Laddar", discharge: "Laddar ur", export: "Laddar ur och säljer", hold: "Sparas", idle: "Vilar", standby: "Standby" };
function batteryLaneText(i, now) {
  const on = new Date(i.start) <= now;
  const verb = BAT_VERB[i.action] || "Batteri";
  const parts = on ? [`${verb} till ${hhmm(new Date(i.end))}`] : [verb, i.when];
  if (i.soc_from != null && i.soc_to != null && i.soc_from !== i.soc_to) parts.push(`${i.soc_from}→${i.soc_to} %`);
  else if (i.soc_to != null) parts.push(`${i.soc_to} %`);
  if (i.kwh) parts.push(`${String(i.kwh).replace(".", ",")} kWh`);
  if (i.price_peak != null) parts.push(`${i.action === "discharge" || i.action === "export" ? "toppris" : "lägsta pris"} ${i.price_peak.toFixed(2).replace(".", ",")} ${moneyUnit()}`);
  return parts.map((p) => `<span>${esc(p)}</span>`).join(" · ");   // en textnod per del, så att översättningen hittar dem
}

function planStripHtml(d, now) {
  const end = new Date(now.getTime() + 12 * 3600e3), span = end - now;
  const pos = (t) => Math.max(0, Math.min(100, ((new Date(t) - now) / span) * 100));
  const cars = [...new Set(d.items.filter((i) => i.kind === "ev").map((i) => i.car))];
  const lanes = [];
  if (d.items.some((i) => i.kind === "heat")) lanes.push(["🌡️", "Värmepump", (i) => i.kind === "heat" && i.mode === "CHEAP", () => CLOCK_COL.heat]);
  cars.forEach((c, k) => lanes.push(["🚗", c.charAt(0).toUpperCase() + c.slice(1), (i) => i.kind === "ev" && i.car === c, () => CAR_COL[k % CAR_COL.length]]));
  if (d.items.some((i) => i.kind === "battery")) lanes.push(["🔋", "Batteri", (i) => i.kind === "battery", (i) => CLOCK_COL[i.action] || CLOCK_COL.hold]);
  const rows = lanes.map(([ico, name, match, col]) => {
    const segs = d.items.filter(match).filter((i) => new Date(i.end) > now && new Date(i.start) < end).map((i) => {
      const l = pos(i.start), w = Math.max(1.5, pos(i.end) - l);
      return `<div title="${esc(i.title + " " + i.when)}" style="position:absolute;left:${l}%;width:${w}%;top:0;bottom:0;border-radius:6px;background:${col(i)};opacity:.85"></div>`;
    }).join("");
    const next = d.items.filter(match).find((i) => new Date(i.end) > now);
    const txt = next ? (next.kind === "battery" ? batteryLaneText(next, now) : `${esc(next.title.replace(/^\S+\s/, ""))} · ${esc(next.when)}`) : "Inget planerat";
    return `<div style="margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:8px;font-size:.92rem">
        <span style="white-space:nowrap"><b>${ico} ${esc(name)}</b></span><span class="note" style="text-align:right;min-width:0">${txt}</span></div>
      <div style="position:relative;height:14px;margin-top:5px;border-radius:7px;background:var(--line)">${segs}</div></div>`;
  }).join("");
  const ticks = [0, 3, 6, 9, 12].map((h) => {
    const t = new Date(now.getTime() + h * 3600e3);
    return `<span style="position:absolute;left:${(h / 12) * 100}%;transform:translateX(${h === 0 ? "0" : h === 12 ? "-100%" : "-50%"})">${h === 0 ? "nu" : hhmm(t)}</span>`;
  }).join("");
  const goals = (d.car_goals || []).map((g) => {
    const day = new Date(g.at).toDateString() === now.toDateString() ? "" : goalDay(g.at) + " ";
    const off = g.plugged === false;
    return `<div class="stat" style="padding:8px 12px;flex:1;min-width:140px${off ? ";opacity:.6" : ""}"><div class="note">🚗 ${esc(g.car.charAt(0).toUpperCase() + g.car.slice(1))}${off ? " · 🔌 inte ansluten" : ""}</div>
      <div style="font-weight:700">${off ? `Mål ${g.soc != null ? g.soc + " % " : ""}${day}${hhmm(g.at)}` : `${g.soc != null ? g.soc + " % " : ""}klar ${day}${hhmm(g.at)}`}</div>
      ${off ? `<div class="note">Laddar när kabeln sätts i</div>` : ""}</div>`;
  }).join("");
  return `<div class="note" style="margin-bottom:8px">De närmaste 12 timmarna</div>${rows || `<div class="note">Inget planerat.</div>`}
    <div class="note" style="position:relative;height:16px;font-size:.75rem">${ticks}</div>
    ${goals ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">${goals}</div>` : ""}`;
}

function decisionHeadlineHtml(text) {
  const source = String(text || "");
  const at = source.indexOf(": ");
  if (at < 0) return esc(source);
  return `<span>${esc(source.slice(0, at + 1))}</span> <span>${esc(source.slice(at + 2))}</span>`;
}

function planCardHtml(d) {
  // Tid och text sida vid sida när det får plats, annars tiden ovanför (förut bröts texten i en smal kolumn).
  const row = (i, hidden) => `
    <div class="planrow"${hidden ? " hidden" : ""} style="display:flex;flex-wrap:wrap;column-gap:14px;row-gap:2px;padding:9px 0;border-top:1px solid var(--line)${i.active ? ";font-weight:600" : ""}">
      <div style="flex:0 0 auto;min-width:150px;white-space:nowrap;font-variant-numeric:tabular-nums">${i.active ? `<span class="badge on" style="margin-right:6px">Nu</span>` : ""}${esc(i.when)}</div>
      <div style="flex:1 1 240px;min-width:0"><div>${esc(i.title)}</div><div class="note">${String(i.detail || "").split(" · ").map(part => `<span>${esc(part)}</span>`).join(" · ")}</div></div>
    </div>`;
  const SHOW = 4;
  const rows = d.items.slice(0, 12).map((i, k) => row(i, k >= SHOW)).join("")
    + (d.items.length > SHOW ? `<button class="icobtn" style="margin-top:8px" onclick="this.parentElement.querySelectorAll('.planrow[hidden]').forEach(r=>r.hidden=false);this.remove()">Visa alla (${Math.min(d.items.length, 12)})</button>` : "");
  return `
    <div class="card">
      <h2>🗓️ Planen framåt</h2>
      <div style="font-size:1.02rem;margin:4px 0 10px">${(d.headline_parts || [d.headline]).map(part => `<span>${esc(part)}</span>`).join("")}</div>
      ${window.EWPlanView ? `<div class="ewpcslot" style="margin:6px 0 14px"></div>` : planClockHtml(d)}
      ${sunDaysHtml(d.solar_days)}
      ${rows || ""}
      ${d.items.length ? `<div class="note" style="margin-top:8px">${esc(d.note)}</div>` : ""}
    </div>`;
}

async function mountPlan(slotId) {
  const slot = document.getElementById(slotId);
  if (!slot) return;
  try {
    const d = await api("api/plan");
    slot.innerHTML = d.ok ? planCardHtml(d) : "";
    const pcs = slot.querySelector(".ewpcslot");
    if (pcs) api("api/planclock").then((pc) => { if (pc && pc.ok) EWPlanView.mount(pcs, pc, { lang: (window.I18N && I18N.lang) || "sv", unit: moneyUnit() }); }).catch(() => {});
    slot.querySelectorAll("[data-clockprice]").forEach((b) => b.onclick = () => {
      clockPriceMode = b.dataset.clockprice; localStorage.setItem("ew_clock_price", clockPriceMode); mountPlan(slotId);
    });
  } catch (e) { slot.innerHTML = ""; }
}

// ---------- Just nu: levande energiflöde (bara det huset har) ----------
// Huset i mitten, källor till vänster (sol, nät, batteri), förbrukare till höger. Prickarnas fart
// följer effekten, riktningen visar köp/sälj. Inaktivt tonas ned. Klick öppnar enhetens sida.
const FLOW_COL = { sol: "#fbbf24", nat: "#38bdf8", natut: "#22d3a0", batteri: "#0e7490", varmepump: "#fb923c", varmvatten: "#60a5fa", spabad: "#a78bfa", ev: "#22d3a0" };
const reduceMotion = () => { try { return matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; } };
let flowTimer = null;

function batteryUpcomingHtml(items) {
  return (items || []).map((item) => {
    const dates = new Intl.DateTimeFormat(({sv:"sv-SE", en:"en-GB", cs:"cs-CZ"})[window.I18N?.lang] || "sv-SE", {
      timeZone: "Europe/Stockholm", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    const start = new Date(item.start), end = new Date(item.end);
    if (!Number.isFinite(+start) || !Number.isFinite(+end) || end <= start) return "";
    return `<div class="note"><span>${item.active ? "Pågår enligt planen" : "Nästa planerade pass"}</span> · <span>${esc(item.title)}</span> · <span data-noi18n>${esc(dates.formatRange(start, end))}</span></div>`;
  }).join("");
}

async function mountFlow(slotId) {
  let drawing = false;
  const draw = async () => {
    if (drawing) return;
    const slot = document.getElementById(slotId);
    if (!slot) { clearInterval(flowTimer); return; }
    drawing = true;
    let d; try { d = await api("api/flow"); } catch (e) { return; } finally { drawing = false; }
    if (document.getElementById(slotId) !== slot) return;
    if (!d.ok) return;
    const batteryUpcoming = batteryUpcomingHtml(d.battery_plan);
    const whyRows = d.nodes.filter((n) => d.why[n.key] || (n.key === "batteri" && batteryUpcoming)).map((n) => {
      const named = window.EWLiveFlow && EWLiveFlow.name ? EWLiveFlow.name(n) : n.label;
      const own = window.EWLiveFlow && EWLiveFlow.fixed && EWLiveFlow.fixed(n);
      return `<div style="display:flex;gap:10px;align-items:baseline;padding-top:8px;border-top:1px solid var(--line)"><span>${esc(n.icon)}</span><div><b${own ? "" : " data-noi18n"}>${esc(named)}</b> <span class="note" style="font-size:.9rem">${esc(d.why[n.key] || "")}</span>${n.key === "batteri" ? batteryUpcoming : ""}</div></div>`;
    }).join("");
    // #166: batterisensorn verkar ha omvänt tecken (huset räknas negativt) - föreslå att vända det
    const bs = d.battery_sign, kw = (w) => (w / 1000).toFixed(1).replace(".", ",");
    const parts = bs ? `Sol ${kw(bs.pv_w)} + nät ${kw(bs.net_w)}${bs.battery_w != null ? ` − batteri ${kw(bs.battery_w)}` : ""} = ${kw(bs.house_w)} kW.` : "";
    const signBox = !bs ? "" : `<div class="note" style="margin-top:10px;padding:10px 12px;border:1px solid var(--warn);border-radius:12px;line-height:1.45">
        ${bs.battery_implausible ? `⚠️ Batteriets effekt visar ${kw(bs.battery_w)} kW, vilket är orimligt för ett husbatteri. Troligen har fel givare valts (t.ex. energi i kWh eller växelriktarens totala effekt), så den räknas inte in i husets förbrukning. Välj batteriets <b>effekt</b> (W eller kW, + när det laddar) under Inställningar → Skanna mitt Home Assistant.`
        : `⚠️ Husets förbrukning blir ${kw(bs.house_w)} kW, vilket inte går, så den visas som 0. ${parts}`}
        ${bs.battery_implausible ? "" : bs.flip_ok ? ` Batteriets effekt verkar ha omvänt tecken: vänt blir huset ${kw(bs.house_w_flipped)} kW.
          ${bs.locked ? "Tecknet är låst i house_config.yaml (battery.power_invert) - ändra det där." : `<br><button class="icobtn" id="batinv" style="margin-top:8px">Vänd tecknet på batteriets effekt</button>`}`
        : ` Någon av givarna visar fel: kontrollera att nätets effekt är + när du köper och − när du säljer, att solcellerna visar produktionen${bs.battery_w != null ? " och att batteriet är + när det laddar" : ""}, och att enheten (W eller kW) stämmer.`}</div>`;
    const stamp = slot.querySelector(".flow-time");
    if (stamp.textContent !== (d.ts || "")) stamp.textContent = d.ts || "";
    if (window.EWLiveFlow) EWLiveFlow.update(slot.querySelector(".flow-graphic"), d, {
      compact: (() => { try { return matchMedia("(max-width: 560px)").matches; } catch (e) { return false; } })(),   // smal skärm: kompakta rutor, annars blir texten för liten
      attrs: (n) => `class="fnode${n.active ? " on" : ""}" data-page="${n.page}"`,
      hubAttrs: 'class="fnode on" data-page="oversikt"',
    });
    const notes = slot.querySelector(".flow-notes");
    const notesHtml = `${signBox}${whyRows ? `<div style="display:grid;gap:8px;margin-top:6px">${whyRows}</div>` : ""}`;
    if (notes._flowHtml !== notesHtml) { notes.innerHTML = notesHtml; notes._flowHtml = notesHtml; }
    const bi = slot.querySelector("#batinv");
    if (bi) bi.onclick = async () => { try { await postJSON("api/battery-invert", {}); toast("Tecknet är vänt - syns i bilden inom en minut"); } catch (e) { toast(e.message); } };
    slot.querySelectorAll(".fnode[data-page]").forEach((g) => { g.onclick = () => { const pg = g.dataset.page; if (pg && pg !== "oversikt" && PAGES.some((p) => p.id === pg)) openPage(pg); }; });
  };
  clearInterval(flowTimer);
  await draw();
  flowTimer = setInterval(() => { if (currentPage === "oversikt") draw(); else clearInterval(flowTimer); }, 15000);
}

// ---------- Dygnet timme för timme: uppmätt bakåt, planerat framåt ----------
function timelineChart(elId, d) {
  const el = document.getElementById(elId);
  if (!el || !d || !d.hours.length) return;
  const chart = echarts.init(el, null, { renderer: "svg" });
  const css = getComputedStyle(document.documentElement), mut = "#93a0b8";
  const labels = d.hours.map((h) => h.slice(11, 13));
  const nowIdx = d.hours.indexOf(d.now);
  const lanes = d.lanes, n = labels.length;
  const laneData = [];
  // En cell med tillsatsmarkering (#587) ritas även om kompressorn stod still den timmen.
  lanes.forEach((ln, li) => ln.values.forEach((v, i) => {
    const mark = ln.marks && ln.marks[i];
    if ((v != null && v > 0.02) || mark) laneData.push([i, li, v || 0, d.future[i] ? 1 : 0]);
  }));
  // Markeringar på x-axeln anges som timmens plats i listan. Etiketterna är bara timmen ("07") och finns en gång per dygn,
  // och ECharts översätter en etikett till dess sista förekomst, alltså fel dygn.
  const futArea = nowIdx >= 0 ? [[{ xAxis: nowIdx, itemStyle: { color: "rgba(148,163,184,.08)" } }, { xAxis: n - 1 }]] : [];
  // Batteriets laddnivå (#750) bara när den är känd; då växer högermarginalen för %-axeln längst till höger.
  const soc = d.soc && [...(d.soc.measured || []), ...(d.soc.plan || [])].some((v) => v != null) ? d.soc : null;
  // Mobil: smalare etikettkolumn, färre klockslag och axelnamnen i förklaringen (förut överlappade allt)
  const narrow = el.clientWidth < 560, L = narrow ? 70 : 120, R = (narrow ? 30 : 52) + (soc ? (narrow ? 30 : 40) : 0);
  const short = (t) => (narrow && t.length > 9 ? t.split(" ")[0].slice(0, 9) : t);
  const step = Math.max(1, Math.ceil(n / Math.max(4, Math.floor((el.clientWidth - L - R) / 34))));
  chart.setOption({
    axisPointer: { link: [{ xAxisIndex: "all" }] },
    // Fyra förklaringsposter på mobil radbryts; ge dem plats så de inte lägger sig över grafen.
    grid: [{ left: L, right: R, top: soc && narrow ? 52 : 30, height: "36%" }, { left: L, right: R, top: "52%", bottom: 34 }],
    legend: { data: soc ? ["Elpris", "Sol", "Batteri %", "Batteri plan %"] : ["Elpris", "Sol"], top: 0, left: narrow ? "center" : L, itemWidth: 14, itemHeight: 8, textStyle: { color: mut, fontSize: narrow ? 11 : 12 },
              formatter: (nm) => (nm === "Elpris" ? `Elpris ${moneyUnit()}/kWh` : nm === "Sol" ? "Sol kW" : nm) },
    xAxis: [
      { type: "category", data: labels, gridIndex: 0, axisLabel: { show: false }, axisTick: { show: false }, axisLine: { lineStyle: { color: mut } } },
      { type: "category", data: labels, gridIndex: 1, axisLabel: { color: mut, interval: step - 1, fontSize: narrow ? 10 : 12 }, axisTick: { interval: step - 1 }, axisLine: { lineStyle: { color: mut } } },
    ],
    yAxis: [
      { type: "value", gridIndex: 0, position: "left", axisLabel: { color: mut, fontSize: narrow ? 10 : 12 }, splitLine: { lineStyle: { color: "rgba(148,163,184,.12)" } } },
      { type: "value", gridIndex: 0, position: "right", axisLabel: { color: mut, fontSize: narrow ? 10 : 12 }, splitLine: { show: false } },
      // Laddnivå 0-100 % på egen axel utanför solaxeln; bara 0/50/100 så det inte blir trångt.
      ...(soc ? [{ type: "value", gridIndex: 0, position: "right", offset: narrow ? 26 : 38, min: 0, max: 100, interval: 50,
                   axisLabel: { color: "#22c55e", fontSize: narrow ? 10 : 12, formatter: "{value} %" }, splitLine: { show: false } }] : []),
      { type: "category", gridIndex: 1, data: lanes.map((l) => short(l.label)), inverse: true, axisLabel: { color: css.getPropertyValue("--txt").trim() || "#fff", fontWeight: 600, fontSize: narrow ? 11 : 12 }, axisLine: { show: false }, axisTick: { show: false } },
    ],
    tooltip: {
      trigger: "axis",
      formatter: (ps) => {
        // Banornas serie (custom) har bara celler med värde > 0.02, så dess dataIndex är en plats i laneData och inte
        // timmen - över banorna blev tooltipen fel timme. Där ligger timmens index i value[0].
        const p0 = ps.find((x) => x.seriesType !== "custom") || ps[0];
        const i = p0.seriesType === "custom" && Array.isArray(p0.value) ? p0.value[0] : p0.dataIndex, h = d.hours[i];
        const head = `<b>${h.slice(11, 16)}${d.future[i] ? " · planerat" : ""}</b>`;
        const pr = d.price[i] != null ? `Elpris ${d.price[i].toFixed(2)} ${moneyUnit()}/kWh` : "";
        const sol = d.solar_kw[i] != null ? `Sol ${d.solar_kw[i].toFixed(1)} kW${d.future[i] ? " (prognos)" : ""}` : "";
        const socM = soc ? (soc.measured || [])[i] : null, socP = soc ? (soc.plan || [])[i] : null;
        const socTxt = !d.future[i] && socM != null ? `Batteri ${Math.round(socM)} %`
                     : socP != null ? `Batteri ${Math.round(socP)} % (plan)` : "";
        return [head, pr, sol, socTxt, ...lanes.map((l) => `${esc(l.label)}: ${esc(l.text[i] || "–")}`)].filter(Boolean).join("<br>");
      },
    },
    series: [
      { name: "Sol", type: "bar", color: "#fbbf24", xAxisIndex: 0, yAxisIndex: 1, data: d.solar_kw.map((v, i) => ({ value: v, itemStyle: { color: "#fbbf24", opacity: d.future[i] ? 0.35 : 0.75 } })), barWidth: "70%" },
      { name: "Elpris", type: "line", color: "#38bdf8", step: "middle", xAxisIndex: 0, yAxisIndex: 0, data: d.price, symbol: "none", lineStyle: { color: "#38bdf8", width: 2 },
        markLine: nowIdx >= 0 ? { symbol: "none", label: { formatter: "nu", color: mut, position: "insideStartTop" }, lineStyle: { color: mut, type: "dashed" }, data: [{ xAxis: nowIdx }] } : undefined,
        markArea: { silent: true, data: futArea } },
      // Uppmätt heldraget bakåt, plan streckad framåt; de möts vid "nu" (förankringen görs i timeline.py).
      ...(soc ? [
        { name: "Batteri %", type: "line", color: "#22c55e", xAxisIndex: 0, yAxisIndex: 2, data: soc.measured, symbol: "none", lineStyle: { color: "#22c55e", width: 2 } },
        { name: "Batteri plan %", type: "line", color: "#22c55e", xAxisIndex: 0, yAxisIndex: 2, data: soc.plan, symbol: "none", lineStyle: { color: "#22c55e", width: 2, type: "dashed" } },
      ] : []),
      { type: "custom", xAxisIndex: 1, yAxisIndex: soc ? 3 : 2, data: laneData, renderItem: (params, api) => {
          const i = api.value(0), li = api.value(1), v = api.value(2), fut = api.value(3);
          const p0 = api.coord([i, li]), bw = api.size([1, 0])[0], bh = api.size([0, 1])[1] * 0.62;
          const color = lanes[li].color;
          const gap = bw > 8 ? 1 : 0.25;
          const cell = { type: "rect", shape: { x: p0[0] - bw / 2 + gap, y: p0[1] - bh / 2, width: Math.max(1, bw - 2 * gap), height: bh, r: bw > 8 ? 4 : 1 },
                   style: { fill: color, opacity: (fut ? 0.12 : 0.2) + v * (fut ? 0.45 : 0.8), stroke: fut ? color : null, lineDash: fut ? [3, 3] : null, lineWidth: fut ? 1 : 0 } };
          // Tillsats steg 1/2 (#587): mörk bricka med steget, röd när steg 2 gick (det dyra).
          // För smala celler (mobil, många timmar) får en prick i stället - texten finns i tooltipen.
          const mark = lanes[li].marks && lanes[li].marks[i];
          if (!mark) return cell;
          const badge = mark.includes("2") ? "#991b1b" : mark.includes("HGW") && !mark.includes("1") ? "#0e7490" : "#92400e";
          if (bw < 12) return { type: "group", children: [cell,
            { type: "circle", shape: { cx: p0[0], cy: p0[1], r: 2.5 }, style: { fill: badge, stroke: "#fff", lineWidth: 0.75 } }] };
          const bw2 = Math.min(bw - 2, mark.length * 7 + 7);
          return { type: "group", children: [cell,
            { type: "rect", shape: { x: p0[0] - bw2 / 2, y: p0[1] - 6, width: bw2, height: 12, r: 3 }, style: { fill: badge } },
            { type: "text", style: { x: p0[0], y: p0[1], text: mark, fill: "#fff", font: "bold 9px sans-serif", textAlign: "center", textVerticalAlign: "middle" } }] };
        } },
    ],
  });
  new ResizeObserver(() => chart.resize()).observe(el);
}

async function mountTimeline(slotId) {
  const slot = document.getElementById(slotId);
  if (!slot) return;
  let d; try { d = await api("api/timeline"); } catch (e) { slot.innerHTML = ""; return; }
  if (!d.ok) { slot.innerHTML = ""; return; }
  slot.innerHTML = `<div class="card"><h2>🕒 Dygnet timme för timme</h2><div class="note">Till vänster om strecket: det som hände (uppmätt). Till höger: det som är planerat. Starkare färg = mer.</div><div id="timelinechart" style="height:${260 + d.lanes.length * 34}px;margin-top:10px"></div></div>`;
  timelineChart("timelinechart", d);
}

function rightNowCard() {
  return `<div id="flowslot" class="card" style="margin-bottom:16px">
    <div style="display:flex;justify-content:space-between;align-items:baseline"><h2 style="margin:0">⚡ Just nu</h2><span class="note flow-time"></span></div>
    <div class="flow-graphic"></div>
    <div class="flow-notes"></div>
  </div>`;
}

async function renderOversikt() {
  const main = document.getElementById("main");
  main.innerHTML = `<div class="placeholder">Laddar…</div>`;
  const d = await api("api/overview");
  if (!d.ok) {
    // "Ingen data i sensor_log än" = smartbox har inget house_config ännu, oftast en
    // helt ny installation - en bar felrad ger ingen ledtråd om vad man ska göra.
    main.innerHTML = `<div class="card" style="margin-bottom:16px">
      <div style="font-size:1.1rem;font-weight:700">👋 Välkommen till EnergyWizard!</div>
      <div class="note" style="margin-top:6px">${d.error || "Ingen data än"} - troligen en ny installation. Gå till
        <b>Inställningar</b> och kör entitetsväljaren för att hitta din värmepump, bilar, solceller m.m. i Home
        Assistant. Kryssa i det du har och tryck <b>Spara och starta</b> (eller ladda ner filen som din
        <code>house_config.yaml</code> och starta om smartbox, om du skrivit din config själv).</div>
      <button class="icobtn" id="gotosettings" style="margin-top:10px">Gå till Inställningar</button>
    </div>`;
    document.getElementById("gotosettings").onclick = () => openPage("installningar");
    return;
  }
  const emoji = d.mode === "CHEAP" ? "🟢" : d.mode === "EXPENSIVE" ? "🔴" : "⏸️";
  const netLabel = d.net_power_w != null && d.net_power_w < 0 ? "☀️ Netto (Säljer!)" : "🔌 Netto (Köper)";
  // #180: bara för den som har en effekttariff (egna tider) eller tidstariff inställd - inte standardtiderna
  const tariffRow = d.high_load_source === "egen" ? `⚡ Aktuell effekttariff: ${d.is_high_load ? "🔴 Höglast" : "🟢 Baslast"}`
    : d.high_load_source === "tidstariff" ? `⚡ Tidstariff just nu: ${d.is_high_load ? "🔴 Höglast" : "🟢 Låglast"}` : "";
  main.innerHTML = `
    <div id="shadowslot"></div>
    <div id="alertslot"></div>
    <div id="updslot"></div>
    <div id="androidpromoslot"></div>
    <div id="meterslot"></div>
    <div id="indoorslot"></div>
    <div id="plannerslot"></div>
    ${(d.ftw_problems || []).map((s) => `<div class="card" style="margin-bottom:16px;border-color:var(--warn,#f59e0b)">
      <b>⚠️ Växelriktaren svarar inte (FTW-drivrutinen ${esc(s.driver)}, ${esc(s.host || "")}:${esc(String(s.port || ""))})</b>
      <div class="note" style="margin-top:6px;line-height:1.5">Därför saknas sol och batteri på Översikt, Solceller och Historik. Fel: ${esc(s.error || "inget svar")}.<br>
      Kontrollera IP-adress och port i Inställningar → Skanna mitt Home Assistant (FTW-drivrutin), och att växelriktarens lokala gränssnitt är påslaget
      (Fronius: <i>Solar API</i> för port 80 eller <i>Modbus TCP</i> för port 502 i växelriktarens webbsida). Får du data i Home Assistant redan kan du i stället välja de entiteterna och ingen FTW-drivrutin.</div></div>`).join("")}
    <div class="card" style="margin-bottom:16px">
      <div class="dhead" style="font-size:1.15rem;font-weight:700">${emoji} ${decisionHeadlineHtml(d.decision)}</div>
      <div class="note heat-pump-readings">
        💸 <span><b>Spotpris</b> ${fmt(d.price, 2, " " + moneyUnit() + "/kWh")}</span>
        · <span><b>Totalt pris</b> ${fmt(d.total_purchase_price, 2, " " + moneyUnit() + "/kWh")}</span>
        · <span>🌡️ <span>Inne</span> ${fmt(d.indoor_temp, 1, "°C")} (<span>mål</span> ${fmt(d.indoor_target, 1, "")})</span>
        · <span>🌳 <span>Ute</span> ${fmt(d.outdoor_temp, 1, "°C")}</span>
      </div>
    </div>
    ${rightNowCard()}
    <div id="planslot" style="margin-bottom:16px"></div>
    <div id="savingsslot" style="margin-bottom:16px"></div>
    ${tariffRow ? `<div class="card" style="margin-bottom:16px"><span class="note">${tariffRow}</span></div>` : ""}
    <details class="ov-details">
      <summary>Detaljer</summary>
      <div class="grid" style="margin-bottom:16px">
      ${d.price != null ? metricCard("⚡", "Elpris just nu", fmtKrOre(d.price) + "/kWh") : ""}
      ${d.indoor_temp != null ? metricCard("🌡️", "Inne", fmt(d.indoor_temp, 1, "°C"), `Mål ${fmt(d.indoor_target, 1, "°C")}${d.indoor_humidity != null ? " · 💧 " + pct(d.indoor_humidity) : ""}`) : ""}
      ${d.outdoor_temp != null ? metricCard("🌲", "Ute (Pump)", fmt(d.outdoor_temp, 1, "°C")) : ""}
      ${d.net_power_w != null ? metricCard(d.net_power_w < 0 ? "☀️" : "🔌", d.net_power_w < 0 ? "Netto (Säljer!)" : "Netto (Köper)", effekt(d.net_power_w)) : ""}
      ${d.pv_power_w != null ? metricCard("☀️", "PV-effekt", effekt(d.pv_power_w)) : ""}
      ${d.water_temp != null ? metricCard("🛁", "Varmvatten", fmt(d.water_temp, 1, "°C")) : ""}
      ${d.ev_power_kw != null ? metricCard("🚗", "EV Laddning", effekt(d.ev_power_kw * 1000)) : ""}
      ${d.heat_battery ? `<div class="card"><div class="note">🔋 Värmebatteri</div><div style="margin-top:8px">${heatBatteryHtml(d.heat_battery, true)}</div></div>` : ""}
      </div>
    </details>
    <div id="timelineslot"></div>
    <div class="note" style="margin-top:10px">Senast mätt: ${esc(String(d.sthlm_time || "").slice(0, 16))}</div>`;
  mountFlow("flowslot");
  mountSavings("savingsslot");
  mountPlan("planslot");
  const fillBanner = (id, html) => {                     // platsen finns från början, så sidan inte hoppar och rubriken inte begravs
    const slot = document.getElementById(id);
    if (!slot || !slot.isConnected || slot.dataset.filled || !html) return false;
    slot.dataset.filled = "1";
    slot.innerHTML = html;
    return true;
  };
  api("api/control-alerts").then((r) => {                // en enhet som inte gör som den blir tillsagd syns i sin plats
    if (!r || !r.alerts || !r.alerts.length) return;
    fillBanner("alertslot", `<div id="ctrlalerts">${r.alerts.map((a) => `<div class="card" style="margin-bottom:16px;border:1.5px solid ${a.level === "info" ? "#38bdf8" : "#ef4444"}">
      <b>${a.level === "info" ? "ℹ️" : "⚠️"} <span>${esc(a.device)}</span>: <span>${esc(a.title)}</span></b><div style="margin-top:4px">${esc(a.text)}</div><div class="note">${esc(a.hint)}</div></div>`).join("")}</div>`);
  }).catch(() => {});
  api("api/update-status").then((u) => {                // en nyare version finns: säg det i sin plats (update_check.py)
    const st = u && u.status;
    if (!st || !st.outdated || !st.latest) return;
    const how = st.kind === "addon" ? "Home Assistant → Inställningar → Tillägg → EnergyWizard → Uppdatera" : "docker compose pull (eller Watchtower)";
    fillBanner("updslot", `<div class="card" id="updbanner" style="margin-bottom:16px;border-color:var(--warn)">
      ⬆️ <b>Ny version ${esc(st.latest)}</b> (du kör ${esc(st.running || "en äldre")}). Uppdatera: ${how}. <a href="${esc(st.changelog)}" target="_blank" rel="noopener">Vad är nytt</a></div>`);
  }).catch(() => {});
  api("api/shadow").then((sh) => {                       // skuggläget syns i sin plats överst, så ingen tror att huset styrs
    if (!sh || !sh.active) return;
    const actBtn = sh.forced_by_env ? "" : `<button type="button" class="icobtn" id="shadowactivate" style="font-weight:700">⚡ Slå på skarp styrning</button>`;
    if (!fillBanner("shadowslot", `<div class="card" id="shadowbanner" style="margin-bottom:16px;border-color:var(--warn)">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
        <div>🕶️ <b>Skuggläge:</b> <span>${esc(I18N.tr(shadowScopeText(sh)))}</span>
          <span class="note">Ingen besparing sker förrän skuggläget stängs av.</span>
          <a href="#" id="shadowgo" style="margin-left:6px">Se vad den hade gjort</a></div>
        ${actBtn}
      </div></div>`)) return;
    document.getElementById("shadowgo").onclick = (e) => { e.preventDefault(); openPage("installningar"); };
    const btn = document.getElementById("shadowactivate");
    if (btn) btn.onclick = async () => {
      if (!confirm(I18N.tr("Vill du stänga av skuggläget och slå på skarp styrning? EnergyWizard börjar då styra dina inkopplade enheter automatiskt."))) return;
      btn.disabled = true;
      try {
        await postJSON("api/shadow", { active: false });
        const slot = document.getElementById("shadowslot");
        if (slot) slot.innerHTML = "";
        toast("Skarp styrning är nu på!");
      } catch (e) {
        btn.disabled = false;
        toast(e.message || "Kunde inte ändra skuggläget");
      }
    };
  }).catch(() => {});
  if (localStorage.getItem("ew_android_promo_dismissed") !== "1" && !/EnergyWizardAndroid\//.test(navigator.userAgent)) {
    if (fillBanner("androidpromoslot", `<div class="card" id="androidpromobanner" style="margin-bottom:16px;border-color:var(--acc,#22d3a0)">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
        <div>
          <b>📱 EnergyWizard finns som Android-app</b>
          <div class="note" style="margin-top:4px">Följ huset i realtid, styr elbil och värme direkt från mobilen och koppla enkelt ihop med QR-kod under fliken <b>App</b>.</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="icobtn" id="androidpromoopen">Öppna fliken App</button>
          <button class="icobtn" id="androidpromodismiss" style="opacity:.8">Visa inte igen</button>
        </div>
      </div>
    </div>`)) {
      document.getElementById("androidpromoopen").onclick = () => openPage("app");
      document.getElementById("androidpromodismiss").onclick = () => {
        localStorage.setItem("ew_android_promo_dismissed", "1");
        const slot = document.getElementById("androidpromoslot");
        if (slot) slot.innerHTML = "";
      };
    }
  }
  if (d.has_meter === false && localStorage.getItem("ew_meter_nudge_dismissed") !== "1") {
    if (fillBanner("meterslot", `<div class="card" id="meterbanner" style="margin-bottom:16px;border-color:var(--warn,#f59e0b)">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
        <div>
          <b>🔌 Koppla in en elmätare för full besparing och säkringsskydd</b>
          <div class="note" style="margin-top:4px">Utan elmätare kan EnergyWizard inte visa din verkliga besparing i kr, skydda huvudsäkringen eller kapa effekttoppar. Vanligast är Tibber Pulse och HomeWizard P1.</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="icobtn" id="meteropen" style="font-weight:700">Koppla elmätare</button>
          <button class="icobtn" id="meterdismiss">Visa inte igen</button>
        </div>
      </div>
    </div>`)) {
      document.getElementById("meteropen").onclick = () => openPage("installningar");
      document.getElementById("meterdismiss").onclick = () => {
        localStorage.setItem("ew_meter_nudge_dismissed", "1");
        const slot = document.getElementById("meterslot");
        if (slot) slot.innerHTML = "";
      };
    }
  }
  if (d.has_heat_pump === true && d.has_indoor_sensor === false && localStorage.getItem("ew_indoor_nudge_dismissed") !== "1") {
    if (fillBanner("indoorslot", `<div class="card" id="indoorbanner" style="margin-bottom:16px;border-color:var(--warn,#f59e0b)">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
        <div>
          <b>🌡️ Lägg till en innetemperaturgivare för smartare värmepumpsstyrning</b>
          <div class="note" style="margin-top:4px">Med en innegivare (t.ex. IKEA, Aqara, Shelly eller värmepumpens rumsgivare) kan EnergyWizard förvärma huset före dyra timmar utan att det blir för varmt eller kallt.</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="icobtn" id="indooropen" style="font-weight:700">Välj givare</button>
          <button class="icobtn" id="indoordismiss">Visa inte igen</button>
        </div>
      </div>
    </div>`)) {
      document.getElementById("indooropen").onclick = () => openPage("installningar");
      document.getElementById("indoordismiss").onclick = () => {
        localStorage.setItem("ew_indoor_nudge_dismissed", "1");
        const slot = document.getElementById("indoorslot");
        if (slot) slot.innerHTML = "";
      };
    }
  }
  if (d.planner_cloud && d.planner_cloud.active === false && localStorage.getItem("ew_planner_nudge_dismissed") !== "1") {
    if (fillBanner("plannerslot", `<div class="card" id="plannercloudbanner" style="margin-bottom:16px;border-color:var(--acc,#10b981)">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
        <div style="flex:1 1 260px">
          <b>✨ Aktivera EnergyWizards molnoptimerare (gratis under öppen beta)</b>
          <div class="note" style="margin-top:4px">Få alltid de senaste optimeringsalgoritmerna automatiskt. Skriv din e-post och klicka en gång – inga inställningar eller omstarter behövs. <a href="#om" id="planneromlink" style="color:var(--acc)">Läs mer under Om EnergyWizard</a>.</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input type="email" id="planneremail" placeholder="din@epost.se" style="padding:7px 10px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--fg);min-width:190px">
          <button class="icobtn" id="plannerregbtn" style="font-weight:700;background:var(--acc);color:#04251c;border-color:var(--acc)">Aktivera gratis</button>
          <button class="icobtn" id="plannerdismiss">Visa inte igen</button>
        </div>
      </div>
      <div id="plannerregmsg" class="note" style="margin-top:6px"></div>
    </div>`)) {
      document.getElementById("planneromlink").onclick = (e) => { e.preventDefault(); openPage("om"); };
      document.getElementById("plannerdismiss").onclick = () => {
        localStorage.setItem("ew_planner_nudge_dismissed", "1");
        const slot = document.getElementById("plannerslot");
        if (slot) slot.innerHTML = "";
      };
      document.getElementById("plannerregbtn").onclick = async () => {
        const em = (document.getElementById("planneremail").value || "").trim();
        const msg = document.getElementById("plannerregmsg");
        const btn = document.getElementById("plannerregbtn");
        if (!em || !em.includes("@")) { msg.textContent = "Ange en giltig e-postadress."; return; }
        btn.disabled = true;
        msg.textContent = "Kopplar på molnoptimeraren…";
        try {
          await api("api/planner/register", { method: "POST", body: JSON.stringify({ email: em }) });
          toast("Molnoptimeraren är nu aktiv!");
          const slot = document.getElementById("plannerslot");
          if (slot) slot.innerHTML = "";
        } catch (e) {
          msg.textContent = e.message || "Kunde inte aktivera just nu.";
          btn.disabled = false;
        }
      };
    }
  }
  mountTimeline("timelineslot");
}

function badge(cls, text) { return `<span class="badge ${cls}">${text}</span>`; }

function statTile(label, value, sub) {
  return `<div class="stat"><div class="v">${value}</div><div class="l">${label}</div>${sub ? `<div class="l">${sub}</div>` : ""}</div>`;
}

function barRow(name, pct, valueLabel, color) {
  const p = pct == null ? 0 : Math.max(0, Math.min(100, pct));
  const bg = color ? `;background:${color}` : "";
  return `<div class="barrow"><div class="name">${name}</div><div class="track"><div class="fill" style="width:${p}%${bg}"></div></div><div class="val">${valueLabel}</div></div>`;
}

function lineChart(elId, series, opts) {
  const el = document.getElementById(elId);
  if (!el || !series.length) return;
  const unit = (opts && opts.unit) || "";
  const dec = opts && opts.decimals != null ? opts.decimals : 2;
  const yKey = (opts && opts.yKey) || "p";
  const chart = echarts.init(el, null, { renderer: "svg" });
  chart.setOption({
    grid: { left: 46, right: 16, top: unit ? 28 : 16, bottom: 36 },
    tooltip: {
      trigger: "axis",
      formatter: (ps) => {
        const pt = ps && ps[0] ? series[ps[0].dataIndex] : null;
        if (!pt) return "";
        const t = pt.t ? `${pt.t.slice(5, 10).replace("-", "/")} ${pt.t.slice(11, 16)}` : "";
        return `<b>${esc(t)}</b><br>${esc(fmt(pt[yKey], dec, unit ? " " + unit : ""))}`;
      },
    },
    xAxis: { type: "category", data: series.map(p => p.t.slice(11, 16)), axisLabel: { interval: Math.ceil(series.length / 8) }, axisLine: { lineStyle: { color: "#93a0b8" } } },
    yAxis: { type: "value", name: unit, nameTextStyle: { color: "#93a0b8" }, axisLine: { lineStyle: { color: "#93a0b8" } }, splitLine: { lineStyle: { color: "rgba(255,255,255,.08)" } }, ...(opts && opts.yAxis) || {} },
    series: [{ type: "line", data: series.map(p => p[yKey]), step: opts && opts.step, lineStyle: { color: (opts && opts.color) || "#38bdf8", width: 2 }, areaStyle: { color: (opts && opts.areaColor) || "rgba(56,189,248,.15)" }, symbol: "none" }],
  });
  new ResizeObserver(() => chart.resize()).observe(el);
}

async function loadPage(path, build) {
  const main = document.getElementById("main");
  main.innerHTML = `<div class="placeholder">Laddar…</div>`;
  let d;
  try { d = await api(path); } catch (e) { main.innerHTML = `<div class="placeholder">${e.message}</div>`; return; }
  if (!d.ok) { main.innerHTML = `<div class="placeholder">${d.error || "Kunde inte läsa data"}</div>`; return; }
  main.innerHTML = build(d);
  return d;
}

function evPlanChart(elId, d) {
  const el = document.getElementById(elId);
  if (!el) return;
  const mut = "#93a0b8";
  const times = [...new Set([...d.plan.map((p) => p.t.slice(0, 16)), ...d.plan_prices.map((p) => p.t.slice(0, 16))])].sort();
  const first = d.plan[0].t.slice(0, 16), last = d.plan[d.plan.length - 1].t.slice(0, 16);
  const ts = times.filter((t) => t >= first.slice(0, 13) && t <= last);       // planens första timme -> sista slotten
  const cars = [...new Set(d.plan.map((p) => p.car))];
  const byKey = {}; d.plan.forEach((p) => { byKey[p.car + p.t.slice(0, 16)] = p; });
  const priceAt = (t) => { let v = null; d.plan_prices.forEach((p) => { if (p.t.slice(0, 16) <= t) v = p.p; }); return v; };
  const chart = echarts.init(el, null, { renderer: "svg" });
  chart.setOption({
    grid: { left: 46, right: 56, top: 30, bottom: 30 }, legend: { top: 0, textStyle: { color: mut } },
    tooltip: { trigger: "axis", formatter: (ps) => { const t = ts[ps[0].dataIndex];
      return [`<b>${t.slice(5, 10).replace("-", "/")} ${t.slice(11, 16)}</b>`, ...cars.map((c) => { const p = byKey[c + t]; return p ? `${c[0].toUpperCase() + c.slice(1)}: ${p.kw.toFixed(1)} kW${p.soc0 != null ? ` · ${Math.round(p.soc0)} → ${Math.round(p.soc1)} %` : ""}` : null; }).filter(Boolean),
        priceAt(t) != null ? `Elpris ${priceAt(t).toFixed(2)} ${moneyUnit()}/kWh` : ""].filter(Boolean).join("<br>"); } },
    xAxis: { type: "category", data: ts.map((t) => t.slice(11, 16)), axisLabel: { color: mut, interval: (i) => ts[i].slice(14, 16) === "00" && Number(ts[i].slice(11, 13)) % 2 === 0 } },
    yAxis: [{ type: "value", name: "kW", nameTextStyle: { color: mut }, axisLabel: { color: mut }, splitLine: { lineStyle: { color: "rgba(148,163,184,.12)" } } },
            { type: "value", name: moneyUnit() + "/kWh", nameTextStyle: { color: mut }, axisLabel: { color: mut }, splitLine: { show: false } }],
    series: [...cars.map((c) => ({ name: c[0].toUpperCase() + c.slice(1), type: "bar", stack: "ev", color: CAR_COL[cars.indexOf(c) % CAR_COL.length], data: ts.map((t) => (byKey[c + t] ? byKey[c + t].kw : 0)), itemStyle: { color: CAR_COL[cars.indexOf(c) % CAR_COL.length], borderRadius: 2 } })),
             { name: "Elpris", type: "line", color: "#fbbf24", step: "end", yAxisIndex: 1, data: ts.map(priceAt), symbol: "none", lineStyle: { color: "#fbbf24", width: 2 } }],
  });
  new ResizeObserver(() => chart.resize()).observe(el);
}

const WD = ["Mån", "Tis", "Ons", "Tor", "Fre", "Lör", "Sön"];
const WD_LONG = ["måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag", "söndag"];
// "Planen räknar nu med: fredag 07:00 · 100 %" - det mål motorn faktiskt använder (#142)
function goalDay(at) {
  const d = new Date(at), now = new Date(), tm = new Date(now.getTime() + 864e5);
  return d.toDateString() === now.toDateString() ? "idag" : d.toDateString() === tm.toDateString() ? "imorgon" : WD_LONG[(d.getDay() + 6) % 7];
}
function goalText(g) {
  if (!g) return `<span class="note">Inget påslaget schema - planen följer elpriset (och morgongolvet om det är på).</span>`;
  return `Planen räknar nu med: ${goalDay(g.at)} ${hhmm(new Date(g.at))}${g.soc != null ? " · " + g.soc + " %" : ""}`;
}

// #605: Easees egen månadshistorik. Lösenordet skickas bara vid sparning och kommer aldrig tillbaka.
const EE_KWH = (v) => v == null ? "–" : v.toLocaleString("sv-SE", { maximumFractionDigits: 0 }) + " kWh";
async function renderEaseeHistory(preset) {
  const box = document.getElementById("easeehist"); if (!box) return;
  let d = preset;
  if (!d) { try { d = await api("api/easee-history"); } catch (e) { if (box.isConnected) box.innerHTML = `<div class="card"><h2>Easee</h2><div class="note">${esc(e.message)}</div></div>`; return; } }
  if (!box.isConnected) return;
  const form = !d.owner ? "" : `<div style="margin-top:10px">
      <label for="eeuser"><span>E-post till Easee-kontot</span></label>
      <input id="eeuser" autocomplete="username" value="${esc(d.username || "")}" style="max-width:320px">
      <label for="eepass" style="display:block;margin-top:8px"><span>${d.configured ? "Nytt lösenord (lämna tomt för att behålla)" : "Lösenord"}</span></label>
      <input id="eepass" type="password" autocomplete="new-password" value="" style="max-width:320px">
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">
        <button class="icobtn" id="eesave">Spara</button>
        ${d.configured ? `<button class="icobtn" id="eerefresh">Hämta igen</button><button class="icobtn" id="eeclear">Ta bort kontot</button>` : ""}
      </div>
      <div class="note" style="margin-top:6px"><span>Lösenordet sparas på samma ställe som nyckeln till Home Assistant och visas aldrig igen.</span></div></div>`;
  const chargers = (d.chargers || []).map((ch) => {
    const cmp = ch.compare;
    const years = (ch.years || []).slice().reverse().map((y) => `<div style="display:flex;justify-content:space-between;gap:8px;padding:4px 0;border-top:1px solid var(--line)"><span data-noi18n>${esc(y.year)}</span><b data-noi18n>${EE_KWH(y.kwh)}${y.cost != null ? " · " + Math.round(y.cost).toLocaleString("sv-SE") + " " + esc(y.currency || "kr") : ""}</b></div>`).join("");
    return `<div style="margin-top:12px"><div style="font-weight:700"><span data-noi18n>${esc(ch.name || ch.id)}</span></div>
      ${cmp ? `<div class="note"><span>Hittills i år</span> <span data-noi18n>${EE_KWH(cmp.this_kwh)}</span> <span>mot</span> <span data-noi18n>${EE_KWH(cmp.last_kwh)}</span> <span>samma månader</span> <span data-noi18n>${esc(cmp.last_year)}</span></div>` : ""}
      ${years || `<div class="note"><span>Inga månader från laddboxen än.</span></div>`}</div>`;
  }).join("");
  box.innerHTML = `<div class="card"><h2>🔌 <span>Easee</span></h2>
    <div class="note"><span>Laddboxens egen mätare, månad för månad. Den gäller före EnergyWizards uppskattning av elbilens förbrukning. Senaste timmen kan saknas, för boxen rapporterar en gång i timmen.</span></div>
    ${d.error ? `<div class="note" style="margin-top:8px">${esc(d.error)}</div>` : ""}
    ${d.fetched_at ? `<div class="note" style="margin-top:6px"><span>Hämtad</span> <span data-noi18n>${esc(String(d.fetched_at).slice(0, 16).replace("T", " "))}</span></div>` : ""}
    ${chargers}
    ${form}</div>`;
  if (!d.owner) return;
  const save = box.querySelector("#eesave");
  if (save) save.onclick = async () => {
    try { const r = await postJSON("api/easee-history", { username: box.querySelector("#eeuser").value, password: box.querySelector("#eepass").value });
      toast(r.error || "Sparat"); renderEaseeHistory(r); } catch (e) { toast(e.message); }
  };
  const refresh = box.querySelector("#eerefresh");
  if (refresh) refresh.onclick = async () => { try { renderEaseeHistory(await api("api/easee-history?refresh=1")); } catch (e) { toast(e.message); } };
  const clear = box.querySelector("#eeclear");
  if (clear) clear.onclick = async () => { try { renderEaseeHistory(await postJSON("api/easee-history", { clear: true })); } catch (e) { toast(e.message); } };
}

async function renderElbil() {
  const heat = await api("api/schedule/climate").catch(() => ({}));
  const heatCard = (c) => {
    const h = heat && heat[c.id];
    if (!h || !h.has_climate) return "";
    const wk = h.week || [];
    return `<div class="card" style="margin-top:12px;padding:12px">
      <div class="note">Kupévärme</div>
      <div class="note" style="margin:6px 0 8px">Varm till klockan, upp till två tider per dag och olika varje dag (till exempel morgon och hemresa). Bilen ska vara hemma eller inkopplad.</div>
      ${WD.map((d, i) => `<div class="clrow" style="display:flex;align-items:center;gap:6px 10px;padding:6px 0;border-top:1px solid var(--line);flex-wrap:wrap">
        <span style="width:34px;font-weight:600;flex:none">${d}</span>
        <div style="display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;flex:1 1 200px;min-width:0">
          ${[0, 1].map((k) => { const x = (wk[i] || [])[k] || { enabled: false, time: "07:00" }; return `<span style="display:inline-flex;align-items:center;gap:6px;flex:none"><label class="switch" style="flex:none"><input type="checkbox" class="cl-en" data-car="${c.id}" data-day="${i}" data-k="${k}" ${x.enabled ? "checked" : ""}><span class="slider"></span></label><input type="text" inputmode="numeric" maxlength="5" placeholder="TT:MM" autocomplete="off" class="cl-t hhmm" data-car="${c.id}" data-day="${i}" data-k="${k}" value="${esc(x.time)}" style="flex:0 0 5.2em;width:5.2em;min-width:0;text-align:center"></span>`; }).join("")}
        </div>
      </div>`).join("")}
      <div style="display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap"><span>Temperatur</span>
        <input type="number" class="cl-c" data-car="${c.id}" min="15" max="28" step="0.5" value="${esc(h.temp)}" style="width:72px"> <span>°C</span></div>
      <div style="display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap"><span>Håll varm efter tiden</span>
        <input type="number" class="cl-h" data-car="${c.id}" min="0" max="360" step="5" value="${esc(h.hold_min || 0)}" style="width:72px"> <span>min</span></div>
      <div class="note" style="margin-top:4px">0 = av. Värmer igen när bilen hunnit svalna, och slutar när bilen flyttas från huset. Fungerar även utan laddkabel. Starttiden räknas ut ur hur kall bilen är och hur snabbt den brukar värmas.</div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px">
        <button class="icobtn cl-save" data-car="${c.id}">Spara värmen</button>
        <button class="icobtn cl-all" data-car="${c.id}" title="Måndagens rad gäller alla dagar">Samma som måndag alla dagar</button></div>
    </div>`;
  };
  const d = await loadPage("api/car", (d) => `
    <div class="grid" style="margin-bottom:16px">
      ${d.cars.map(c => {
        const wk = (d.schedule || {})[c.id] || [];
        return `<div class="card">
        <div style="font-size:1.05rem;font-weight:700">🚗 ${c.name}</div>
        <div class="v" style="margin:10px 0 2px;font-size:1.6rem">${fmt(c.soc, 0, "%")}</div>
        <div class="note">${c.stale ? badge("warn", "⚠️ gammalt värde") : badge("on", "live")} ${c.status ? "· " + c.status : ""}</div>
        ${c.charger_age_h != null && c.charger_age_h > 0.5 ? `<div class="note">${badge("warn", "⚠️ laddboxdata " + (c.charger_age_h < 1 ? Math.round(c.charger_age_h * 60) + " min" : Math.round(c.charger_age_h) + " h") + " gammal")}</div>` : ""}
        ${c.stop_note && c.stop_note.text ? `<div class="note" style="margin-top:6px">${c.stop_note.kind === "stop" ? "Senaste laddstopp" : "Laddar inte"}${c.stop_note.at ? " " + new Date(c.stop_note.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}: ${esc(c.stop_note.text)}${c.stop_note.diag ? `<div class="note">Laddboxen rapporterar: ${esc(c.stop_note.diag)}</div>` : ""}</div>` : ""}
        <div class="note" style="margin-top:6px">⚡ ${fmt(c.power_kw, 1, " kW")} just nu${c.planned_kwh_today != null ? ` · 📅 ${c.planned_kwh_today.toFixed(1)} kWh planerat idag` : ""}</div>
        ${c.limits ? `<div class="note">🔌 ${c.limits.phases === "auto" ? "Faser: auto" : c.limits.phases + "-fas"}${c.limits.phases_src === "inlärt" ? " (inlärt)" : ""} · max ${c.limits.max_a} A${c.limits.max_a_src === "inlärt" ? " (inlärt av laddningarna)" : c.limits.max_a_src === "standard" ? " (standard)" : ""}</div>` : ""}
        ${c.climate_temp != null ? `<div class="note">🌡️ Kupé ${c.climate_temp.toFixed(0)} °C${c.climate_state && c.climate_state !== "off" ? " · Värmen är på" : ""}</div>` : (c.climate_state && c.climate_state !== "off" ? `<div class="note">🌡️ Värmen är på</div>` : "")}
        ${(() => { const ma = (c.limits || {}).max_a || 16;           // #182: förklaring på varje knapp
          const t = { start: `Laddar nu med ${ma} A, före planen och elpriset. Gäller tills du trycker Auto eller Stoppa. Säkringsskyddet gäller fortfarande.`,
            max: `Laddar med full ström (${ma} A) direkt, oavsett elpris. Gäller tills du trycker Auto eller Stoppa. Säkringsskyddet gäller fortfarande.`,
            stop: "Stoppar laddningen och låter planen vila tills du trycker Auto.",
            auto: "Tillbaka till automatiken: laddar efter planen, elpriset, solen och laddschemat.",
            heat_on: "Startar kupévärmen i bilen nu.", heat_off: "Stänger av kupévärmen." };
          const b = (k, label) => `<button data-car="${c.id}" data-kind="${k}" title="${t[k]}" aria-label="${label}: ${t[k]}">${label}</button>`;
          return `<div class="seg" style="margin-top:12px;flex-wrap:wrap">${b("start", "Ladda nu")}${b("max", `Max ${ma} A`)}${b("stop", "Stoppa")}${b("auto", "Auto")}</div>
        <div class="seg" style="margin-top:6px">${b("heat_on", "🔥 Värm")}${b("heat_off", "Stoppa värme")}</div>`; })()}
        <div class="card" style="margin-top:12px;padding:12px">
          <div class="note">📅 Laddschema - klar till klockslag och nivå, per veckodag</div>
          <div style="margin:6px 0 8px;font-weight:600">${goalText(c.next_goal)}</div>
          ${wk.map((x) => `<div class="schrow" style="display:flex;align-items:center;gap:8px;padding:4px 0;border-top:1px solid var(--line)">
            <span style="width:34px;font-weight:600">${WD[x.day]}</span>
            <label class="switch" style="flex:none"><input type="checkbox" class="sch-en" data-car="${c.id}" data-day="${x.day}" ${x.enabled ? "checked" : ""}><span class="slider"></span></label>
            <input type="text" inputmode="numeric" maxlength="5" placeholder="TT:MM" autocomplete="off" class="sch-t hhmm" data-car="${c.id}" data-day="${x.day}" value="${esc(x.time)}" style="flex:0 0 5.6em;width:5.6em;min-width:0;text-align:center">
            <input type="number" class="sch-s" data-car="${c.id}" data-day="${x.day}" min="20" max="100" value="${esc(x.soc)}" style="width:64px"> %
          </div>`).join("")}
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px">
            <button class="icobtn sch-save" data-car="${c.id}">Spara veckan</button>
            <button class="icobtn sch-all" data-car="${c.id}" title="Måndagens rad gäller alla dagar">Samma som måndag alla dagar</button>
          </div>
        </div>
        <div class="card" style="margin-top:12px;padding:12px">
          <div class="note">⚡ Laddregler</div>
          <div class="seg evgrid" data-car="${c.id}" style="margin-top:6px">
            <button data-g="1">Sol och nät</button><button data-g="0">Bara sol</button></div>
          <div class="numfield" style="margin-top:8px;display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px">
            <span style="white-space:nowrap"><span>Ladda aldrig över</span> <input type="number" class="evmax" data-car="${c.id}" min="0" max="20" step="0.05" placeholder="–" style="width:80px"> <span>kr/kWh</span></span></div>
          <div class="numfield" style="margin-top:8px;display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px">
            <span style="white-space:nowrap"><span>Mål utan klar-tid</span> <input type="number" class="evopen" data-car="${c.id}" min="20" max="100" step="5" placeholder="–" style="width:70px"> %</span>
            <span style="white-space:nowrap"><span>vänta högst</span> <input type="number" class="evwait" data-car="${c.id}" min="6" max="72" step="1" style="width:64px"> <span>timmar</span></span></div>
          <div class="numfield" style="margin-top:8px;display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px">
            <span style="white-space:nowrap"><span>Solmål</span> <input type="number" class="evsolsoc" data-car="${c.id}" min="20" max="100" step="5" placeholder="–" style="width:70px"> %</span>
            <span style="white-space:nowrap"><span>start vid överskott</span> <input type="number" class="evsolkw" data-car="${c.id}" min="1.4" max="11" step="0.1" placeholder="1,4" style="width:70px"> kW</span>
            <span style="white-space:nowrap"><span>balanspunkt</span> <input type="number" class="evsolbal" data-car="${c.id}" min="-2000" max="2000" step="50" style="width:80px"> W</span></div>
          <div class="numfield" style="margin-top:8px;display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px">
            <span style="white-space:nowrap"><span>Morgongolv kl 06</span> <input type="number" class="evfloor" data-car="${c.id}" min="0" max="50" step="5" style="width:64px"> %</span>
            <button class="icobtn evrule-save" data-car="${c.id}">Spara</button></div>
          <div class="note">Bara sol: ingen planerad laddning från nätet, inte heller morgongolvet. Maxpriset jämförs med spotpriset i prisgrafen och gäller inte morgongolvet. Ladda nu fungerar alltid.</div>
          <div class="note">Solmål: solladdningen slutar vid målet (tomt = bilens egen laddgräns, som också måste vara minst lika hög). Balanspunkt 0 = noll export, plus tillåter lite köp, minus behåller lite export.</div>
          <div class="note">Mål utan klar-tid gäller när laddschemat inte har något påslaget mål: laddningen läggs på de billigaste kvartarna bland alla kända priser, även morgondagens när de har publicerats. Morgongolvet 0 = av.</div>
        </div>
        ${heatCard(c)}
      </div>`;
      }).join("")}
    </div>
    <div class="card" style="margin-bottom:16px"><h2>🔌 Laddplanen</h2><div class="note">Planerad laddeffekt per kvart mot elpriset. Håll muspekaren över en stapel för batterinivån.</div>${d.plan && d.plan.length ? `<div id="evplanchart" style="height:260px;margin-top:10px"></div>` : `<div class="note" style="margin-top:8px">Ingen laddning planerad just nu.</div>`}</div>
    <div class="note">Laddström: ${fmt(d.current_a, 0, " A")} · Dynamisk gräns: ${fmt(d.dynamic_limit_a, 0, " A")} · Målgräns just nu: ${fmt(d.current_target_limit, 0, " A")}</div>
    <div id="easeehist" style="margin-top:16px"></div>
    <div id="tesla-access" style="margin-top:16px"></div>`);
  if (!d) return;
  renderEaseeHistory();
  if (d.plan && d.plan.length) evPlanChart("evplanchart", d);
  document.querySelectorAll("[data-kind]").forEach(b => b.onclick = () => postAction(`api/car/${b.dataset.car}/action`, { kind: b.dataset.kind }).then(renderElbil));
  loadTeslaAccess();
  const rowOf = (car, day) => ({ time: document.querySelector(`.sch-t[data-car="${car}"][data-day="${day}"]`).value,
    soc: parseInt(document.querySelector(`.sch-s[data-car="${car}"][data-day="${day}"]`).value, 10),
    enabled: document.querySelector(`.sch-en[data-car="${car}"][data-day="${day}"]`).checked });
  api("api/ev-rules").then((rules) => {                    // #427/#429: bara sol och maxpris per bil
    document.querySelectorAll(".evgrid").forEach((seg) => {
      const r = rules[seg.dataset.car] || { grid: true, max_price: null };
      seg.querySelectorAll("button").forEach((x) => x.classList.toggle("on", (x.dataset.g === "1") === r.grid));
      seg.querySelectorAll("button").forEach((x) => x.onclick = () => seg.querySelectorAll("button").forEach((y) => y.classList.toggle("on", y === x)));
      const mx = document.querySelector(`.evmax[data-car="${seg.dataset.car}"]`); if (mx && r.max_price != null) mx.value = r.max_price;
      const q = (cls) => document.querySelector(`.${cls}[data-car="${seg.dataset.car}"]`);
      if (q("evopen") && r.open_soc != null) q("evopen").value = r.open_soc;
      if (q("evwait")) q("evwait").value = r.max_wait_h ?? 36;
      if (q("evfloor")) q("evfloor").value = r.floor_soc ?? 50;
      if (q("evsolsoc") && r.solar_soc != null) q("evsolsoc").value = r.solar_soc;
      if (q("evsolkw") && r.solar_start_kw != null) q("evsolkw").value = r.solar_start_kw;
      if (q("evsolbal")) q("evsolbal").value = r.solar_balance_w ?? 0;
    });
  }).catch(() => {});
  document.querySelectorAll(".evrule-save").forEach((b) => b.onclick = async () => {
    const car = b.dataset.car, on = document.querySelector(`.evgrid[data-car="${car}"] button.on`);
    const v = (cls) => document.querySelector(`.${cls}[data-car="${car}"]`).value;
    try { await postJSON("api/ev-rules", { car, grid: !on || on.dataset.g === "1", max_price: v("evmax"), open_soc: v("evopen"), max_wait_h: v("evwait"), floor_soc: v("evfloor"),
                                          solar_soc: v("evsolsoc"), solar_start_kw: v("evsolkw"), solar_balance_w: v("evsolbal") });
          toast("Sparat - gäller från nästa laddplan (inom 15 min)"); } catch (e) { toast(e.message); }
  });
  document.querySelectorAll(".sch-save").forEach(b => b.onclick = async () => {        // alla sju dagarna (#142)
    const car = b.dataset.car;
    try { for (let day = 0; day < 7; day++) await postJSON("api/schedule", { car, day, ...rowOf(car, day) }); toast("Schemat sparat för hela veckan"); }
    catch (e) { toast(e.message); }
    renderElbil();
  });
  document.querySelectorAll(".sch-all").forEach(b => b.onclick = () => {
    const car = b.dataset.car;
    if (!confirm(I18N.tr("Måndagens laddschema kommer att skriva över alla dagar i veckan. Fortsätta?"))) return;
    postAction("api/schedule", { car, days: [0, 1, 2, 3, 4, 5, 6], ...rowOf(car, 0) }, "Måndagens schema gäller nu alla dagar").then(renderElbil);
  });
  const climWeek = (car) => WD.map((_, day) => [0, 1].map((k) => ({
    enabled: document.querySelector(`.cl-en[data-car="${car}"][data-day="${day}"][data-k="${k}"]`).checked,
    time: document.querySelector(`.cl-t[data-car="${car}"][data-day="${day}"][data-k="${k}"]`).value })));
  document.querySelectorAll(".cl-all").forEach(b => b.onclick = () => {              // måndagens två tider gäller alla dagar
    const car = b.dataset.car;
    WD.forEach((_, day) => [0, 1].forEach((k) => {
      document.querySelector(`.cl-en[data-car="${car}"][data-day="${day}"][data-k="${k}"]`).checked = document.querySelector(`.cl-en[data-car="${car}"][data-day="0"][data-k="${k}"]`).checked;
      document.querySelector(`.cl-t[data-car="${car}"][data-day="${day}"][data-k="${k}"]`).value = document.querySelector(`.cl-t[data-car="${car}"][data-day="0"][data-k="${k}"]`).value; }));
    toast("Kopierat - tryck Spara värmen");
  });
  document.querySelectorAll(".cl-save").forEach(b => b.onclick = async () => {
    const car = b.dataset.car;
    const body = { car, week: climWeek(car),
      temp: parseFloat(document.querySelector(`.cl-c[data-car="${car}"]`).value),
      hold_min: parseInt(document.querySelector(`.cl-h[data-car="${car}"]`).value || "0", 10) };
    try { await postJSON("api/schedule/climate", body); toast("Värmeschemat sparat"); }
    catch (e) { toast(e.message); }
    renderElbil();
  });
  if (d) api("api/ev-cost").then((ec) => {                // laddat idag/veckan/månaden och vad det kostade
    const g = document.querySelector("#main .grid"), html = ec && ec.ok && window.EWJournal ? EWJournal.evCostHtml(ec, { unit: moneyUnit() }) : "";
    if (g && html && currentPage === "elbil" && !document.getElementById("evcost")) g.insertAdjacentHTML("afterend", `<div class="card" id="evcost" style="margin-bottom:16px">${html}</div>`);
  }).catch(() => {});
}

// Lås/luckor - eget omverifieringssteg (samma princip som ewapp: lösenordet igen, 10 min)
// innan själva kommandot går igenom. Se webdashboard/app.py:s /api/secure + /api/tesla/access.
async function loadTeslaAccess() {
  const box = document.getElementById("tesla-access");
  if (!box) return;
  let d;
  try { d = await api("api/tesla/access-state"); } catch { return; }
  const a = d.access;
  if (!a) return;
  box.innerHTML = `<div class="card">
    <div style="font-size:1.05rem;font-weight:700">🔒 Tesla – lås &amp; luckor</div>
    <div class="note" style="margin-top:4px">Bilen är ${a.locked ? "<b>låst</b>" : "<b style='color:var(--warn,#e8973a)'>upplåst</b>"}. Upplåsning och luckor kräver lösenordet igen (gäller i 10 min).</div>
    <div class="seg" style="margin-top:10px;flex-wrap:wrap">
      <button data-access="${a.locked ? "unlock" : "lock"}">${a.locked ? "Lås upp" : "Lås"}</button>
      <button data-access="trunk">${a.trunk ? "Stäng baklucka" : "Öppna baklucka"}</button>
      <button data-access="frunk">${a.frunk ? "Stäng framlucka" : "Öppna framlucka"}</button>
    </div>
  </div>`;
  box.querySelectorAll("[data-access]").forEach(b => b.onclick = () => teslaAccess(b.dataset.access));
}

async function teslaAccess(what) {
  try {
    const d = await api("api/tesla/access", { method: "POST", body: JSON.stringify({ what }) });
    toast(d.msg || "Klart");
    loadTeslaAccess();
  } catch (e) {
    if (e.message !== "secure") { toast("⚠️ " + e.message); return; }
    const pw = prompt("För din säkerhet krävs lösenordet igen för att låsa upp bilen eller öppna luckor:");
    if (!pw) return;
    try {
      await api("api/secure", { method: "POST", body: JSON.stringify({ password: pw }) });
    } catch (e2) { toast("⚠️ " + e2.message); return; }
    teslaAccess(what);
  }
}

async function renderSolceller() {
  const d = await loadPage("api/solar", (d) => `
    <div class="grid" style="margin-bottom:16px">
      ${statTile("☀️ PV-effekt", fmt(d.pv_power_w != null ? d.pv_power_w / 1000 : null, 2, " kW"))}
      ${statTile("🔆 Idag", fmt(d.solar_today_kwh, 1, " kWh"))}
      ${statTile("📈 Prognos nu", fmt(d.solar_forecast_w != null ? d.solar_forecast_w / 1000 : null, 2, " kW"))}
      ${statTile("🚫 Exportgräns", d.solar_limit_pct != null ? d.solar_limit_pct.toFixed(0) + " %" : "Ingen", d.ai_limit ? "automatiken begränsar (minuspris)" : "")}
    </div>
    <div class="card" id="solarpayback" style="margin-bottom:16px"><h2>💰 Återbetalning</h2><div class="note">Laddar…</div></div>
    ${d.battery_soc != null ? `<div class="card" style="margin-bottom:16px">
      <h2>🔋 Husbatteri</h2>
      ${barRow("Laddning", d.battery_soc, d.battery_soc.toFixed(0) + "%")}
      <div class="note" style="margin-top:6px">${fmt(d.battery_power_w, 0, " W")} ${d.battery_power_w > 0 ? "(laddar)" : d.battery_power_w < 0 ? "(laddar ur)" : ""}</div>
      ${d.battery_soc_at ? `<div class="note" style="margin-top:6px">${d.battery_soc_age_min != null && d.battery_soc_age_min > 10 ? "⚠️ Värdet är gammalt – senast läst" : "Senast läst"} ${esc(d.battery_soc_at)}. Stämmer det inte med Home Assistant är det troligen en annan sensor som valts i installationen.</div>` : ""}
    </div>` : ""}
    <div class="card" style="margin-bottom:16px">
      <div class="togglerow" style="align-items:flex-start;gap:14px"><div>
        <h2 style="margin:0">🤖 Automatisk exportstyrning</h2>
        <div style="margin-top:6px;font-weight:600">${!d.auto_export ? "Av – du styr exportgränsen själv" : d.ai_limit ? "Aktiv nu: minuspris, solelen används hemma i stället för att säljas" : "På – väntar på minuspris (exporten är fri)"}</div></div>
        <label class="switch" style="flex:0 0 auto"><input type="checkbox" id="solarauto" ${d.auto_export ? "checked" : ""}><span class="slider"></span></label></div>
      <div class="note" style="margin-top:10px;line-height:1.5"><b>Vad den gör:</b> <span>När elpriset blir negativt får du betala för att sälja.</span>
        <span>Då sänker EnergyWizard växelriktarens exportgräns steg för steg så att nästan ingenting går ut på nätet, och huset använder solen själv.</span>
        <span>Vid minuspris laddas också elbilen och spabadet gärna med den gratis elen.</span> <span>När priset blir positivt igen släpps gränsen till 100 %.</span></div>
      <div class="note" style="margin-top:8px;line-height:1.5"><b>Det här kan du göra:</b> <span>Låt automatiken sköta exporten eller stäng av den för att ställa in en egen gräns nedan.</span></div>
      <div class="togglerow" style="margin-top:10px"><span>Avisera när exporten begränsas</span><label class="switch"><input type="checkbox" id="solarnotify" ${d.notify ? "checked" : ""}><span class="slider"></span></label></div>
    </div>
    <div class="card${d.ai_limit ? " row-disabled" : ""}" style="margin-bottom:16px">
      <h2>🎚️ Manuell exportgräns${d.ai_limit ? " · automatiken styr just nu" : ""}</h2>
      <div class="note">${d.auto_export ? "Gäller tills nästa minuspris, då tar automatiken över." : "Ligger kvar tills du ändrar den."}</div>
      <div class="numfield" style="margin-top:8px"><input type="range" id="solarlimit" min="0" max="100" step="5" value="${esc(d.solar_limit_pct != null ? d.solar_limit_pct : 100)}"><span id="solarlimitval" style="min-width:48px;text-align:right;font-weight:700">${d.solar_limit_pct != null ? d.solar_limit_pct.toFixed(0) : 100} %</span></div>
      <button class="icobtn" id="setsolarlimitbtn" style="margin-top:10px">Sätt gräns</button>
    </div>
    <div class="card" id="solarorder" style="margin-bottom:16px"><h2>☀️ Ordning för solöverskott</h2><div class="note">Laddar…</div></div>
    <div class="card" id="solarforecastsettings" style="margin-bottom:16px"><h2>📈 Källa för solprognosen</h2><div class="note">Läser inställningarna för solprognosen…</div></div>
    <div class="card"><h2>Elpris</h2><div class="note">Styr när exportbegränsningen slår till (minuspris)</div><div id="solarpricechart" style="height:220px;margin-top:10px"></div></div>`);
  if (d && d.price_24h) lineChart("solarpricechart", d.price_24h, { step: "end", unit: moneyUnit() + "/kWh", decimals: 2 });
  if (d) {
    renderSolarPayback();
    renderSolarForecastSettings();
    renderSolarOrder();
    const rangeEl = document.getElementById("solarlimit"), valEl = document.getElementById("solarlimitval");
    rangeEl.oninput = () => valEl.textContent = rangeEl.value + " %";
    document.getElementById("setsolarlimitbtn").onclick = () => postAction("api/energy-action/limit", { value: parseInt(rangeEl.value, 10) }).then(renderSolceller);
    document.getElementById("solarauto").onchange = (e) => postAction("api/energy-action/auto", { value: e.target.checked }).then(renderSolceller);
    document.getElementById("solarnotify").onchange = (e) => postAction("api/energy-action/notify", { value: e.target.checked });
  }
}

// #599, #602: solcellernas nytta och återbetalning, månad för månad, år för år och totalt (smartbox/solar_payback.py)
const SPB_KR = (v) => v == null ? "–" : Math.round(v).toLocaleString("sv-SE") + " kr";
const SPB_N = (v, d) => v == null ? "–" : v.toLocaleString("sv-SE", { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
async function renderSolarPayback() {
  const box = document.getElementById("solarpayback"); if (!box) return;
  let d; try { d = await api("api/solar-payback"); } catch (e) { if (box.isConnected) box.innerHTML = `<h2>💰 Återbetalning</h2><div class="note">${esc(e.message)}</div>`; return; }
  if (!box.isConnected) return;
  const sm = d.summary, hasData = d.months.length > 0 && d.investment_kr;
  const inp = (id, label, val, attrs) => `<label for="${id}" style="display:block;margin-top:8px">${label}</label><input id="${id}" value="${esc(val == null ? "" : val)}" ${attrs || ""} style="max-width:260px">`;
  const form = !d.owner ? "" : `<details style="margin-top:14px" ${hasData ? "" : "open"}><summary>Uppgifter om anläggningen</summary>
      <div class="note" style="margin-top:8px">Kostnaden är det du betalade, efter eventuellt stöd. Startdatum är dagen anläggningen togs i drift. Nätnyttan hittar du på nätbolagets faktura som ersättning för såld el. Skattereduktionen för såld överskottsel gällde till och med 2025-12-31, och EnergyWizard räknar den inte efter slutdatumet.</div>
      ${inp("spbinv", "Anläggningens kostnad (kr)", d.investment_kr, 'inputmode="decimal"')}
      ${inp("spbstart", "Startdatum (ÅÅÅÅ-MM-DD)", d.start_date, 'placeholder="2023-02-14"')}
      ${inp("spbnn", "Nätnytta för såld el (öre per kWh)", d.natnytta_ore != null ? d.natnytta_ore : 0, 'inputmode="decimal"')}
      ${inp("spbtax", "Skattereduktion (öre per kWh)", d.tax_credit_ore, 'inputmode="decimal"')}
      ${inp("spblast", "Skattereduktion t.o.m. (ÅÅÅÅ-MM-DD)", d.tax_credit_last_date, 'placeholder="2025-12-31"')}
      <button class="icobtn" id="spbsave" style="margin-top:12px">Spara uppgifter</button></details>
    <details style="margin-top:10px"><summary>Läs in månader (innan EnergyWizard började mäta, eller för att rätta en månad)</summary>
      <div class="note" style="margin-top:8px">Ladda ner mallen, fyll i en rad per månad med uppgifterna från fakturorna och växelriktaren, och läs in filen. Månader du skriver in går före EnergyWizards egna mätvärden. Du kan också klistra in raderna direkt nedan.</div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;align-items:center"><button class="icobtn" id="spbtemplate">⬇️ Ladda ner mall</button>
        <input type="file" id="spbfile" accept=".csv,.txt,text/csv,text/plain"></div>
      <textarea id="spbcsv" rows="6" style="width:100%;margin-top:8px;font-family:monospace;font-size:.8rem" placeholder="manad;producerat_kwh;salt_kwh;kopt_kwh;kopt_pris_ore;salj_pris_ore;energiskatt_ore;overforing_ore;natnytta_ore;skattereduktion_ore"></textarea>
      <div class="note" id="spbmsg" style="margin-top:6px"></div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px"><button class="icobtn" id="spbcheck">Kontrollera</button><button class="icobtn" id="spbload">Läs in</button>
        <label style="display:flex;gap:6px;align-items:center;font-size:.85rem"><input type="checkbox" id="spbreplace"> Ersätt alla tidigare inskrivna månader</label></div></details>`;
  if (!hasData) {
    box.innerHTML = `<h2>💰 Återbetalning</h2><div class="note">Här ser du hur mycket solcellerna sparat och tjänat, månad för månad, år för år och totalt, och hur lång tid som återstår tills anläggningen är betald. Fyll i vad anläggningen kostade och när den startade. EnergyWizard räknar med sina egna mätvärden från och med nu. För tiden innan kan du läsa in månadsuppgifter.</div>${form}`;
  } else {
    const cal = d.calibration && d.calibration.active ? `<div class="note" style="margin-top:6px"><span>Kalibrerad mot</span> <span data-noi18n>${d.calibration.months}</span> <span>inskrivna månader</span> <span data-noi18n>(</span><span>produktion</span> <span data-noi18n>×${SPB_N(d.calibration.produced_factor, 2)},</span> <span>såld el</span> <span data-noi18n>×${SPB_N(d.calibration.sold_factor, 2)})</span>, <span>eftersom mätarna avviker några procent från växelriktaren och nätägaren</span>.</div>` : "";
    const kv = (label, value) => `<span style="white-space:nowrap"><span>${label}</span> <span data-noi18n>${value}</span></span>`;
    const row = (title, benefit, parts) => `<div style="padding:7px 0;border-top:1px solid var(--line)"><div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 12px"><span>${title}</span><b data-noi18n>${SPB_KR(benefit)}</b></div>
      <div class="note" style="margin-top:2px;line-height:1.5">${parts.join(" · ")}</div></div>`;
    const src = (m) => `<span>${m.source === "history" ? "Inskriven" : "Uppmätt"}</span>` + (m.open ? ` <span>(pågår)</span>` : "") + (m.scaled ? ` <span>lucka uppskalad</span>` : "");
    const supportPart = (x) => x.support_kr == null ? [] : [kv("Elstöd", SPB_KR(x.support_kr))];
    const supportNote = (d.months || []).some((m) => Object.prototype.hasOwnProperty.call(m, "support_kr"))
      ? `<div class="note" style="margin-top:8px;line-height:1.5"><span>Elstöd är en uppskattning för månader där det kan gälla.</span> <span>Egenanvänd el som ryms under taket på 5 000 kWh köpt el får inget stöd, så den raden dras av från nyttan.</span> <span>Stödet betalas ut separat och timpriserna för styrningen ändras inte.</span>${d.support_pending ? " <span>Spotpriserna saknades för minst en sådan månad, och den är räknad utan elstöd.</span>" : ""}</div>` : "";
    box.innerHTML = `<h2>💰 Återbetalning</h2>
      <div class="grid" style="margin:10px 0 12px">
        ${statTile("💰 Nytta hittills", SPB_KR(sm.total_kr), `<span data-noi18n>${SPB_N(sm.months)}</span> <span>månader sedan</span> <span data-noi18n>${esc(d.start_date || "")}</span>`)}
        ${statTile("📊 Återbetalt", sm.paid_back_pct != null ? SPB_N(sm.paid_back_pct, 1) + " %" : "–", `<span>av kostnaden</span> <span data-noi18n>${SPB_KR(sm.investment_kr)}</span>`)}
        ${statTile("⏳ Kvar att tjäna in", SPB_KR(sm.remaining_kr), "kostnaden minus nyttan hittills")}
        ${statTile("📅 Tid kvar", sm.years_left != null ? SPB_N(sm.years_left, 1) + " år" : "–", sm.last12_kr != null ? `<span>med nyttan senaste 12 månaderna</span> <span data-noi18n>(${SPB_KR(sm.last12_kr)})</span>` : "behöver ett helt år")}
      </div>
      ${barRow("Återbetalt", sm.paid_back_pct, `<span style="white-space:nowrap" data-noi18n>${SPB_N(sm.paid_back_pct, 1)} %</span>`)}
      <div id="spbchart" style="height:240px;margin-top:12px"></div>
      <h3 style="margin:14px 0 6px;font-size:1rem">Per år</h3>
      ${sm.years.map((y) => row(`<b data-noi18n>${esc(y.year)}</b>${y.months < 12 ? ` <small><span data-noi18n>(${y.months}</span> <span>månader</span><span data-noi18n>)</span></small>` : ""}`, y.benefit_kr,
        [kv("Producerat", SPB_N(y.produced_kwh) + " kWh"), kv("Sålt", SPB_N(y.sold_kwh) + " kWh"), kv("Egenanvänt", SPB_N(y.own_kwh) + " kWh" + (y.own_pct != null ? ` (${SPB_N(y.own_pct)} %)` : "")),
          kv("Besparing", SPB_KR(y.saving_kr)), kv("Intäkt", SPB_KR(y.income_kr)), kv("Skattereduktion", SPB_KR(y.tax_credit_kr)), ...supportPart(y)])).join("")}
      <details style="margin-top:12px"><summary>Månad för månad</summary><div style="max-height:460px;overflow-y:auto">
        ${d.months.slice().reverse().map((m) => row(`<b data-noi18n>${esc(m.month)}</b> <small>${src(m)}</small>`, m.benefit_kr,
          [kv("Producerat", SPB_N(m.produced_kwh) + " kWh"), kv("Sålt", SPB_N(m.sold_kwh) + " kWh"), kv("Egenanvänt", SPB_N(m.own_kwh) + " kWh"),
            kv("Besparing", SPB_KR(m.saving_kr)), kv("Intäkt", SPB_KR(m.income_kr)), kv("Skattereduktion", SPB_KR(m.tax_credit_kr)), ...supportPart(m)])).join("")}</div></details>
      ${cal}
      <div class="note" style="margin-top:8px;line-height:1.5">Nytta = besparing på egenanvänd el + intäkt för såld el (med nätnytta) + skattereduktion. När elstöd visas ingår den raden också. Fasta avgifter och effektavgift räknas inte, eftersom du betalar dem med eller utan solceller. Egenanvänd el är producerat minus sålt. Egna mätvärden värderas minut för minut med dina elpris- och avgiftsinställningar, så håll dem aktuella. Färdiga månader sparas och ändras inte när du ändrar inställningarna.</div>
      ${supportNote}
      ${form}`;
    const el = document.getElementById("spbchart");
    if (el && d.months.length && window.echarts) {
      const chart = echarts.init(el, null, { renderer: "svg" });
      const css = getComputedStyle(document.documentElement), good = css.getPropertyValue("--acc").trim() || "#22d3a0", blue = css.getPropertyValue("--acc2").trim() || "#38bdf8";
      const closed = sm.series;
      chart.setOption({
        grid: { left: 48, right: 56, top: 28, bottom: 30 }, legend: { top: 0, textStyle: { color: "#93a0b8" }, data: ["Nytta per månad", "Hittills"] },
        tooltip: { trigger: "axis", valueFormatter: (v) => Math.round(v).toLocaleString("sv-SE") + " kr" },
        xAxis: { type: "category", data: closed.map((r) => r.month), axisLabel: { color: "#93a0b8" } },
        yAxis: [{ type: "value", axisLabel: { color: "#93a0b8" }, splitLine: { lineStyle: { color: "rgba(255,255,255,.08)" } } }, { type: "value", max: Math.ceil(sm.investment_kr * 1.05), axisLabel: { color: "#93a0b8" }, splitLine: { show: false } }],
        series: [{ name: "Nytta per månad", type: "bar", data: closed.map((r) => r.benefit_kr), itemStyle: { color: good, borderRadius: [3, 3, 0, 0] }, barMaxWidth: 14 },
          { name: "Hittills", type: "line", yAxisIndex: 1, data: closed.map((r) => r.cumulative_kr), showSymbol: false, lineStyle: { color: blue, width: 2 },
            markLine: { silent: true, symbol: "none", lineStyle: { color: "#f5a524", type: "dashed" }, data: [{ yAxis: sm.investment_kr, name: "Kostnad" }], label: { formatter: "Kostnad", color: "#f5a524", position: "insideEndTop" } } }],
      });
      new ResizeObserver(() => chart.resize()).observe(el);
    }
  }
  if (!d.owner) return;
  const val = (id) => box.querySelector("#" + id).value;
  const save = box.querySelector("#spbsave");
  if (save) save.onclick = async () => {
    try { await postJSON("api/solar-payback/settings", { investment_kr: val("spbinv"), start_date: val("spbstart"), natnytta_ore: val("spbnn"), tax_credit_ore: val("spbtax"), tax_credit_last_date: val("spblast") });
      toast("Sparat"); renderSolarPayback(); } catch (e) { toast(e.message); }
  };
  const msg = box.querySelector("#spbmsg");
  const send = async (preview) => {
    const csv = val("spbcsv");
    if (!csv.trim()) { msg.textContent = "Välj en fil eller klistra in raderna först."; return; }
    try {
      const r = await postJSON("api/solar-payback/history", { csv, preview, replace: box.querySelector("#spbreplace").checked });
      const errs = (r.errors || []).slice(0, 5).join(" · ");
      msg.textContent = (preview ? `${r.rows} månader kan läsas in (${r.first} till ${r.last}).` : `Läste in ${r.rows} månader.`) + (errs ? " " + errs : "");
      if (!preview) renderSolarPayback();
    } catch (e) { msg.textContent = e.message; }
  };
  box.querySelector("#spbcheck").onclick = () => send(true);
  box.querySelector("#spbload").onclick = () => send(false);
  box.querySelector("#spbfile").onchange = (ev) => { const f = ev.target.files[0]; if (!f) return; const rd = new FileReader(); rd.onload = () => { box.querySelector("#spbcsv").value = String(rd.result); send(true); }; rd.readAsText(f); };
  box.querySelector("#spbtemplate").onclick = () => {
    const blob = new Blob(["﻿" + d.csv_columns.join(";") + "\n2026-05;2190;1498,29;891,94;150;39,16;45;29,29;2,1;0\n"], { type: "text/csv" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "solceller_manader.csv"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
}

async function renderSolarOrder() {                      // #430: i vilken ordning överskottet går till lasterna
  const box = document.getElementById("solarorder"); if (!box) return;
  let d; try { d = await api("api/solar-order"); } catch (e) { box.querySelector(".note").textContent = e.message; return; }
  const ICO = { battery: "🔋", ev: "🚗", spa: "🛁", hotwater: "🚿", house: "🏠" };
  let order = d.order.slice();
  const draw = () => {
    box.innerHTML = `<h2>☀️ Ordning för solöverskott</h2>
      <div class="note">Överst får överskottet först. En last längre ned startar bara när ingen last ovanför vill ha överskottet eller redan tar sin del. Standard är EnergyWizards inbyggda ordning.</div>
      <div style="display:grid;gap:6px;margin-top:10px">${order.map((k, i) => `<div style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--line);border-radius:10px">
        <span style="width:22px;text-align:right;color:var(--mut)">${i + 1}.</span><span style="flex:1;min-width:0">${ICO[k] || ""} <span>${esc(d.names[k] || k)}</span></span>
        <button class="icobtn so-up" data-i="${i}" ${i === 0 ? "disabled" : ""} aria-label="Upp">▲</button><button class="icobtn so-dn" data-i="${i}" ${i === order.length - 1 ? "disabled" : ""} aria-label="Ned">▼</button></div>`).join("")}</div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px"><button class="icobtn" id="so-save">Spara</button><button class="icobtn" id="so-reset">Standardordning</button></div>`;
    box.querySelectorAll(".so-up").forEach((b) => b.onclick = () => { const i = +b.dataset.i; [order[i - 1], order[i]] = [order[i], order[i - 1]]; draw(); });
    box.querySelectorAll(".so-dn").forEach((b) => b.onclick = () => { const i = +b.dataset.i; [order[i + 1], order[i]] = [order[i], order[i + 1]]; draw(); });
    box.querySelector("#so-reset").onclick = () => { order = d.default.slice(); draw(); };
    box.querySelector("#so-save").onclick = async () => { try { const r = await postJSON("api/solar-order", { order }); toast(r.message || "Sparat"); } catch (e) { toast(e.message); } };
  };
  draw();
}

async function renderSolarForecastSettings() {
  const root = document.getElementById("solarforecastsettings");
  if (!root) return;
  try {
    const d = await api("api/solar-forecast-settings");
    if (!root.isConnected) return;
    const statuses = {disabled: "Husets egen prognos används", ready: "Solcast-data finns tillgängliga",
      partial: "Delvis Solcast-data; husets prognos används där data saknas",
      unavailable: "Solcast-data saknas eller är för gamla; husets prognos används",
      conflict: "Överlappande prognoser stämmer inte överens; husets prognos används"};
    const candidates = new Map(d.candidates.map(c => [c.entity, c.name]));
    d.entities.forEach(e => { if (!candidates.has(e)) candidates.set(e, e); });
    root.innerHTML = `<h2>📈 Källa för solprognosen</h2>
      <label for="solarforecastsource">Prognoskälla</label>
      <select id="solarforecastsource"><option value="internal">Husets egen prognos</option><option value="solcast_ha">Solcast via Home Assistant</option></select>
      <div class="note" style="margin-top:8px">${statuses[d.status] || statuses.unavailable}</div>
      <div class="note" style="margin-top:8px">Välj de sammanlagda dygnssensorerna för idag, imorgon och kommande dagar. Välj inte både totalsensorer och enskilda takytor.</div>
      <div id="solarforecastentities" style="margin-top:8px;display:grid;gap:8px">
        ${[...candidates].map(([entity, name]) => `<label><input type="checkbox" value="${esc(entity)}" ${d.entities.includes(entity) ? "checked" : ""}> <span data-noi18n>${esc(name)} <small>${esc(entity)}</small></span></label>`).join("") || `<div class="note">Inga detaljerade Solcast-sensorer hittades i Home Assistant.</div>`}
      </div>
      <button class="icobtn" id="savesolarforecast" style="margin-top:12px">Spara prognoskälla</button>
      <details style="margin-top:14px" ${!candidates.size ? "open" : ""}><summary>Så ställer du in Solcast</summary>
        <ol class="note" style="line-height:1.6">
          <li>Skapa ett Solcast-konto och konfigurera dina takytor, panelernas effekt, riktning och lutning.</li>
          <li>Installera Solcast PV Solar Forecast i Home Assistant via HACS och lägg till integrationen under Inställningar → Enheter och tjänster.</li>
          <li>Ange Solcast-nyckeln i Home Assistant. Nyckeln ska inte anges i EnergyWizard.</li>
          <li>Aktivera detaljerade prognosattribut i integrationens alternativ och kontrollera att dygnssensorerna har detailedForecast eller detailedHourly.</li>
          <li>Låt HA-integrationen sköta uppdateringar och API-gränser. EnergyWizard läser bara data som redan finns i Home Assistant.</li>
          <li>Välj Solcast via Home Assistant ovan, markera dygnssensorerna och spara.</li>
        </ol>
        <a href="https://github.com/BJReplay/ha-solcast-solar#installation" target="_blank" rel="noopener">Installationsguide för Solcast-integrationen</a>
        <span> · </span><a href="https://hacs.xyz/docs/use/" target="_blank" rel="noopener">Kom igång med HACS</a>
        <div class="note" style="margin-top:8px">Om data saknas, är äldre än 36 timmar eller inte täcker en tidsperiod används husets befintliga prognos för den perioden. Uppmätt solel påverkas inte.</div>
      </details>`;
    const source = root.querySelector("#solarforecastsource");
    source.value = d.source;
    const refresh = () => root.querySelectorAll('input[type="checkbox"]').forEach(el => { el.disabled = source.value !== "solcast_ha"; });
    source.onchange = refresh;
    refresh();
    root.querySelector("#savesolarforecast").onclick = async () => {
      const button = root.querySelector("#savesolarforecast");
      button.disabled = true;
      try {
        await postJSON("api/solar-forecast-settings", {source: source.value,
          entities: [...root.querySelectorAll('input[type="checkbox"]:checked')].map(el => el.value)});
        toast("Prognoskällan är sparad");
        await renderSolarForecastSettings();
      } catch (e) { toast(e.message); button.disabled = false; }
    };
  } catch (e) {
    if (root.isConnected) root.innerHTML = `<h2>📈 Källa för solprognosen</h2><div class="note">${esc(e.message)}</div>`;
  }
}

let econPeriod = "today";
let econHistKey = "";
let econSupportRetried = false;

function econSavedTile(t, money) {
  const support = t.support_kr ? t.support_kr : 0;
  const pending = t.support_pending ? (support ? `<span>En månad saknade spotpris och är inte med.</span>` : `<span>Elstödet är inte inräknat än.</span>`) : "";
  if (t.saved_kr == null && !support) return statTile("🎯 Sparat genom tajmning", "–", pending);
  if (!support) {
    const pct = t.pct != null ? `${t.pct.toFixed(0)} % billigare än ett vanligt hushåll` : "";
    return statTile("🎯 Sparat genom tajmning", (t.saved_kr >= 0 ? "+" : "") + money(t.saved_kr), [pct, pending].filter(Boolean).join(" · "));
  }
  const sum = (t.saved_kr || 0) + support;
  const sub = `<span>tajmning</span> <span data-noi18n>${money(t.saved_kr || 0)}</span> · <span>uppskattat elstöd</span> <span data-noi18n>${money(support)}</span>${pending ? " · " + pending : ""}`;
  return statTile("🎯 Sparat", (sum >= 0 ? "+" : "") + money(sum), sub);
}

// Pris & komfort (smartbox/comfort_scorecard.py): betalt snittpris och komforten sida vid sida, 7 och 30 dygn och de 30 före.
function econComfortCard(c) {
  if (!c) return "";
  const cols = [["week", "7 dagar"], ["month", "30 dagar"], ["before", "30 dagar innan"]];
  const price = (v) => v == null ? "–" : fmtKrOre(v);
  const pct = (v) => fmt(v, 1, " %");
  const hours = (v) => fmt(v, 1, " h");
  const signedKr = (v) => v == null ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(Math.round(v)).toLocaleString("sv-SE")} ${moneyUnit()}`;
  const auxCost = (v) => v == null ? "–" : (v > 0 ? `−${Math.round(v).toLocaleString("sv-SE")} ${moneyUnit()}` : `0 ${moneyUnit()}`);
  const rows = [
    ["Betalt snittpris", (p) => price(p.paid_avg)],
    ["Dygnsmedel", (p) => price(p.flat_avg)],
    ["Vanligt hushåll", (p) => price(p.profile_avg)],
    ["Lägre än dygnsmedel", (p) => pct(p.below_flat_pct)],
    ["Sparat på tajmning", (p) => signedKr(p.timing_kr)],
    ["Elpatron merkostnad", (p) => auxCost(p.aux_extra_kr)],
    ["Nettobesparing", (p) => `<b>${signedKr(p.net_saved_kr)}</b>`],
    ["Tid i komfortbandet", (p) => pct(p.in_band_pct)],
    ["Tid under golvet", (p) => hours(p.below_h)],
    ["Tid över taket", (p) => hours(p.above_h)],
    ["Varmvatten under 40 °C", (p) => hours(p.water_low_h)],
    ["Elpatron i dyr el", (p) => fmt(p.aux_expensive_h, 0, " h")],
  ];
  const head = cols.map(([, label]) => `<th style="text-align:right;padding:4px 6px;white-space:nowrap">${label}</th>`).join("");
  const body = rows.map(([label, f]) => `<tr><td style="padding:4px 6px">${label}</td>${cols.map(([k]) => `<td style="text-align:right;padding:4px 6px;white-space:nowrap;font-variant-numeric:tabular-nums" data-noi18n>${c[k] ? f(c[k]) : "–"}</td>`).join("")}</tr>`).join("");
  const band = `<span data-noi18n>${fmt(c.indoor_min, 1, "")}–${fmt(c.indoor_max, 1, " °C")}</span>`;
  return `<div class="card" style="margin-bottom:16px"><h2>⚖️ Pris och komfort</h2>
    <div class="note"><span>Betalade vi mindre utan att huset blev kallare? Spotpris med tidstariff, inklusive moms.</span> <span>Komfortbandet</span> ${band}. <span>Innetemperaturen är medianen av rumsgivarna.</span> <span>Elpatron merkostnad är extra el jämfört med kompressorns COP och dras av i nettobesparingen.</span></div>
    <div style="overflow-x:auto;margin-top:8px"><table style="width:100%;border-collapse:collapse;font-size:clamp(.8rem,2.9vw,.92rem)"><thead><tr><th></th>${head}</tr></thead><tbody>${body}</tbody></table></div></div>`;
}

function electricitySupportHtml(d) {
  if (!d.available) return '<div class="note">Elstödet kan inte beräknas just nu.</div>';
  const amount = d.estimate_kr == null ? "" : `<div><b>${fmt(d.estimate_kr, 2, " kr")}</b></div>`;
  const partial = d.imported_kwh != null && d.coverage < 1
    ? `<div class="note"><span>Mättäckning</span> <span data-noi18n>${fmt(d.coverage * 100, 1, " %")}</span>. <span>Luckor i nätimporten har inte räknats upp.</span></div>` : "";
  return `${amount}
    <div class="note"><span>Spotmedel hittills utan moms</span> <span data-noi18n>${fmt(d.spot_average, 3, " kr/kWh")}</span></div>
    <div class="note"><span>Uppmätt nätimport</span> <span data-noi18n>${fmt(d.imported_kwh, 1, " kWh")}</span></div>
    ${partial}${d.estimate_kr == null ? '<div class="note">Elstödet kan inte beräknas just nu.</div>' : ""}`;
}

function arbitragePairHtml(pair) {
  if (!pair) return '<div class="note">Inget prispar hittades för de kommande 24 timmarna.</div>';
  const when = value => new Date(value).toLocaleString(({sv:"sv-SE", en:"en-GB", cs:"cs-CZ"})[window.I18N?.lang] || "sv-SE", {
    timeZone: "Europe/Stockholm", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
  });
  return `<div><span>Köp</span> <b data-noi18n>${esc(when(pair.buy_start))}</b> · <span data-noi18n>${fmt(pair.buy_spot, 2, " kr/kWh")}</span>
    · <span>Sälj</span> <b data-noi18n>${esc(when(pair.sell_start))}</b> · <span data-noi18n>${fmt(pair.sell_spot, 2, " kr/kWh")}</span></div>
    <div class="note">Spotpriser utan moms</div>
    <div class="note"><span>Köpkostnad inklusive avgifter</span> <span data-noi18n>${fmt(pair.buy_cost, 2, " kr/kWh")}</span>
      · <span>Nettointäkt från export</span> <span data-noi18n>${fmt(pair.sell_income, 2, " kr/kWh")}</span></div>
    <div class="note"><span>Slitage per köpt kWh</span> <span data-noi18n>${fmt(pair.wear_kr, 2, " kr")}</span></div>
    <div><span>Marginal utan stöd per köpt kWh</span> <b data-noi18n>${fmt(pair.margin, 2, " kr")}</b></div>
    <div class="note"><span>Nödvändig nettointäkt utan stöd</span> <span data-noi18n>${fmt(pair.break_even_sell, 2, " kr/kWh")}</span></div>
    ${pair.margin_with_credit == null ? "" : `
      <div><span>Marginal med uppskattat stöd per köpt kWh</span> <b data-noi18n>${fmt(pair.margin_with_credit, 2, " kr")}</b></div>
      <div class="note"><span>Nödvändig nettointäkt med stöd</span> <span data-noi18n>${fmt(pair.break_even_sell_with_credit, 2, " kr/kWh")}</span></div>`}`;
}

async function mountArbitragePreview() {
  const panel = document.getElementById("arbitrage-preview");
  if (!panel) return;
  try {
    const d = await api("api/economy/arbitrage");
    if (!panel.isConnected) return;
    const status = {
      outside_period: "Högkostnadsskyddet gäller inte denna månad. Ordinarie priser används.",
      missing: "Underlaget för elstöd saknas. Ordinarie priser används.",
      estimate: "Scenariot förutsätter att laddningen berättigar till elstöd och att det finns utrymme under taket.",
    }[d.credit_status];
    panel.innerHTML = `<div class="note">Rådgivande analys av publicerade priser de närmaste 24 timmarna.</div>
      ${d.writable ? `<form style="display:flex;gap:10px;flex-wrap:wrap;margin:8px 0">
        <label><input type="checkbox" role="switch" name="enabled"${d.enabled ? " checked" : ""}> Visa arbitrageanalys</label>
        <label><input type="checkbox" role="switch" name="support"${d.mode === "support" ? " checked" : ""}> Inkludera uppskattat högkostnadsskydd</label>
        <button class="icobtn" type="submit">Spara</button><span class="note" role="status"></span>
      </form>` : ""}
      ${d.enabled ? arbitragePairHtml(d.pair) : ""}
      ${status ? `<div class="note">${esc(status)}</div>` : ""}
      ${d.credit_status === "estimate" && d.coverage < 1 ? `<div class="note"><span>Mättäckning</span> <span data-noi18n>${fmt(d.coverage * 100, 1, " %")}</span></div>` : ""}`;
    const form = panel.querySelector("form");
    if (form) form.onsubmit = async event => {
      event.preventDefault();
      const button = form.querySelector("button");
      button.disabled = true;
      try {
        await postJSON("api/economy/arbitrage", {enabled: form.elements.enabled.checked, mode: form.elements.support.checked ? "support" : "standard"});
        panel.textContent = "Laddar…";
        await mountArbitragePreview();
      } catch (_) {
        form.querySelector("[role=status]").textContent = "Kunde inte spara.";
        button.disabled = false;
      }
    };
  } catch (_) {
    panel.textContent = "Kunde inte läsa arbitrageanalysen.";
  }
}

async function renderEkonomi() {
  const d = await loadPage("api/economy", (d) => {
    const longView = econPeriod === "months" || econPeriod === "years";
    const buckets = longView ? ((d.history && d.history[econPeriod]) || []) : [];
    const picked = longView ? (buckets.find((b) => b.key === econHistKey) || buckets[buckets.length - 1] || null) : null;
    const m = longView ? (picked ? picked.money : { cost: null, income: null, net: null, bought_kwh: null, sold_kwh: null, avg_paid: null, avg_sold: null }) : d.money[econPeriod];
    const t = longView ? (picked ? picked.timing : { saved_kr: null, pct: null }) : (d.timing[econPeriod] || {});
    const sym = d.symbol || "kr";
    const money = (v) => v == null ? "–" : `${v.toFixed(v >= 100 || v <= -100 ? 0 : 2).replace(".", ",")} ${sym}`;
    const chip = (k, label) => `<button class="icobtn" data-econ="${k}"${k === econPeriod ? ` style="border-color:var(--acc);color:var(--acc)"` : ""}>${label}</button>`;
    const label = longView ? (picked ? picked.key : "") : { today: "idag", week: "senaste 7 dagarna", month: "den här månaden", all: "sedan start" }[econPeriod];
    const picker = longView ? `<div style="margin:0 0 12px"><label class="note" for="econhist">${econPeriod === "months" ? "Månad" : "År"}</label>
      <select id="econhist" style="margin-left:8px">${buckets.map((b) => {
        const empty = !b.money.days && !b.timing.days;
        return `<option value="${esc(b.key)}"${picked && b.key === picked.key ? " selected" : ""}>${esc(b.key)}${empty ? " · Ingen mätdata" : ""}</option>`;
      }).join("") || `<option value="">${d.history && d.history.pending ? "Räknar ut månader och år…" : "Ingen mätdata"}</option>`}</select>
      <div class="note">Köpt och såld el, och vad tajmningen sparat, månad för månad och år för år.</div></div>` : "";
    const costTitle = longView ? (econPeriod === "months" ? "Kostnad per månad" : "Kostnad per år") : "Kostnad per dag";
    const saveTitle = longView ? (econPeriod === "months" ? "Sparat per månad" : "Sparat per år") : "Sparat per dag";
    const costNote = longView
      ? "Köpt el inklusive moms, nätavgift och skatt, minus såld el. Tom stapel betyder att perioden saknar mätdata."
      : "Köpt el inklusive moms, nätavgift och skatt, minus såld el. Senaste 31 dagarna.";
    // #510: snittet på köpt el är inklusive avgifter. Lägst/snitt/högst måste vara samma bas,
    // annars kan snittet se högre ut än dagens högsta (det var bara spotpriset).
    const paidSub = (buy, spot) => {
      if (buy == null && spot == null) return "";
      const differs = buy != null && spot != null && Math.abs(buy - spot) >= 0.005;
      return differs ? `<span>inklusive avgifter</span> · <span>spotpris</span> <span data-noi18n>${fmtKrOre(spot)}</span>` : "spotpris";
    };
    const paidTile = (icon, name, buy, spot) => statTile(`${icon} ${name}`, fmtKrOre(buy != null ? buy : spot) + "/kWh", paidSub(buy, spot));
    const avgPaid = m.avg_paid == null ? "" : ` · <span>snittpris inklusive avgifter</span> <span data-noi18n>${m.avg_paid.toFixed(2).replace(".", ",")} ${sym}/kWh</span>`;
    const avgSold = m.avg_sold == null ? "" : ` · <span>snittpris</span> <span data-noi18n>${m.avg_sold.toFixed(2).replace(".", ",")} ${sym}/kWh</span>`;
    return `
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">${chip("today", "Idag")}${chip("week", "7 dagar")}${chip("month", "Månad")}${chip("all", "Totalt")}${chip("months", "Månader")}${chip("years", "År")}</div>
    ${picker}
    <div class="grid" style="margin-bottom:16px">
      ${statTile("🧾 Köpt el", money(m.cost), `${fmt(m.bought_kwh, 1, " kWh")}${avgPaid}`)}
      ${statTile("☀️ Såld el", money(m.income), `${fmt(m.sold_kwh, 1, " kWh")}${avgSold}`)}
      ${statTile("💰 Netto", money(m.net), econPeriod === "all" ? `köpt minus sålt · ${m.days} dagar med data` : "köpt minus sålt")}
      ${econSavedTile(t, money)}
    </div>
    ${econComfortCard(d.comfort)}
    ${d.electricity_support_area ? `<div class="card" style="margin-bottom:16px">
      <h2><span>Uppskattat elstöd denna månad</span> · <span data-noi18n>${esc(d.electricity_support_area)}</span></h2>
      <div class="note"><span>En uppskattning enligt regeringens förslag. Eventuellt stöd betalas ut separat.</span>
        <span>Spotpriser från</span> <a href="https://www.elprisetjustnu.se/elpris-api" target="_blank" rel="noopener">Elpriset just nu</a>.</div>
      <div id="electricity-support-result" aria-live="polite" style="margin-top:8px"></div>
      <button class="icobtn" id="electricity-support-calculate" style="margin-top:8px">Beräkna elstöd</button>
    </div>` : ""}
    <div class="card" style="margin-bottom:16px">
      <h2>Batteriarbitrage</h2><div id="arbitrage-preview">Laddar…</div>
    </div>
    <div class="card" style="margin-bottom:16px"><h2>💸 ${costTitle}</h2>
      <div class="note">${costNote}</div>
      <div id="econcostbars" style="height:220px;margin-top:10px"></div></div>
    <div class="card" style="margin-bottom:16px"><h2>📊 ${saveTitle}</h2><div class="note">Jämfört med ett vanligt hushåll utan styrning, inkl. moms. Grönt = billigare, rött = dyrare.</div><div id="econsavingsbars" style="height:220px;margin-top:10px"></div></div>
    <div class="grid" style="margin-bottom:16px">
      ${statTile("💸 Elpris just nu", fmtKrOre(d.price) + "/kWh", "spotpris")}
      ${paidTile("📉", "Lägst idag", d.price_buy_min, d.price_min)}
      ${paidTile("📊", "Snitt idag", d.price_buy_avg, d.price_avg)}
      ${paidTile("📈", "Högst idag", d.price_buy_max, d.price_max)}
    </div>
    <div class="card"><h2>Elpris senaste dygnet</h2><div id="econpricechart" style="height:240px;margin-top:10px"></div></div>
    <div class="note" style="margin-top:10px">Beloppen räknas minut för minut med dina inställningar under Inställningar → Elpris och avgifter (${esc(label)}).${econPeriod === "all" && m.since ? ` <span data-noi18n>(${esc(m.since)})</span>` : ""}</div>`;
  });
  if (!d) return;
  mountArbitragePreview();
  if (d.timing && d.timing.support_pending && !econSupportRetried) {
    econSupportRetried = true;
    setTimeout(() => { if (document.getElementById("electricity-support-calculate") || document.getElementById("econcostbars")) renderEkonomi(); }, 4000);
  }
  const supportButton = document.getElementById("electricity-support-calculate");
  if (supportButton) supportButton.onclick = async () => {
    const result = document.getElementById("electricity-support-result");
    supportButton.disabled = true;
    result.textContent = "Laddar…";
    try {
      result.innerHTML = electricitySupportHtml(await api("api/economy/electricity-support"));
    } catch (_) {
      result.textContent = "Elstödet kan inte beräknas just nu.";
    } finally {
      supportButton.disabled = false;
    }
  };
  document.querySelectorAll("[data-econ]").forEach((b) => b.onclick = () => { econPeriod = b.dataset.econ; econHistKey = ""; renderEkonomi(); });
  const histSel = document.getElementById("econhist");
  if (histSel) histSel.onchange = () => { econHistKey = histSel.value; renderEkonomi(); };
  if (d.price_24h) lineChart("econpricechart", d.price_24h, { step: "end", unit: moneyUnit() + "/kWh", decimals: 2 });
  const longView = econPeriod === "months" || econPeriod === "years";
  const pickBar = (r) => { if (!r || !r.day) return; econHistKey = r.day; renderEkonomi(); };
  if (longView) {
    const buckets = (d.history && d.history[econPeriod]) || [];
    const points = buckets.map((b) => ({
      day: b.key, label: b.key,
      net: b.money.days ? b.money.net : null, cost: b.money.cost, bought_kwh: b.money.bought_kwh, income: b.money.income,
      saved_kr: b.timing.days ? b.timing.saved_kr : null,
    }));
    costBars("econcostbars", points, d.symbol || "kr", pickBar);
    savingsBars("econsavingsbars", points, 220, pickBar);
  } else {
    costBars("econcostbars", d.money_days || [], d.symbol || "kr");
    api("api/savings").then((sv) => { if (sv.ok) savingsBars("econsavingsbars", sv.days, 220); }).catch(() => {});
  }
}

// Fasström i A mot huvudsäkringen: full stapel = 150 % av säkringen, gul från 80 %, röd över säkringen (#130)
function phaseBar(name, amps, fuse) {
  if (amps == null) return barRow(name, 0, "–");
  const color = amps > fuse ? "#e5484d" : amps > fuse * 0.8 ? "#f5a524" : null;
  return barRow(name, amps / (fuse * 1.5) * 100, fmt(amps, 1, " A"), color);
}

// ---------- Logg: allt installationen läst, beslutat, skickat och fått för fel (smartbox/ew_journal.py) ----------
let loggF = { hours: 6, lvl: "", src: "", q: "" };
let loggTimer = null;                 // #154: Live-uppdatering medan Logg-fliken är öppen
const loggLive = () => { try { return localStorage.getItem("ewLoggLive") !== "0"; } catch (e) { return true; } };
const LVL_COL = { fel: "var(--bad, #ef4444)", varning: "var(--warn, #f59e0b)", notis: "#a78bfa", info: "var(--mut)" };
async function renderLogg() {
  const main = document.getElementById("main");
  const sel = (id, opts, cur) => `<select id="${id}">${opts.map(([v, t]) => `<option value="${esc(v)}"${String(cur) === String(v) ? " selected" : ""}>${t}</option>`).join("")}</select>`;
  main.innerHTML = `<div class="card" style="margin-bottom:16px">
      <h2>📜 Logg</h2>
      <div class="note">Allt EnergyWizard läser in, bestämmer (med orsak), skickar till dina enheter, aviserar och får för fel - från motorn, appen och webben. Sparas i ditt hus i två veckor. Den lämnar huset bara när du skickar den, eller när en administratör ber om den fullständiga loggen (Inställningar kan kräva ditt godkännande först).</div>
      <div id="lgreq"></div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;align-items:center">
        ${sel("lgh", [[1, "Senaste timmen"], [6, "6 timmar"], [24, "Dygnet"], [72, "3 dygn"], [336, "14 dygn"]], loggF.hours)}
        ${sel("lgl", [["", "Alla nivåer"], ["fel", "Fel"], ["varning", "Varningar"], ["notis", "Notiser"], ["info", "Info"]], loggF.lvl)}
        ${sel("lgs", [["", "Alla delar"], ["motor", "Motorn"], ["app", "Appen"], ["webb", "Webben"]], loggF.src)}
        <input id="lgq" type="search" placeholder="Sök (t.ex. batteri, Easee, ❌)" value="${esc(loggF.q)}" style="flex:1 1 180px;min-width:0">
        <label style="display:flex;gap:6px;align-items:center;font-size:.85rem;white-space:nowrap"><input type="checkbox" id="lglive"${loggLive() ? " checked" : ""}> Live (10 s)</label>
        <button class="icobtn" id="lgdl">⬇️ Ladda ner (2 dygn)</button>
        <button class="icobtn" id="lgsend">📨 Skicka felsökningsinfo</button><div class="note" id="lgref" style="width:100%"></div>
      </div>
      <div class="note" id="lgts" style="margin-top:6px;font-size:.8rem"></div></div>
    <div class="card"><div id="lgrows" class="note">Laddar…</div></div>`;
  const load = async () => {
    loggF = { hours: +document.getElementById("lgh").value, lvl: document.getElementById("lgl").value, src: document.getElementById("lgs").value, q: document.getElementById("lgq").value };
    const qs = new URLSearchParams({ hours: loggF.hours, lvl: loggF.lvl, src: loggF.src, q: loggF.q, limit: 800 });
    let d; try { d = await api("api/journal?" + qs); } catch (e) { document.getElementById("lgrows").textContent = e.message; return; }
    const box = document.getElementById("lgrows");
    if (!box) return;                                  // fliken lämnad medan hämtningen pågick
    const ts = document.getElementById("lgts"); if (ts) ts.textContent = "Uppdaterad " + new Date().toLocaleTimeString("sv-SE");
    if (!d.rows.length) { box.innerHTML = `<div class="note">Inget i loggen för det urvalet.</div>`; return; }
    box.classList.remove("note");
    box.innerHTML = d.rows.map((r) => `<div style="display:flex;flex-wrap:wrap;column-gap:10px;padding:6px 0;border-top:1px solid var(--line);font-size:.85rem">
        <span style="flex:0 0 auto;font-variant-numeric:tabular-nums;color:var(--mut)">${esc(new Date(r.ts).toLocaleString("sv-SE", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }))}</span>
        <span style="flex:0 0 auto;color:${LVL_COL[r.lvl] || "var(--mut)"};font-weight:600">${esc(r.lvl)}</span>
        <span style="flex:0 0 auto;color:var(--mut)">${esc(r.src)} · ${esc(r.mod)}</span>
        <span style="flex:1 1 100%;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere">${esc(r.msg)}</span></div>`).join("")
      + (d.rows.length >= 800 ? `<div class="note" style="margin-top:8px">Visar de 800 senaste - snäva in med sök eller nivå.</div>` : "");
  };
  ["lgh", "lgl", "lgs"].forEach((id) => document.getElementById(id).onchange = load);
  let t = null; document.getElementById("lgq").oninput = () => { clearTimeout(t); t = setTimeout(load, 350); };
  document.getElementById("lgdl").onclick = () => { location.href = "api/journal/download?days=2"; };
  // #559: skickar den sanerade loggen till utvecklarna och visar en referens att skriva i ärendet (loggen läggs aldrig publikt)
  api("api/support-approval").then((d) => paintLogRequest(document.getElementById("lgreq"), d)).catch(() => {});
  document.getElementById("lgsend").onclick = async () => {
    if (!confirm("Skickar loggen (2 dygn, sanerad) till EnergyWizards utvecklare. Den raderas efter 7 dagar och kan bara läsas av dem. Du får en referens att skriva i ärendet. Fortsätta?")) return;
    toast("Skickar…");
    try { const r = await postJSON("api/support/send", {}); document.getElementById("lgref").innerHTML = `Skickat. Din referens: <b data-noi18n>${esc(r.ref)}</b> (skriv den i ärendet).`; }
    catch (e) { toast("Kunde inte skicka felsökningsinfon"); }
  };
  // Live: hämta om var 10:e sekund så länge Logg-fliken är öppen, webbläsarfliken syns och Live är ikryssat
  document.getElementById("lglive").onchange = (e) => { try { localStorage.setItem("ewLoggLive", e.target.checked ? "1" : "0"); } catch (_) {} if (e.target.checked) load(); };
  clearInterval(loggTimer);
  loggTimer = setInterval(() => {
    const live = document.getElementById("lglive");
    if (currentPage !== "logg" || !live) { clearInterval(loggTimer); return; }
    if (live.checked && !document.hidden) load();
  }, 10000);
  load();
  api("api/historylog").then((log) => {
    if (currentPage !== "logg" || !log || !log.ok) return;
    const main = document.getElementById("main");
    if (!main || document.getElementById("histlog")) return;
    const rows = (log.entries || []).map(e => `<div class="logrow"><div class="t">${new Date(e.ts).toLocaleString("sv-SE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</div><div>${e.user ? `<b>${esc(e.user)}:</b> ` : ""}${esc(e.text || "")}</div></div>`).join("");
    main.insertAdjacentHTML("beforeend", `<div class="card" id="histlog" style="margin-top:16px"><h2>📜 Händelser</h2>
      <div class="note">Det som skrivits i husets logg.</div>
      <div class="loglist">${rows || `<div class="note">Inget loggat än.</div>`}</div></div>`);
  }).catch(() => {});
}

// Effektavgift efter månadens högsta timmar (#141, Norges effektledd m.fl.)
async function mountCapacityTariff(slotId) {
  const slot = document.getElementById(slotId);
  if (!slot) return;
  let d; try { d = await api("api/capacity-tariff"); } catch (e) { return; }
  if (!d.ok) return;
  const st = d.status || {}, kw = (v) => v == null ? "–" : String(Math.round(v * 10) / 10).replace(".", ",") + " kW";
  slot.innerHTML = `<div class="card" style="margin-top:16px">
    <h2>📊 Effektavgift efter högsta timmar</h2>
    <div class="note">För nätbolag som tar betalt efter snittet av månadens högsta timmar i trappsteg (Norges effektledd, vissa svenska nätbolag). Då ersätter den här den fasta effektgränsen: varje timme får gå så högt som möjligt utan att snittet går upp ett steg.</div>
    <div class="togglerow" style="margin-top:8px"><span>Använd effektavgift efter högsta timmar</span><label class="switch"><input type="checkbox" id="ctOn" ${d.enabled ? "checked" : ""}><span class="slider"></span></label></div>
    <div class="numfield" style="margin-top:8px;flex-wrap:wrap;gap:8px">Antal timmar <input type="number" id="ctN" min="1" max="10" value="${esc(d.top_n)}" style="width:64px">
      <label style="display:flex;align-items:center;gap:6px"><input type="checkbox" id="ctDist" ${d.distinct_days ? "checked" : ""}> på olika dygn</label></div>
    <div class="numfield" style="margin-top:8px">Trappsteg (kW) <input type="text" id="ctSteps" value="${esc((d.steps || []).join(", "))}" style="flex:1;min-width:0"></div>
    <div class="numfield" style="margin-top:8px">Natt (22–06) räknas som <input type="number" id="ctNight" min="0" max="100" step="5" value="${esc(Math.round((d.night_weight ?? 1) * 100))}" style="width:72px"> % <span class="note">(100 = ingen viktning; vissa nätägare räknar natten som hälften)</span></div>
    <div class="numfield" style="margin-top:8px">Sikta på steget upp till <input type="number" id="ctTarget" step="1" value="${esc(d.target_kw ?? "")}" style="width:80px"> kW <span class="note">(tomt = det steg du redan är i)</span></div>
    <button class="icobtn" id="ctSave" style="margin-top:10px">Spara</button>
    <div class="note" style="margin-top:12px">Just nu: snitt ${kw(st.avg_kw)} (steg ${kw(st.step && st.step[0])}–${kw(st.step && st.step[1])}) · gräns för den här timmen <b>${kw(st.limit_kw)}</b>${st.free_below_kw ? ` · under ${kw(st.free_below_kw)} påverkar inte avgiften alls` : ""}</div>
    <div class="note">Månadens högsta: ${(st.top_days || []).map(([dd, k]) => `${esc(dd.slice(5))} ${kw(k)}`).join(" · ") || "–"}</div>
  </div>`;
  document.getElementById("ctSave").onclick = async () => {
    try {
      await postJSON("api/capacity-tariff", { enabled: document.getElementById("ctOn").checked, top_n: +document.getElementById("ctN").value,
        distinct_days: document.getElementById("ctDist").checked, steps: document.getElementById("ctSteps").value.split(/[;,\s]+/).filter(Boolean),
        target_kw: document.getElementById("ctTarget").value, night_weight_pct: document.getElementById("ctNight").value });
      toast("Sparat"); mountCapacityTariff(slotId);
    } catch (e) { toast(e.message); }
  };
}

const _MONTHS = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
const _YEAR_SOURCE = { measured: "Uppmätt", entered: "Inskriven", mixed: "Båda" };
function yearUseHtml(d) {
  const years = d.years && d.years.length ? d.years : [d.year];
  const buttons = years.map((y) => `<button type="button" data-y="${y}" class="${y === d.year ? "on" : ""}">${y}</button>`).join("");
  const forecast = d.forecast
    ? (d.forecast.low === d.forecast.high
      ? `${fmt(d.forecast.low, 0, " kWh")}<div class="l">Ett tidigare år, så det finns inget spann än.</div>`
      : `${fmt(d.forecast.low, 0, "")}–${fmt(d.forecast.high, 0, " kWh")}`)
    : "–";
  const cell = (v) => v == null ? "–" : fmt(v, 0, "");
  const money = (cost) => {
    if (!cost) return "";
    const bits = [];
    if (cost.bought_kwh != null) bits.push(fmt(cost.bought_kwh, 1, " köpt"));
    if (cost.cost_kr != null) bits.push(fmt(cost.cost_kr, 2, " kr"));
    return bits.length ? `<div class="note">${bits.join(" · ")}</div>` : "";
  };
  const partCell = (kwh, cost) => (kwh == null && !money(cost)) ? "–" : `${cell(kwh)}${money(cost)}`;
  const partLabel = (kwh, cost) => {
    if (kwh == null) return "–";
    return fmt(kwh, 0, " kWh") + (cost && cost.cost_kr != null ? " · " + fmt(cost.cost_kr, 2, " kr") : "");
  };
  const parts = d.parts || {};
  const costs = parts.costs || {};
  const showHot = (d.months || []).some((m) => m.hot_water_kwh != null) || parts.hot_water_kwh != null;
  // Inget spabad i huset: dölj raden och kolumnen, men visa dem om det ändå finns spabadsdata (inskriven eller uppmätt).
  const showSpa = d.has_spa !== false || (parts.spa_kwh || 0) > 0 || (d.months || []).some((m) => (m.spa_kwh || 0) > 0);
  const rows = (d.months || []).map((m) => {
    const c = m.costs || {};
    return `<tr>
    <td>${_MONTHS[m.month - 1]}</td><td>${cell(m.used_kwh)}</td><td>${cell(m.bought_kwh)}</td>
    <td>${partCell(m.ev_kwh, c.ev)}</td><td>${partCell(m.pump_kwh, c.pump)}</td>${showHot ? `<td>${partCell(m.hot_water_kwh, c.hot_water)}</td>` : ""}
    ${showSpa ? `<td>${partCell(m.spa_kwh, c.spa)}</td>` : ""}<td>${partCell(m.other_kwh, c.other)}</td><td>${m.source ? _YEAR_SOURCE[m.source] || "" : "–"}</td></tr>`;
  }).join("");
  const partKeys = ["ev_kwh", "pump_kwh", "other_kwh"].concat(showSpa ? ["spa_kwh"] : []).concat(showHot ? ["hot_water_kwh"] : []);
  const partSum = partKeys.reduce((s, k) => s + (parts[k] || 0), 0) || 1;
  const winterMark = (m) => m.source === "entered" ? " inskriven" : m.source === "mixed" ? " båda" : "";
  const winter = (d.winters || []).map((w) => `<div class="note">${esc(w.label)}: ${w.months.map((m) => `${_MONTHS[m.month - 1]} ${cell(m.used_kwh)}${winterMark(m)}`).join(" · ")}</div>`).join("");
  const written = d.history_months ? ` ${d.history_months} månader är inskrivna.` : "";
  const form = d.owner ? `<details style="margin-top:12px"><summary>Läs in månader från fakturorna</summary>
      <div class="note" style="margin-top:8px">Ladda ner mallen och fyll i en rad per månad från nätbolagets och elhandlarens fakturor. Det är för tiden innan EnergyWizard mätte, eller för att rätta en månad. Ett ifyllt fält går före mätningen. En tom cell lämnar mätningen orörd och blir inte noll. Du kan också klistra in raderna direkt nedan.</div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;align-items:center"><button class="icobtn" id="yuhtemplate" type="button">⬇️ Ladda ner mall</button>
        <input type="file" id="yuhfile" accept=".csv,.txt,text/csv,text/plain"></div>
      <textarea id="yuhcsv" rows="6" style="width:100%;margin-top:8px;font-family:monospace;font-size:.8rem" placeholder="manad;anvant_kwh;kopt_kwh;elbil_kwh;varmepump_kwh;varmvatten_kwh;spabad_kwh;ovrigt_kwh"></textarea>
      <div class="note" id="yuhmsg" style="margin-top:6px"></div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px"><button class="icobtn" id="yuhcheck" type="button">Kontrollera</button><button class="icobtn" id="yuhload" type="button">Läs in</button>
        <label style="display:flex;gap:6px;align-items:center;font-size:.85rem"><input type="checkbox" id="yuhreplace"> Ersätt alla tidigare inskrivna månader</label></div></details>` : "";
  return `<div class="card" style="margin-bottom:16px">
    <h2>📅 <span>Årets förbrukning</span></h2>
    <div class="seg" id="yearpick" style="margin:8px 0">${buttons}</div>
    <div class="grid">
      ${statTile("Hittills", fmt(d.used_kwh, 0, " kWh"), "använd el")}
      ${statTile("Köpt", fmt(d.bought_kwh, 0, " kWh"))}
      ${statTile("Prognos för hela året", forecast, d.forecast ? "uppskattning" : "")}
    </div>
    <div class="note" style="margin-top:8px">En månad utan uppgift är tom, inte noll. Uppmätt kommer från EnergyWizard. Inskriven kommer från fakturorna och går före mätningen i de fält som är ifyllda. Båda betyder att månaden har både mätning och inskrivna tal. Prognosen är en uppskattning: den jämför årets färdiga månader med samma månader tidigare år och visar lägsta och högsta. Köpt el och kostnad per del följer priset de minuterna EnergyWizard mätte. Saknas priset är kostnaden tom. Varmvatten med egen mätare tas ur övrigt.${written}</div>
    <div style="margin-top:10px">
      ${barRow("🚗 Elbil", (parts.ev_kwh || 0) / partSum * 100, partLabel(parts.ev_kwh, costs.ev))}
      ${barRow("♨️ Värmepump", (parts.pump_kwh || 0) / partSum * 100, partLabel(parts.pump_kwh, costs.pump))}
      ${showHot ? barRow("🚿 Varmvatten", (parts.hot_water_kwh || 0) / partSum * 100, partLabel(parts.hot_water_kwh, costs.hot_water)) : ""}
      ${showSpa ? barRow("🛁 Spabad", (parts.spa_kwh || 0) / partSum * 100, partLabel(parts.spa_kwh, costs.spa)) : ""}
      ${barRow("❓ Övrigt", (parts.other_kwh || 0) / partSum * 100, partLabel(parts.other_kwh, costs.other))}
    </div>
    <div style="overflow-x:auto">
    <table style="width:100%;margin-top:12px;font-size:.85rem;border-collapse:collapse">
      <thead><tr><th></th><th>Använt</th><th>Köpt</th><th>Elbil</th><th>Värmepump</th>${showHot ? "<th>Varmvatten</th>" : ""}${showSpa ? "<th>Spabad</th>" : ""}<th>Övrigt</th><th>Källa</th></tr></thead>
      <tbody>${rows}</tbody></table>
    </div>
    ${form}
    <h2 style="margin-top:14px">Vinter, november till mars</h2>
    ${winter || `<div class="note">Ingen vinter är loggad än.</div>`}
  </div>`;
}
async function mountYearUse(year) {
  const slot = document.getElementById("yearuse");
  if (!slot) return;
  let d;
  try { d = await api("api/consumption-year" + (year ? "?year=" + year : "")); } catch (e) { slot.innerHTML = `<div class="note">${esc(e.message)}</div>`; return; }
  if (!d || !d.ok) { slot.innerHTML = `<div class="note">Kunde inte läsa årets förbrukning.</div>`; return; }
  slot.innerHTML = yearUseHtml(d);
  slot.querySelectorAll("#yearpick button").forEach((b) => { b.onclick = () => mountYearUse(b.dataset.y); });
  const csvBox = slot.querySelector("#yuhcsv");
  if (!csvBox) return;
  const msg = slot.querySelector("#yuhmsg");
  const send = async (preview) => {
    const csv = csvBox.value;
    if (!csv.trim()) { msg.textContent = "Välj en fil eller klistra in raderna först."; return; }
    try {
      const r = await postJSON("api/consumption-year/history", { csv, preview, replace: slot.querySelector("#yuhreplace").checked });
      const errs = (r.errors || []).slice(0, 5).join(" · ");
      const text = (preview ? `${r.rows} månader kan läsas in${r.first ? ` (${r.first} till ${r.last})` : ""}.` : `Läste in ${r.rows} månader.`) + (errs ? " " + errs : "");
      msg.textContent = text;
      if (!preview) { toast(text); mountYearUse(d.year); }
    } catch (e) { msg.textContent = e.message; }
  };
  slot.querySelector("#yuhcheck").onclick = () => send(true);
  slot.querySelector("#yuhload").onclick = () => send(false);
  slot.querySelector("#yuhfile").onchange = (ev) => {
    const f = ev.target.files[0];
    if (!f) return;
    const rd = new FileReader();
    rd.onload = () => { csvBox.value = String(rd.result); send(true); };
    rd.readAsText(f);
  };
  slot.querySelector("#yuhtemplate").onclick = () => {
    const columns = d.csv_columns || ["manad", "anvant_kwh", "kopt_kwh", "elbil_kwh", "varmepump_kwh", "varmvatten_kwh", "spabad_kwh", "ovrigt_kwh"];
    const blob = new Blob(["\ufeff" + columns.join(";") + "\n2024-01;1820,5;1640;210;980;140;0;490\n"], { type: "text/csv" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "arsforbrukning_manader.csv"; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
}
async function renderElforbrukning() {
  const d = await loadPage("api/consumption", (d) => {
    const b = d.breakdown;
    const maxW = b ? Math.max(b.total_w || 0, 1) : 1;
    const fuse = d.fuse_size_a || 25;
    // #765: house_consumption_w är husets TOTALA effekt (sol + nät − batteri, som översiktens flöde),
    // avg_w_tot är värmepumpens el (uppmätt eller schablon). Förut stod pumpen under "Just nu" och
    // totalen under "Hus (bas)", så en vilande pump såg ut som ett hus som drog 0,00 kW.
    return `
    <div class="grid" style="margin-bottom:16px">
      ${statTile("⚡ Hus totalt just nu", fmt(d.house_consumption_w != null ? d.house_consumption_w / 1000 : null, 2, " kW"), "nät + sol − batteri")}
      ${d.has_heat === false ? "" : statTile("♨️ Värmepump nu", fmt(d.avg_w_tot != null ? d.avg_w_tot / 1000 : null, 2, " kW"))}
      ${statTile("📐 Prognos baslast", fmt(d.predicted_base_load_kw, 2, " kW"))}
      ${statTile("🛡️ Effektvakt", d.peak_shaving_active ? badge("warn", "griper in") : badge("on", "normal läge"))}
    </div>
    <div class="card" style="margin-bottom:16px">
      <h2>🔌 Faser <span class="muted" style="font-weight:400;font-size:.8em">(huvudsäkring ${fmt(fuse, 0, " A")}, full stapel = 150 %)</span></h2>
      ${["l1", "l2", "l3"].map((ph) => phaseBar(ph.toUpperCase(), d["avg_w_" + ph], fuse)).join("")}
    </div>
    <div id="yearuse"></div>
    ${b ? `<div class="card">
      <h2>📦 Vad drar strömmen</h2>
      ${d.has_ev === false ? "" : barRow("🚗 Elbil", b.ev_w / maxW * 100, fmt(b.ev_w, 0, " W"))}
      ${d.has_heat === false ? "" : barRow("♨️ Värmepump", b.pump_w / maxW * 100, fmt(b.pump_w, 0, " W"))}
      ${d.has_spa === false ? "" : barRow("🛁 Spabad", b.spa_w / maxW * 100, fmt(b.spa_w, 0, " W"))}
      ${(b.extra || []).map((x) => barRow("🔌 " + esc(x.name), x.w / maxW * 100, fmt(x.w, 0, " W"))).join("")}
      ${barRow("❓ Oförklarat", b.unexplained_w / maxW * 100, fmt(b.unexplained_w, 0, " W"))}
      ${barRow("Σ Totalt", 100, fmt(b.total_w, 0, " W"))}
    </div>` : `<div class="note">Ingen uppdelning loggad än.</div>`}
    <div class="card" style="margin-top:16px">
      <h2>🛡️ Effektvakt (peak shaving)</h2>
      <div class="togglerow"><span>Effektvakt på</span><label class="switch"><input type="checkbox" id="peakenabled" ${d.peak_shaving_enabled ? "checked" : ""}><span class="slider"></span></label></div>
      <div class="numfield${d.peak_shaving_enabled ? "" : " row-disabled"}" style="margin-top:8px" id="peaklimitrow">Gräns: <input type="number" id="peaklimit" step="0.5" min="1" value="${esc(d.power_limit_kw != null ? d.power_limit_kw : "")}"> kW <button class="icobtn" id="peaklimitbtn">Spara</button></div>
    </div>
    <div id="captariffslot"></div>`;
  });
  if (d) {
    mountYearUse();
    document.getElementById("peakenabled").onchange = (e) => postAction("api/settings-action", { key: "peak_shaving_enabled", value: e.target.checked }).then(renderElforbrukning);
    const btn = document.getElementById("peaklimitbtn");
    if (btn) btn.onclick = () => postAction("api/settings-action", { key: "power_limit_kw", value: parseFloat(document.getElementById("peaklimit").value) }).then(renderElforbrukning);
    mountCapacityTariff("captariffslot");
  }
}

async function renderSpabad() {
  const d = await loadPage("api/spa", (d) => `
    <div class="grid" style="margin-bottom:16px">
      ${statTile("🛁 Temperatur", fmt(d.temp, 1, "°C"))}
      ${statTile("🎯 Mål", fmt(d.target, 1, "°C"))}
      ${statTile("🔥 Värmare", d.heater_running ? badge("on", "värmer") : badge("off", "av"))}
      ${statTile("⚡ Effekt", fmt(d.power_w, 0, " W"))}
    </div>
    <div class="card" style="margin-bottom:16px">
      <h2>🎛️ Styrning</h2>
      <div class="togglerow"><span>Tvångsvärme (värm nu, oavsett pris)</span><label class="switch"><input type="checkbox" id="spaforce" ${d.force_heat ? "checked" : ""}><span class="slider"></span></label></div>
      <div class="togglerow"><span>Eco-läge (håll nere temperaturen)</span><label class="switch"><input type="checkbox" id="spaeco" ${d.eco ? "checked" : ""}><span class="slider"></span></label></div>
      <button class="icobtn" id="spaautobtn" style="margin-top:10px">Auto (följ schemat)</button>
    </div>
    <div class="grid" style="margin-bottom:16px">
      <div class="card">
        <h2>🌡️ Temperaturer</h2>
        <div class="note">Som värmepumpens: vad motorn håller badet på i de olika lägena.</div>
        <div class="numfield" style="margin-top:10px;flex-wrap:wrap;gap:10px">
          <label>Normal <input type="number" id="spanormal" step="0.5" min="20" max="40" value="${esc(d.normal_temp ?? "")}"> °C</label>
          <label>Max (minuspris/sol) <input type="number" id="spamax" step="0.5" min="30" max="40" value="${esc(d.max_temp ?? "")}"> °C</label>
          <label>Eco-golv <input type="number" id="spalow" step="0.5" min="10" max="30" value="${esc(d.low_temp ?? "")}"> °C</label>
        </div>
        <div class="note" style="margin-top:6px">Max är aldrig över 40 °C - motorns säkerhetsgräns.</div>
        <button class="icobtn" id="spatempsave" style="margin-top:10px">Spara temperaturer</button>
      </div>
      <div class="card">
        <h2>⏰ Klart till</h2>
        <div class="note">${d.ready_enabled && d.ready_at ? `Aktivt: ${d.ready_at.replace("T", " ")} · ${fmt(d.ready_temp, 1, "°C")}. Motorn värmer på de billigaste timmarna fram till dess.` : "Av - badet följer sitt vanliga läge."}</div>
        <div class="numfield" style="margin-top:10px;flex-wrap:wrap;gap:10px">
          <input type="date" id="spareadyd" value="${esc((d.ready_at || "").slice(0, 10))}">
          <input type="text" inputmode="numeric" maxlength="5" placeholder="TT:MM" autocomplete="off" class="hhmm" id="spareadyt" value="${esc((d.ready_at || "").slice(11, 16))}" style="width:5.6em;text-align:center">
          <input type="number" id="spareadytemp" step="0.5" min="20" max="40" value="${esc(d.ready_temp ?? 38)}"> °C
        </div>
        <div style="display:flex;gap:8px;margin-top:10px"><button class="icobtn" id="spareadysave">Spara</button>${d.ready_enabled ? `<button class="icobtn" id="spareadyoff">Stäng av</button>` : ""}</div>
      </div>
    </div>
    <div class="card" style="margin-bottom:16px"><h2>🗓️ Badtider</h2>
      <div class="seg" id="bathmode" style="margin-bottom:8px"><button data-m="nobath" class="${d.bath_mode === "nobath" ? "on" : ""}">Tider vi inte badar</button><button data-m="bath" class="${d.bath_mode !== "nobath" ? "on" : ""}">Tider vi badar</button></div>
      <div class="note">Tider vi inte badar: då får badet svalna, och det värms på de billigaste timmarna så att det är varmt när tiden tar slut. Hur långt det sjunker räknas fram ur hur fort just ert bad svalnar och värms. Tiden får gå över midnatt, t.ex. 22:00–16:00.</div>
      <div class="note">Tider vi badar: utanför dem får badet svalna och värms upp i tid före nästa badtid. Inga påslagna dagar = badet hålls varmt som idag.</div>
      <div style="display:grid;gap:6px;margin-top:10px">${(d.bath_windows || []).map((w, i) => `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <label style="display:flex;align-items:center;gap:8px;width:118px"><input type="checkbox" class="bathon" data-i="${i}"${w.on ? " checked" : ""}> ${["Måndag", "Tisdag", "Onsdag", "Torsdag", "Fredag", "Lördag", "Söndag"][i]}</label>
        <input type="text" inputmode="numeric" maxlength="5" placeholder="TT:MM" autocomplete="off" class="bathfrom hhmm" data-i="${i}" value="${esc(w.from)}" style="width:5.6em;text-align:center"> – <input type="text" inputmode="numeric" maxlength="5" placeholder="TT:MM" autocomplete="off" class="bathto hhmm" data-i="${i}" value="${esc(w.to)}" style="width:5.6em;text-align:center">
        <span class="note bathnext" data-i="${i}"${w.to <= w.from ? "" : " hidden"}>→ nästa dag</span></div>`).join("")}</div>
      <div class="note" style="margin-top:6px">Varje rad räknas från sin dag. Slutar tiden före starttiden gäller den till nästa dag: torsdag 22:00–15:00 = torsdag kväll till fredag 15:00.</div>
      <button class="icobtn" id="bathsave" style="margin-top:10px">Spara</button></div>
    <div class="card" style="margin-bottom:16px"><h2>📈 Senaste dygnet</h2><div class="note">Temperatur mot mål. Skuggat = värmaren gick.</div><div id="spachart" style="height:240px;margin-top:10px"></div></div>
    <div class="card"><h2>📡 Trådlös anslutning</h2><div class="note">Signal: ${fmt(d.signal_pct, 0, "%")} · Kanal: ${d.rf_channel != null ? d.rf_channel : "–"}</div></div>`);
  if (d) {
    document.querySelectorAll(".bathfrom, .bathto").forEach((x) => x.onchange = () => { const i = x.dataset.i;
      const f = document.querySelector(`.bathfrom[data-i="${i}"]`).value, t = document.querySelector(`.bathto[data-i="${i}"]`).value;
      document.querySelector(`.bathnext[data-i="${i}"]`).hidden = !(t <= f); });
    document.querySelectorAll("#bathmode button").forEach((b) => b.onclick = () => document.querySelectorAll("#bathmode button").forEach((x) => x.classList.toggle("on", x === b)));
    document.getElementById("bathsave").onclick = async () => {
      const q = (cls, i) => document.querySelector(`.${cls}[data-i="${i}"]`);
      const windows = [0, 1, 2, 3, 4, 5, 6].map((i) => ({ on: q("bathon", i).checked, from: q("bathfrom", i).value, to: q("bathto", i).value }));
      const mode = (document.querySelector("#bathmode button.on") || {}).dataset?.m || "bath";
      try { const j = await postJSON("api/spa-bath", { windows, mode }); toast(j.message || "Sparat"); } catch (e) { toast(e.message); }
    };
    document.getElementById("spatempsave").onclick = async () => {
      for (const [id, key] of [["spanormal", "spa_normal_temp"], ["spamax", "spa_max_temp"], ["spalow", "spa_low_temp"]]) {
        const v = parseFloat(document.getElementById(id).value);
        if (!isNaN(v)) await postAction("api/settings-action", { key, value: v });
      }
      renderSpabad();
    };
    document.getElementById("spareadysave").onclick = () => {
      const dd = document.getElementById("spareadyd").value, tt = normTid(document.getElementById("spareadyt").value);
      if (!dd || !tt) return;
      const when = `${dd}T${tt}`;
      postAction("api/home-action/spa_ready", { when, temp: parseFloat(document.getElementById("spareadytemp").value) }).then(renderSpabad);
    };
    const off = document.getElementById("spareadyoff");
    if (off) off.onclick = () => postAction("api/home-action/spa_ready", { off: true }).then(renderSpabad);
    if (d.history && d.history.length) {
      const el = document.getElementById("spachart"), chart = echarts.init(el, null, { renderer: "svg" }), mut = "#93a0b8";
      chart.setOption({
        grid: { left: 46, right: 16, top: 24, bottom: 30 }, legend: { top: 0, textStyle: { color: mut } }, tooltip: { trigger: "axis" },
        xAxis: { type: "category", data: d.history.map((h) => h.t.slice(11, 16)), axisLabel: { color: mut, interval: 2 } },
        yAxis: { type: "value", scale: true, name: "°C", axisLabel: { color: mut }, splitLine: { lineStyle: { color: "rgba(148,163,184,.12)" } } },
        series: [
          { name: "Temperatur", type: "line", color: "#a78bfa", data: d.history.map((h) => h.temp), symbol: "none", smooth: true, lineStyle: { color: "#a78bfa", width: 2.5 },
            markArea: { silent: true, itemStyle: { color: "rgba(167,139,250,.12)" }, data: d.history.map((h, i) => h.heating > 0.2 ? [{ xAxis: i }, { xAxis: Math.min(i + 1, d.history.length - 1) }] : null).filter(Boolean) } },
          { name: "Mål", type: "line", color: "#93a0b8", step: "middle", data: d.history.map((h) => h.target), symbol: "none", lineStyle: { color: mut, type: "dashed" } },
        ],
      });
      new ResizeObserver(() => chart.resize()).observe(el);
    }
    document.getElementById("spaforce").onchange = (e) => postAction("api/home-action/spa_heat", { value: e.target.checked });
    document.getElementById("spaeco").onchange = (e) => postAction("api/home-action/spa_eco", { value: e.target.checked });
    document.getElementById("spaautobtn").onclick = () => postAction("api/home-action/spa_auto", {}).then(renderSpabad);
  }
}

function temperaturesHtml(d) {
  const rooms = d.rooms && d.rooms.length
    ? d.rooms.map(r => barRow(r.name, (r.temp + 10) * 3, r.temp.toFixed(1) + "°C")).join("")
    : `<div class="note">Inga rumsgivare hittade.</div>`;
  return `<div id="temps" style="margin-top:16px">
    <div class="grid" style="margin-bottom:16px">
      ${statTile("🏠 Inne", fmt(d.indoor_temp, 1, "°C"), d.indoor_humidity != null ? "💧 " + d.indoor_humidity.toFixed(0) + "%" : "")}
      ${statTile("🌳 Ute", fmt(d.outdoor_temp, 1, "°C"))}
      ${statTile("🌬️ Ventilation in", fmt(d.vent_supply_temp, 1, "°C"))}
      ${statTile("🌬️ Ventilation ut", fmt(d.vent_exhaust_temp, 1, "°C"))}
    </div>
    <div class="card"><h2>🌡️ Rum</h2>${rooms}</div>
  </div>`;
}

async function renderTemperaturer() {
  await loadPage("api/temperatures", temperaturesHtml);
}

async function mountTemperaturesOnPump() {
  const folded = PAGES.some((p) => p.id === "temperaturer" && p.fold === "varmepump");
  const main = document.getElementById("main");
  if (folded && currentPage === "varmepump" && main && !document.getElementById("temps")) {
    main.insertAdjacentHTML("beforeend", `<div id="temps"></div>`);
    let d;
    try { d = await api("api/temperatures"); } catch (e) { d = null; }
    const slot = document.getElementById("temps");
    if (!slot || currentPage !== "varmepump") return;
    if (d && d.ok) slot.outerHTML = temperaturesHtml(d);
    else slot.remove();
  }
  if (currentPage === "varmepump") scrollPending();
}

async function renderPrognos() {
  const d = await loadPage("api/forecast", (d) => `
    <div class="card" style="margin-bottom:16px"><h2>📅 Elpris kommande timmar</h2><div id="forecastpricechart" style="height:220px;margin-top:10px"></div></div>
    <div class="card"><h2>🌤️ Väderprognos</h2><div id="forecastweatherchart" style="height:220px;margin-top:10px"></div>
      <div class="note" style="margin-top:8px">Regnrisk/åskrisk anges i procent, molnighet i procent av himlen.</div></div>`);
  if (d) {
    if (d.prices.length) lineChart("forecastpricechart", d.prices, { step: "end", unit: moneyUnit() + "/kWh", decimals: 2 });
    if (d.weather.length) lineChart("forecastweatherchart", d.weather, { yKey: "temp", unit: "°C", decimals: 1, color: "#fbbf24", areaColor: "rgba(251,191,36,.15)" });
  }
}

// ---------- Historik (inspirerat av FTW:s History-vy, egen implementation) ----------
// Summor Idag/7 dagar/30 dagar + effekt över tid + senaste värden (smartbox/energy_history.py).
let histPeriod = "today", histRange = "24h";
try { histPeriod = localStorage.getItem("ew_hist_period") || "today"; histRange = localStorage.getItem("ew_hist_range") || "24h"; } catch (e) { /* privat läge */ }
const HIST_COL = { grid: "#e11d74", solar: "#b38b00", battery: "#0e7490", house: "#64748b" };

function kwhTile(label, v, sub, color) {
  return `<div class="stat" style="border-left-color:${color}"><div class="l" style="text-transform:none;font-size:.85rem">${label}</div><div class="v">${v != null ? (v >= 100 ? v.toFixed(0) : v.toFixed(1)) : "–"} <span style="font-size:.9rem;font-weight:600;color:var(--mut)">kWh</span></div><div class="l" style="text-transform:none">${sub}</div></div>`;
}
function fmtW(w) { return effekt(w); }

function historyHtml(d) {
  const t = d.totals[histPeriod];
  const seg = (id, cur, opts) => `<div class="seg" id="${id}">${opts.map(([k, l]) => `<button data-v="${k}" class="${k === cur ? "on" : ""}">${l}</button>`).join("")}</div>`;
  const tiles = t ? [
    kwhTile("Förbrukat hemma", t.used_kwh, "allt huset drog", HIST_COL.house),
    t.solar_kwh != null ? kwhTile("Solel", t.solar_kwh, "vad panelerna gav", HIST_COL.solar) : "",
    kwhTile("Köpt", t.bought_kwh, "från elnätet", HIST_COL.grid),
    kwhTile("Sålt", t.sold_kwh, "ut på elnätet", HIST_COL.grid),
    t.battery_in_kwh != null ? kwhTile("Batteri", t.battery_in_kwh, `in · ${t.battery_out_kwh.toFixed(1)} kWh ut`, HIST_COL.battery) : "",
  ].join("") : `<div class="note">Ingen mätdata för perioden än.</div>`;
  const L = d.latest || {};
  const latest = [["Nät", HIST_COL.grid, L.grid_w == null ? "–" : fmtW(Math.abs(L.grid_w)), L.grid_w == null ? "" : L.grid_w < -50 ? "säljer" : "köper"],
    ["Sol", HIST_COL.solar, fmtW(L.solar_w), "producerar"],
    ...(L.battery_w != null ? [["Batteri", HIST_COL.battery, fmtW(Math.abs(L.battery_w)), Math.abs(L.battery_w) < 30 ? "vilar" : L.battery_w > 0 ? "laddar" : "laddar ur"]] : []),
    ["Hus", HIST_COL.house, fmtW(L.house_w), "använder"]]
    .map(([n, c, v, s]) => `<div style="border-left:3px solid ${c};padding-left:10px"><div class="note" style="text-transform:uppercase;letter-spacing:.04em;font-size:.72rem">${n}</div><div style="font-size:1.25rem;font-weight:800">${v}</div><div class="note" style="font-size:.72rem;text-transform:uppercase">${s}</div></div>`).join("");
  return `
    <div class="card" style="margin-bottom:16px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap"><h2 style="margin:0">⚡ Energi</h2>${seg("histperiod", histPeriod, [["today", "Idag"], ["7d", "7 dagar"], ["30d", "30 dagar"]])}</div>
      <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr));margin-top:12px">${tiles}</div>
      ${t && t.summary ? `<div class="note" style="margin-top:10px">${esc(t.summary)}</div>` : ""}
    </div>
    <div class="card" style="margin-bottom:16px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap"><h2 style="margin:0">📈 Effekt över tid</h2>${seg("histrange", histRange, [["24h", "24 h"], ["7d", "7 d"], ["30d", "30 d"], ["1y", "1 år"]])}</div>
      <div id="histchart" style="height:300px;margin-top:10px"></div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:12px;margin-top:12px">${latest}</div>
      <div class="note" style="margin-top:8px">Uppåt = in i huset (köpt), nedåt = ut (sålt, solproduktion). Senast mätt ${L.ts ? new Date(L.ts).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" }) : "–"}.</div>
    </div>`;
}

function historyChart(sr) {
  const el = document.getElementById("histchart");
  if (!el || !sr || !sr.t.length) return;
  const chart = echarts.init(el, null, { renderer: "svg" });
  const fmtT = sr.range === "24h" ? (x) => x.slice(11, 16) : sr.range === "1y" ? (x) => x.slice(5, 10) : (x) => `${x.slice(8, 10)}/${x.slice(5, 7)} ${x.slice(11, 13)}`;
  const line = (name, data, color) => ({ name, type: "line", data, symbol: "none", connectNulls: false, lineStyle: { width: 2, color }, itemStyle: { color } });
  const series = [line("Nät", sr.grid_kw, HIST_COL.grid),
    line("Sol", sr.solar_kw.map((v) => (v == null ? null : -v)), HIST_COL.solar),
    line("Hus", sr.house_kw, HIST_COL.house)];
  if (sr.battery_kw.some((v) => v != null)) series.push(line("Batteri", sr.battery_kw, HIST_COL.battery));
  chart.setOption({
    grid: { left: 52, right: 16, top: 30, bottom: 36 },
    legend: { top: 0, textStyle: { color: "#93a0b8" } },
    tooltip: { trigger: "axis", valueFormatter: (v) => (v == null ? "–" : `${v.toFixed(2)} kW`) },
    xAxis: { type: "category", data: sr.t.map(fmtT), axisLabel: { color: "#93a0b8" }, axisLine: { lineStyle: { color: "#93a0b8" } } },
    yAxis: { type: "value", name: "kW", nameTextStyle: { color: "#93a0b8" }, axisLabel: { color: "#93a0b8" }, splitLine: { lineStyle: { color: "rgba(255,255,255,.08)" } } },
    series,
  });
  new ResizeObserver(() => chart.resize()).observe(el);
}

async function renderHistorik() {
  const main = document.getElementById("main");
  main.innerHTML = `<div class="placeholder">Laddar…</div>`;
  let d;
  try { d = await api("api/energyhistory?range=" + histRange); }
  catch (e) { main.innerHTML = `<div class="placeholder">${esc(e.message)}</div>`; return; }
  let jBack = 1, jData = await api("api/control-journal?back=1").catch(() => null);
  const jHtml = () => window.EWJournal && jData && jData.ok ? `<div class="card" id="journalcard">${EWJournal.html(jData, { back: jBack })}
    <details id="sqdet" style="margin-top:10px"><summary>Per kvart (felsökning)</summary><div id="sqbody" class="note">Laddar…</div></details></div>` : "";
  // #386: per kvart - beställt mot uppmätt per enhet, pris, uppmätt energi och hur mycket som faktiskt mättes
  const sqRow = (r) => {
    const t = new Date(r.t).toTimeString().slice(0, 5);
    const devs = Object.entries(r.devices).map(([n, d]) => `<div style="margin-left:8px"><span>${esc(n)}</span>: <span>${d.ordered != null ? `beställt ${esc(d.ordered)}` : "–"}${d.actual != null ? `, uppmätt ${esc(d.actual)}` : ""}</span> · <span>följde ${d.ok_min} av ${d.logged_min} loggade min</span>${d.notes.map((x) => ` · <span>${esc(x)}</span>`).join("")}</div>`).join("");
    const meas = [r.ev_kwh > 0.01 ? `elbil ${kr(r.ev_kwh)} kWh` : "", Math.abs(r.battery_kwh) > 0.01 ? `batteri ${r.battery_kwh > 0 ? "+" : ""}${kr(r.battery_kwh)} kWh` : ""].filter(Boolean).join(", ");
    return `<div style="padding:6px 0;border-top:1px solid var(--line);${r.deviation ? "color:var(--warn)" : ""}"><b>${t}</b>${r.price != null ? ` · ${kr(r.price)} ${moneyUnit()}/kWh` : ""} · ${r.measured_min} av 15 min mätta${meas ? ` · uppmätt ${meas}` : ""}${devs}</div>`;
  };
  const sqWire = () => { const det = document.getElementById("sqdet"); if (!det) return;
    det.ontoggle = async () => { if (!det.open) return; const body = document.getElementById("sqbody");
      try { const r = await api("api/support-quarters?back=" + jBack); const rows = (r.rows || []);
        const dev = rows.filter((x) => x.deviation);
        body.innerHTML = rows.length ? `<div>${dev.length} av ${rows.length} kvartar med avvikelse.</div>${rows.map(sqRow).join("")}` : "Inga loggade kvartar det här dygnet."; }
      catch (e) { body.textContent = e.message; } }; };
  const jWire = () => main.querySelectorAll("#journalcard [data-jback]").forEach((b) => b.onclick = async () => {
    jBack = +b.dataset.jback; jData = await api("api/control-journal?back=" + jBack).catch(() => jData);
    const el = document.getElementById("journalcard"); if (el) { el.outerHTML = jHtml(); jWire(); sqWire(); }
  });
  const draw = () => {
    main.innerHTML = historyHtml(d) + jHtml();
    jWire(); sqWire();
    historyChart(d.series);
    main.querySelectorAll("#histperiod button").forEach((b) => b.onclick = () => { histPeriod = b.dataset.v; try { localStorage.setItem("ew_hist_period", histPeriod); } catch (e) {} draw(); });
    main.querySelectorAll("#histrange button").forEach((b) => b.onclick = async () => {
      histRange = b.dataset.v; try { localStorage.setItem("ew_hist_range", histRange); } catch (e) {}
      try { d = await api("api/energyhistory?range=" + histRange); } catch (e) { /* behåll förra */ }
      draw();
    });
  };
  if (!d.ok) { main.innerHTML = `<div class="placeholder">Ingen data än</div>`; return; }
  draw();
}

async function renderAviseringar() {
  const d = await loadPage("api/notifications", (d) => `
    <div class="card">
      <h2>🔔 Aviseringstyper</h2>
      <div class="note" style="margin-bottom:8px">Styr vilka händelser som skickar en avisering - samma inställning som i mobilappen.</div>
      ${d.items.map(i => `<div class="togglerow"><span>${esc(i.label)}</span><label class="switch"><input type="checkbox" class="notify-toggle" data-key="${i.key}" ${i.on ? "checked" : ""}><span class="slider"></span></label></div>`).join("")}
    </div>`);
  if (d) document.querySelectorAll(".notify-toggle").forEach(cb => {
    cb.onchange = () => api(`api/notifications/${cb.dataset.key}`, { method: "POST", body: JSON.stringify({ value: cb.checked }) }).catch(() => { cb.checked = !cb.checked; });
  });
  const nl = await api("api/notify-log?days=7").catch(() => null);      // skickade aviseringar med leveransstatus
  if (nl && nl.ok && window.EWJournal && currentPage === "aviseringar") document.getElementById("main").insertAdjacentHTML("beforeend", `<div class="card" id="notifylog">${EWJournal.notifyHtml(nl)}</div>`);
}

// Klockslag (24h TT:MM) och HTML-escapning delas med ewapp via ew_common.js (reserv här för fristående testkörningar).
function normTid(v) {
  if (typeof window !== "undefined" && window.EWCommon && window.EWCommon.normTid) return window.EWCommon.normTid(v);
  const d = String(v == null ? "" : v).replace(/\D/g, "");
  if (!d) return "";
  let h, m;
  if (d.length <= 2) { h = +d; m = 0; } else if (d.length === 3) { h = +d[0]; m = +d.slice(1); } else { h = +d.slice(0, 2); m = +d.slice(2, 4); }
  if (h > 23 || m > 59) return null;
  return String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");
}
if (typeof window !== "undefined" && window.EWCommon && window.EWCommon.bindHhmmInputs) {
  window.EWCommon.bindHhmmInputs(document);
} else {
  document.addEventListener("focusin", (e) => { const t = e.target; if (t.classList && t.classList.contains("hhmm")) t.dataset.prev = t.value; });
  document.addEventListener("input", (e) => {
    const t = e.target; if (!t.classList || !t.classList.contains("hhmm")) return;
    const d = t.value.replace(/\D/g, "").slice(0, 4);
    t.value = d.length > 2 ? d.slice(0, 2) + ":" + d.slice(2) : d;
  });
  document.addEventListener("change", (e) => {
    const t = e.target; if (!t.classList || !t.classList.contains("hhmm")) return;
    const n = normTid(t.value);
    if (n === null) { t.value = t.dataset.prev || ""; return; }
    if (n !== t.value) { t.value = n; }
  }, true);
}

function esc(s) {
  if (typeof window !== "undefined" && window.EWCommon && window.EWCommon.esc) return window.EWCommon.esc(s);
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

let _toastT = null;
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = window.I18N ? I18N.tr(msg) : msg;
  t.classList.add("show");
  clearTimeout(_toastT);
  _toastT = setTimeout(() => t.classList.remove("show"), 3200);
}

// Skriv-knapparna proxas vidare till ewapp (se webdashboard/app.py:s _ewapp_proxy) -
// samma kommandon som mobilappens knappar, ingen egen hårdvarulogik här.
async function postAction(path, body, okMsg) {
  try {
    const d = await api(path, { method: "POST", body: JSON.stringify(body || {}) });
    toast(okMsg || d.msg || "Klart");
    return d;
  } catch (e) {
    toast("⚠️ " + e.message);
    throw e;
  }
}

async function api(path, opts) {
  const r = await fetch(path, { credentials: "same-origin", headers: { "Content-Type": "application/json" }, ...opts });
  if (r.status === 401) { showLogin(); throw new Error("not authed"); }
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.detail || e.error || r.statusText || `Servern svarade med fel ${r.status}`); }   // HTTP/2 (Ingress) har ingen statustext
  return r.json();
}

function showLogin() {
  hideSetup();
  mountLangSelect("loginlang", false);
  document.getElementById("login").classList.remove("off");
  document.getElementById("shell").classList.remove("on");
  setPageTitle("");
}

function showShell() {
  document.getElementById("login").classList.add("off");
  document.getElementById("shell").classList.add("on");
}

// nav-774: grupper, hopslagna sidor och #/sida. Ren logik så testerna kan köra den utan webbläsare.
function pageIdFromHash(hash) {
  const m = /^#\/([a-z0-9_-]+)/.exec(String(hash || ""));
  return m ? m[1] : "";
}
function foldTarget(id, pages) {
  const page = (pages || []).find((p) => p.id === id);
  const target = page && page.fold;
  if (!target || !(pages || []).some((p) => p.id === target)) return "";
  return target;
}
function resolveNavId(id, pages) {
  const list = pages || [];
  const has = (x) => list.some((p) => p.id === x);
  const folded = foldTarget(id, list);
  if (folded) return folded;
  if (id === "aviseringar" && has("installningar")) return "installningar";
  if (id === "temperaturer" && has("varmepump")) return "varmepump";
  if (id && list.length && !has(id)) return has("oversikt") ? "oversikt" : list[0].id;
  return id;
}
function menuPages(pages) {
  return (pages || []).filter((p) => p.menu !== false && resolveNavId(p.id, pages) === p.id);
}
function navGroups(pages) {
  const groups = [];
  for (const p of menuPages(pages)) {
    const name = p.group || "System";
    let g = groups.find((x) => x.name === name);
    if (!g) { g = { name, pages: [] }; groups.push(g); }
    g.pages.push(p);
  }
  return groups;
}
function pageTitleText(name) {
  return name ? name + " · EnergyWizard" : "EnergyWizard";
}
function sidebarHtml(pages, currentId) {
  const groups = navGroups(pages);
  const showHead = groups.length > 1;
  return groups.map((g) =>
    (showHead ? `<div class="navgroup">${esc(g.name)}</div>` : "") +
    g.pages.map((p) => `<button class="navitem${p.id === currentId ? " on" : ""}" data-page="${esc(p.id)}">${p.icon} ${esc(p.name)}</button>`).join("")
  ).join("");
}

let pendingAnchor = "";
let ignoreHash = "";

function scrollPending() {
  if (!pendingAnchor) return;
  const el = document.getElementById(pendingAnchor);
  const alt = pendingAnchor === "notifycard" ? document.getElementById("notifylogcard") : null;
  const target = el && !el.hidden ? el : alt && !alt.hidden ? alt : null;
  if (!target) return;
  target.scrollIntoView({ block: "start" });
  pendingAnchor = "";
}

function setPageTitle(name) {
  const el = document.getElementById("pagetitle");
  if (el) el.textContent = name || "EnergyWizard";
  const full = pageTitleText(name);
  document.title = window.I18N && I18N.tr ? I18N.tr(full) : full;
}

function writePageHash(id) {
  if (!id) return;
  const next = "#/" + id;
  if (location.hash === next) return;
  ignoreHash = next;
  location.hash = next;
}

function renderSidebar() {
  const nav = document.getElementById("sidebar");
  nav.innerHTML = sidebarHtml(PAGES, currentPage)
    + `<a class="navitem sponsor" href="${SPONSOR_URL}" target="_blank" rel="noopener">❤️ Sponsra EnergyWizard</a>`;
  nav.querySelectorAll(".navitem[data-page]").forEach(b => b.onclick = () => openPage(b.dataset.page));
}

// ---------- Sponsring: länk överallt + en vänlig ruta en gång i månaden (kan stängas av) ----------
const SPONSOR_URL = "https://github.com/sponsors/murre87";
async function showSponsorBanner() {
  const el = document.getElementById("sponsorbanner");
  let st;
  try { st = await api("api/sponsor?lang=" + (window.I18N ? I18N.lang : "sv")); } catch (e) { return; }
  if (!st || !st.show) { el.hidden = true; return; }
  el.innerHTML = `<div class="sponsorcard" data-noi18n>
      <div style="font-size:1.6rem">❤️</div>
      <div class="txt"><b>${esc(st.title)}</b><div style="margin-top:6px">${esc(st.text)}</div>
        <div class="btns"><a class="go" href="${esc(st.url)}" target="_blank" rel="noopener">${esc(st.button)}</a>${st.alt_url ? `<a class="go" href="${esc(st.alt_url)}" target="_blank" rel="noopener" style="background:transparent;color:inherit;border:1px solid currentColor">${esc(st.alt_button)}</a>` : ""}
        <button class="icobtn" id="sponsorlater">${I18N.lang === "sv" ? "Inte nu" : "Not now"}</button></div></div></div>`;
  el.hidden = false;
  const close = () => { el.hidden = true; api("api/sponsor/dismiss", { method: "POST" }).catch(() => {}); };
  document.getElementById("sponsorlater").onclick = close;
  el.querySelector("a.go").addEventListener("click", close);
}

const BAT_STYLES = {
  very_careful: ["Mycket försiktig", "Planerar för en dålig dag: mycket mindre sol och mer förbrukning än prognosen. Sparar mest i batteriet."],
  careful: ["Försiktig", "Räknar med lite mindre sol och lite mer förbrukning än prognosen."],
  balanced: ["Balanserad", "Planerar på prognosen och sparar en del i batteriet till senare. Standard."],
  bold: ["Djärv", "Planerar nära prognosen och använder batteriet mer."],
  very_bold: ["Mycket djärv", "Planerar på prognosen som den är. Tjänar mest när den stämmer och kostar mer när den slår fel."],
};
// Home Assistant via MQTT (smartbox/mqtt_bridge.py): broker + status. Bara ägaren ser kortet.
function snapshotStatusHtml(status) {
  const labels = {disabled:"Avstängd",waiting:"Väntar på första ögonblicksbilden",queued:"I kö",
    saving:"Sparar",failed:"Sparning misslyckades eller tappades",saved:"Sparad",unknown:"Okänd eller inaktuell status"};
  const stamp = value => value == null ? "–" : new Date(value * 1000).toLocaleString("sv-SE");
  const state = status && status.fresh ? status.state : "unknown";
  return `<div><b>${labels[state] || labels.unknown}</b></div>
    ${status && status.fresh ? `<div class="note"><span>Senast sparad</span>: ${esc(stamp(status.last_saved_at))}<br>
    <span>Misslyckade sedan motorstart</span>: ${esc(status.failed)} · <span>Tappade sedan motorstart</span>: ${esc(status.dropped)}</div>` : ""}
    <div class="note">Status rapporteras av motorn. Inga råa inställningar eller feltexter visas.</div>`;
}

async function mountSnapshotStatus() {
  const body = document.getElementById("snapshotstatusbody");
  if (!body) return;
  let status;
  try { const data = await api("api/snapshot-status"); status = data.status; } catch (e) { /* unknown */ }
  if (body.isConnected) body.innerHTML = snapshotStatusHtml(status);
}

function hotWaterStatusHtml(status) {
  const tr = text => window.I18N ? I18N.tr(text) : text;
  const labels = {
    disabled:"Rådgivande varmvattenplanering är avstängd",requires_shadow:"Väntar på skuggläge",
    precedence_blocked:"Manuell styrning, bortaläge eller hygienkörning har företräde",
    unsupported_driver:"Värmepumpsdrivrutinen stöds inte av rådgivningen",
    sensor_role_unqualified:"Varmvattengivarens roll är inte verifierad",
    observation_unavailable:"Varmvattentemperaturen saknas eller är inaktuell",
    policy_changed:"Planeringspolicyn har ändrats och behöver granskas",clock_moved_backwards:"Motorns klocka har gått bakåt",
    target_already_observed:"Varmvattnet har redan nått måltemperaturen",deadline_missed:"Varmvattnets tidsgräns har passerats",
    interval_conflict:"Minsta tid mellan körningar ryms inte före tidsgränsen",proposed:"Föreslaget värmefönster",
    schedule_unavailable:"Inget komplett prisfönster före tidsgränsen",unavailable:"Rådgivande varmvattenstatus är inte tillgänglig",
    unknown:"Okänd eller inaktuell status"
  };
  const fresh = status && status.fresh && Number.isFinite(status.reported_at) &&
    Date.now() / 1000 - status.reported_at >= 0 && Date.now() / 1000 - status.reported_at <= 90;
  const state = fresh && Object.hasOwn(labels, status.state) ? status.state : "unknown";
  const date = value => {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? "–" : d.toLocaleString("sv-SE");
  };
  return `<div><b>${esc(tr(labels[state]))}</b></div>
    ${state === "proposed" ? `<div class="note"><span>${esc(tr("Föreslagen start"))}</span>: ${esc(date(status.start))}<br>
    <span>${esc(tr("Föreslaget slut"))}</span>: ${esc(date(status.end))}<br>
    <span>${esc(tr("Senast klart"))}</span>: ${esc(date(status.deadline))}<br>
    <span>${esc(tr("Beräknad elenergi"))}</span>: ${esc(Number.isFinite(status.energy_kwh) ? status.energy_kwh.toLocaleString((window.I18N && I18N.lang) || "sv-SE", {maximumFractionDigits:2}) : "–")} kWh</div>` : ""}
    <div class="note">${esc(tr("Endast ett förslag. Värmepumpen styrs inte och ingen batterireservation har lagts till."))}</div>`;
}

let hotWaterStatusTimer = null;
async function mountHotWaterStatus() {
  clearTimeout(hotWaterStatusTimer);
  const card = document.getElementById("hotwaterstatuscard"), body = document.getElementById("hotwaterstatusbody");
  if (!card || !body) return;
  if (!card.hidden) body.innerHTML = hotWaterStatusHtml(null);
  let data;
  try { data = await api("api/hot-water-shadow-status"); }
  catch (_) { if (body.isConnected) body.innerHTML = hotWaterStatusHtml(null); return; }
  if (!body.isConnected || document.getElementById("hotwaterstatusbody") !== body) return;
  card.hidden = data.enabled === false;
  if (!card.hidden) body.innerHTML = hotWaterStatusHtml(data.status);
  clearTimeout(hotWaterStatusTimer);
  hotWaterStatusTimer = setTimeout(() => {
    if (document.getElementById("hotwaterstatusbody") === body && body.isConnected) mountHotWaterStatus();
  }, 30000);
}

function hotWaterControlHtml(status) {
  const tr = text => window.I18N ? I18N.tr(text) : text;
  const labels = {
    disabled:"Avstängd", control_blocked:"Varmvattenstyrningen saknar verifierat ägarskap eller är i skuggläge",
    planned:"Varmvattenboost är schemalagd", active:"Varmvattenboost är aktiv",
    start_pending:"Väntar på bekräftelse av varmvattenstart",
    release_pending:"Väntar på bekräftelse av avslutad varmvattenboost",
    recovery_required:"Operatörsåterställning krävs efter en oavslutad varmvattenkörning",
    interrupted:"Varmvattenstyrningen har avbrutits och behöver granskas",
    storage_error:"Varmvattenstyrningen kan inte spara sitt tillstånd",
    complete:"Varmvattenkörningen är avslutad", unavailable:"Varmvattenstyrningens status är inte tillgänglig",
    guard_blocked:"Varmvattenstart väntar på elutrymme och färska mätvärden",
    precedence_blocked:"Manuell styrning, bortaläge eller hygienkörning har företräde",
    observation_unavailable:"Varmvattentemperaturen saknas eller är inaktuell",
    target_already_observed:"Varmvattnet har redan nått måltemperaturen",
    deadline_missed:"Varmvattnets tidsgräns har passerats",
    interval_conflict:"Minsta tid mellan körningar ryms inte före tidsgränsen",
    policy_changed:"Planeringspolicyn har ändrats och behöver granskas",
    clock_moved_backwards:"Motorns klocka har gått bakåt",
    comfort_due:"Väntar på ett varmvattenfönster", age_window:"Väntar på ett varmvattenfönster",
    schedule_unavailable:"Inget komplett prisfönster före tidsgränsen", unknown:"Okänd eller inaktuell status"
  };
  const age = status ? Date.now()/1000 - status.reported_at : NaN;
  const fresh = status && status.fresh === true && Number.isFinite(age) && age >= 0 && age <= 90;
  const state = fresh && Object.hasOwn(labels, status.state) ? status.state : "unknown";
  const date = value => Number.isFinite(value) ? new Date(value * 1000).toLocaleString("sv-SE") : "–";
  const windowHtml = ["planned","active","start_pending","release_pending"].includes(state) ?
    `<div class="note">${esc(tr("Planerad start"))}: ${esc(date(status.start))}<br>${esc(tr("Senast klart"))}: ${esc(date(status.end))}</div>` : "";
  return `<div><b>${esc(tr(labels[state]))}</b></div>${windowHtml}
    <div class="note">${esc(tr("Booststyrningen ersätter ordinarie varmvattenplanering. Manuell styrning och hygienkörning har företräde."))}</div>`;
}

let hotWaterControlTimer = null;
async function mountHotWaterControl() {
  clearTimeout(hotWaterControlTimer);
  const card = document.getElementById("hotwatercontrolcard"), body = document.getElementById("hotwatercontrolbody");
  if (!card || !body) return;
  let data;
  try { data = await api("api/hot-water-control-status"); }
  catch (_) { data = {enabled: null, status: null}; }
  if (!body.isConnected || document.getElementById("hotwatercontrolbody") !== body) return;
  card.hidden = data.enabled === false;
  if (!card.hidden) body.innerHTML = hotWaterControlHtml(data.status);
  hotWaterControlTimer = setTimeout(() => {
    if (body.isConnected && document.getElementById("hotwatercontrolbody") === body) mountHotWaterControl();
  }, 30000);
}

// #217: read-only status/besparing för inskrivna smarta kontakter. Vyn styr
// ingenting - den visar motorns senaste rapport (smartbox/smart_plug_status.py)
// och den sparade sparhistoriken per dygn (smartbox/smart_plug_history.py).
function smartPlugStatusHtml(status, history) {
  const tr = text => window.I18N ? I18N.tr(text) : text;
  const num = (v, digits) => Number.isFinite(v)
    ? v.toLocaleString((window.I18N && I18N.lang) || "sv-SE", {maximumFractionDigits: digits}) : "–";
  const amount = r => `${esc(num(r && r.avoided_kwh, 2))} kWh · ${esc(num(r && r.avoided_money, 2))} ${esc(moneyUnit())}`;
  const historyHtml = (() => {
    if (!history || history.available !== true || !history.first_day)
      return `<div style="margin-top:10px"><b>${esc(tr("Sparhistorik (uppskattning)"))}</b></div>
        <div class="note">${esc(tr("Ingen sparhistorik sparad än. Den börjar samlas automatiskt när motorn rapporterar besparing."))}</div>`;
    const period = (label, r) => `<div style="display:flex;justify-content:space-between;gap:8px;padding:3px 0">
      <span>${esc(tr(label))}</span><b>${amount(r)}</b></div>`;
    const reasonLabels = {price: "vid högt pris", standby: "i standby",
      presence: "vid frånvaro", other: "övrigt"};
    const reasonBits = (history.reasons || []).filter(r => r.avoided_kwh > 0)
      .map(r => `${esc(tr(reasonLabels[r.reason] || reasonLabels.other))}: ${amount(r)}`).join(" · ");
    const deviceRows = (history.devices || []).map(d =>
      `<div style="display:flex;justify-content:space-between;gap:8px;padding:3px 0">
        <span style="overflow-wrap:anywhere">${esc(d.entity)}</span><span>${amount(d)}${
          d.held_off_minutes > 0 ? ` · ${esc(num(d.held_off_minutes / 60, 1))} ${esc(tr("timmar"))} ${esc(tr("hållen avstängd"))}` : ""}</span></div>`).join("");
    const dayRows = (history.days || []).filter(d => d.avoided_kwh > 0).slice().reverse().map(d =>
      `<div style="display:flex;justify-content:space-between;gap:8px;padding:3px 0">
        <span>${esc(d.day)}</span><span>${amount(d)}</span></div>`).join("");
    return `<div style="margin-top:10px"><b>${esc(tr("Sparhistorik (uppskattning)"))}</b>
      <span class="note">· ${esc(tr("Historik sedan"))} ${esc(history.first_day)}</span></div>
      ${period("Idag", history.today)}${period("Denna vecka", history.week)}
      ${period("Denna månad", history.month)}${period("Totalt", history.total)}
      ${reasonBits ? `<div class="note">${esc(tr("Fördelat på orsak"))}: ${reasonBits}</div>` : ""}
      ${deviceRows}
      ${dayRows ? `<div class="note" style="margin-top:6px">${esc(tr("Senaste 14 dagarna"))}</div>${dayRows}` : ""}`;
  })();
  const age = status ? Date.now() / 1000 - status.reported_at : NaN;
  const fresh = status && status.fresh === true && Number.isFinite(age) && age >= 0 && age <= 180
    && Array.isArray(status.devices);
  if (!fresh) return `<div><b>${esc(tr("Okänd eller inaktuell status"))}</b></div>
    <div class="note">${esc(tr("Motorn rapporterar läget varje minut när smarta kontakter är inskrivna."))}</div>
    ${historyHtml}`;
  const reasons = {price: "avstängd av EnergyWizard vid högt pris",
    standby: "avstängd av EnergyWizard i standby",
    presence: "avstängd av EnergyWizard vid frånvaro"};
  const states = {on: "På", off: "Av", paused: "Pausad tills motorn startar om",
    unseen: "Inte sedd än"};
  const t = status.totals || {};
  const rows = status.devices.map(d => {
    const label = d.held_off && reasons[d.reason] ? tr(reasons[d.reason]) : tr(states[d.state] || states.unseen);
    const bits = [];
    if (Number.isFinite(d.last_w)) bits.push(`${esc(tr("Senaste effekt"))}: ${esc(num(d.last_w, 0))} W`);
    if (d.standby_since) bits.push(esc(tr("I standby")));
    if (d.presence_cut) bits.push(esc(tr("Frånvaro vill stänga av")));
    if (Number.isFinite(d.off_above) && Number.isFinite(d.restore_below))
      bits.push(`${esc(tr("Stäng av över"))} ${esc(num(d.off_above, 2))} · ${esc(tr("slå på under"))} ${esc(num(d.restore_below, 2))} ${esc(moneyUnit())}/kWh`);
    if (d.avoided_kwh > 0)
      bits.push(`${esc(tr("Undviken energi (uppskattning)"))}: ${esc(num(d.avoided_kwh, 2))} kWh · ${esc(num(d.avoided_money, 2))} ${esc(moneyUnit())}`);
    return `<div style="padding:6px 0;border-top:1px solid var(--line)">
      <b style="overflow-wrap:anywhere">${esc(d.entity)}</b> — ${esc(label)}
      ${bits.length ? `<div class="note">${bits.join(" · ")}</div>` : ""}</div>`;
  }).join("");
  return `<div><b>${esc(num(t.devices, 0))} ${esc(tr("inskrivna kontakter"))}</b>
    · ${esc(num(t.held_off, 0))} ${esc(tr("hålls avstängda av EnergyWizard"))}
    ${t.paused ? `· ${esc(num(t.paused, 0))} ${esc(tr("pausade"))}` : ""}</div>
    <div class="note" style="margin:4px 0">${esc(tr("Undviken energi sedan motorstart (uppskattning)"))}:
      ${esc(num(t.avoided_kwh, 2))} kWh · ${esc(num(t.avoided_money, 2))} ${esc(moneyUnit())}</div>
    ${status.shadow ? `<div class="note">${esc(tr("Skuggläge: EnergyWizard styr inga kontakter just nu."))}</div>` : ""}
    ${rows}
    ${historyHtml}
    <div class="note" style="margin-top:6px">${esc(tr("Bara läsning. Uppskattningen bygger på senaste effekten medan kontakten var på. Siffran sedan motorstart nollställs vid omstart, sparhistoriken sparas per dygn."))}</div>`;
}

let smartPlugStatusTimer = null;
async function mountSmartPlugStatus() {
  clearTimeout(smartPlugStatusTimer);
  const card = document.getElementById("smartplugstatuscard"), body = document.getElementById("smartplugstatusbody");
  if (!card || !body) return;
  let data;
  try { data = await api("api/smart-plug-status"); }
  catch (_) { card.hidden = true; return; }
  if (!body.isConnected || document.getElementById("smartplugstatusbody") !== body) return;
  card.hidden = data.enabled !== true;
  if (!card.hidden) body.innerHTML = smartPlugStatusHtml(data.status, data.history);
  smartPlugStatusTimer = setTimeout(() => {
    if (body.isConnected && document.getElementById("smartplugstatusbody") === body) mountSmartPlugStatus();
  }, 30000);
}

async function mountMqtt() {
  let d;
  try { d = await api("api/mqtt-settings"); } catch (e) { return; }
  const card = document.getElementById("mqttcard"), body = document.getElementById("mqttbody");
  if (!card || !d.ok) return;
  card.hidden = false;
  const st = d.status;
  const stat = !d.host ? "Av" : !st ? "Ansluter… (inom en minut)" : (st.ok ? "✅ " : "⚠️ ") + st.msg;
  const fld = (id, label, val, type, ph) => `<label style="display:flex;flex-direction:column;gap:4px;flex:1 1 150px;min-width:0"><span class="note">${label}</span>
      <input id="${id}" type="${type || "text"}" value="${esc(val ?? "")}" placeholder="${esc(ph || "")}" style="width:100%" autocomplete="off"></label>`;
  body.innerHTML = `<div style="display:flex;gap:10px;flex-wrap:wrap">
      ${fld("mqhost", "Broker (adress)", d.host, "text", d.suggested_host)}${fld("mqport", "Port", d.port, "number")}
      ${fld("mquser", "Användare", d.user)}${fld("mqpass", "Lösenord", "", "password", d.has_password ? "(sparat - lämna tomt)" : "")}</div>
    <div style="margin-top:8px;font-weight:600">Status: ${esc(stat)}</div>
    <button class="icobtn" id="mqsave" style="margin-top:8px">Spara</button>`;
  document.getElementById("mqsave").onclick = async () => {
    const v = (id) => document.getElementById(id).value;
    try { await postJSON("api/mqtt-settings", { host: v("mqhost"), port: v("mqport"), user: v("mquser"), password: v("mqpass") });
      toast(v("mqhost") ? "Sparat - EnergyWizard ansluter inom en minut" : "MQTT avstängt"); setTimeout(mountMqtt, 70000); mountMqtt(); }
    catch (e) { toast(e.message); }
  };
}

// Skuggläge (smartbox/shadow.py): brytare + vad EnergyWizard hade gjort.
function shadowScopeText(data) {
  return data.scoped_controls === undefined || Array.isArray(data.scoped_controls) && !data.scoped_controls.length ?
    "EnergyWizard visar vad den hade gjort men styr ingenting." :
    "Skuggläge gäller övriga enheter. Separat godkända lokala styrenheter kan skriva.";
}

async function mountShadow() {
  let d;
  try { d = await api("api/shadow"); } catch (e) { return; }
  const t = document.getElementById("shadowtoggle"), list = document.getElementById("shadowlist");
  if (!t) return;
  t.checked = d.active;
  t.disabled = d.forced_by_env;
  t.onchange = async () => {
    try { await postJSON("api/shadow", { active: t.checked }); toast("Skuggläget har uppdaterats"); mountShadow(); }
    catch (e) { t.checked = !t.checked; toast(e.message); }
  };
  list.innerHTML = (d.forced_by_env ? `<div class="note">Påslaget med SHADOW_MODE i miljön.</div>` : "")
    + (d.active ? `<div class="note">${esc(I18N.tr(shadowScopeText(d)))}</div>` : "")
    + (d.actions.length ? `<div class="note" style="margin-bottom:6px">Hade gjort (senaste först):</div>` + d.actions.slice(0, 30).map((a) =>
      `<div style="display:flex;flex-wrap:wrap;column-gap:12px;padding:6px 0;border-top:1px solid var(--line)"><span class="note" style="min-width:120px">${esc(a.ts)}</span>
        <span style="flex:1 1 220px;min-width:0;overflow-wrap:anywhere"><b>${esc(a.what)}</b> <span class="note">${esc(a.detail || "")}</span></span></div>`).join("")
      : d.active ? `<div class="note">Inget ännu - åtgärder dyker upp här när EnergyWizard hade velat ändra något.</div>` : "");
}

// Elpris och avgifter per land (smartbox/nordpool.py cost_settings): land, elområde, moms, avgifter.
// #171: vänd tecknet på nätets och batteriets effekt (ew_settings; house_config.yaml går före om den anger det)
async function mountSignSettings() {
  let d; try { d = await api("api/sign-settings"); } catch (e) { return; }
  const card = document.getElementById("signcard"), body = document.getElementById("signbody");
  if (!card || !d || !d.ok) return;
  card.hidden = false;
  const row = (key, label, on, locked) => `<div class="togglerow" style="padding:6px 0;gap:12px"><span style="flex:1 1 auto;min-width:0">${label}${locked ? `<div class="note">Låst i house_config.yaml</div>` : ""}</span>
      <label class="switch" style="flex:none"><input type="checkbox" data-sign="${key}" ${on ? "checked" : ""} ${locked ? "disabled" : ""}><span class="slider"></span></label></div>`;
  body.innerHTML = row("grid", "Vänd tecknet på nätets effekt", d.grid, d.grid_locked) + (d.has_battery ? row("battery", "Vänd tecknet på batteriets effekt", d.battery, d.battery_locked) : "");
  body.querySelectorAll("[data-sign]").forEach((cb) => cb.onchange = async () => {
    try { await postJSON("api/sign-settings", { [cb.dataset.sign]: cb.checked }); toast("Sparat - syns i Översikt inom en minut"); }
    catch (e) { cb.checked = !cb.checked; toast(e.message); }
  });
}

async function mountPhoneSetting() {
  let d;
  try { d = await api("api/notify-target"); } catch (e) { return; }
  const card = document.getElementById("phonecard"), body = document.getElementById("phonebody");
  if (!card || !d) return;
  card.hidden = false;
  if (!d.ok) { body.innerHTML = `<div class="note">${esc(d.error || "")}</div>`; return; }
  if (d.env) { body.innerHTML = `<div class="note">Styrs av NOTIFY_TARGET i miljön: ${esc(d.env)}</div>`; return; }
  const opt = (v, label) => `<option value="${esc(v)}"${v === d.selected ? " selected" : ""}>${esc(label)}</option>`;
  const grp = (label, items) => items.length ? `<optgroup label="${label}">${items.join("")}</optgroup>` : "";
  body.innerHTML = `<select id="phonesel" style="width:100%"><option value="">Första telefonen i Home Assistant${d.phones[0] ? " (" + esc(d.phones[0]) + ")" : ""}</option>
      ${grp("Telefoner", d.phones.map((p) => opt(p, p.replace(/^mobile_app_/, ""))))}
      ${grp("Andra notify-tjänster", (d.others || []).map((p) => opt(p, "notify." + p)))}
      ${grp("Egna skript", (d.scripts || []).map((x) => opt(x.id, x.name)))}</select>
    <div class="note" style="margin-top:6px">Ett skript anropas med variablerna <code>title</code> (rubrik) och <code>message</code> (texten), t.ex. för att skicka vidare till högtalare, Telegram eller flera telefoner.</div>
    <label style="display:flex;gap:8px;align-items:flex-start;margin-top:10px"><input type="checkbox" id="phonehome"${d.home_only ? " checked" : ""} style="margin-top:3px">
      <span>Bara till den som är hemma<br><span class="note">Aviseringar om huset går till telefonerna som är hemma enligt Home Assistant. Är ingen hemma går de till alla. Vet Home Assistant inte var någon är går de till telefonen ovan.</span></span></label>
    <button class="icobtn" id="phonesave" style="margin-top:10px">Spara</button>`;
  document.getElementById("phonesave").onclick = async () => {
    try { const j = await postJSON("api/notify-target", { target: document.getElementById("phonesel").value, home_only: document.getElementById("phonehome").checked }); toast(j.message || "Sparat"); }
    catch (e) { toast(e.message); }
  };
}

function paintLogRequest(el, d) {
  if (!el) return;
  if (!d || !d.pending) { el.innerHTML = ""; return; }
  el.innerHTML = `<div class="note" style="margin-top:8px">En administratör har bett om den fullständiga loggen (14 dygn, sanerad). Den raderas efter 7 dagar.</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button class="icobtn" type="button" data-loganswer="send">Skicka loggen</button><button class="icobtn" type="button" data-loganswer="deny">Avvisa</button></div>`;
  el.querySelectorAll("[data-loganswer]").forEach((b) => b.onclick = () => answerLogRequest(b.dataset.loganswer));
}

async function answerLogRequest(decision) {
  if (decision === "send" && !confirm("Skickar den fullständiga loggen (14 dygn, sanerad) till EnergyWizards utvecklare. Den raderas efter 7 dagar och kan bara läsas av dem. Fortsätta?")) return;
  try {
    const r = await postJSON("api/support/request", { decision });
    toast(r.ref ? "Skickat: " + r.ref : "Begäran är avvisad");
    document.querySelectorAll("#lgreq, #supportreq").forEach((el) => { el.innerHTML = ""; });
  } catch (e) { toast(e.message || "Kunde inte svara på begäran"); }
}

async function mountSupportDiag() {
  const cb = document.getElementById("supporttoggle");
  if (!cb) return;
  try {
    const d = await api("api/support-diag");
    cb.checked = !!(d && d.enabled);
  } catch (e) { cb.checked = true; }
  cb.onchange = async () => {
    try {
      await postJSON("api/support-diag", { enabled: cb.checked });
      toast(cb.checked ? "Felsökningsutdrag är på" : "Felsökningsutdrag är av");
    } catch (e) { cb.checked = !cb.checked; toast(e.message); }
  };
  const ask = document.getElementById("supportapproval");
  if (!ask) return;
  try {
    const d = await api("api/support-approval");
    ask.checked = !!(d && d.approval_required);
    paintLogRequest(document.getElementById("supportreq"), d);
  } catch (e) { ask.checked = false; }
  ask.onchange = async () => {
    try {
      const d = await postJSON("api/support-approval", { approval_required: ask.checked });
      toast(ask.checked ? "Kräv mitt godkännande är på" : "Kräv mitt godkännande är av");
      paintLogRequest(document.getElementById("supportreq"), d);
    } catch (e) { ask.checked = !ask.checked; toast(e.message); }
  };
}

// Notiser: en strömbrytare per kategori (smartbox/notify_prefs.py). Sparas direkt när man slår om.
async function mountNotifyPrefs() {
  let d;
  try { d = await api("api/notify-prefs"); } catch (e) { d = null; }
  const card = document.getElementById("notifycard"), body = document.getElementById("notifybody");
  if (card && body && d && d.ok && currentPage === "installningar") {
    card.hidden = false;
    body.innerHTML = d.categories.map((c) => `<div class="togglerow" style="align-items:flex-start;gap:12px;padding:6px 0">
      <span style="flex:1 1 auto;min-width:0"><b>${esc(c.label)}</b><div class="note">${esc(c.desc)}</div></span>
      <label class="switch" style="flex:none"><input type="checkbox" data-notify="${esc(c.key)}" ${c.on ? "checked" : ""}><span class="slider"></span></label></div>`).join("");
    body.querySelectorAll("[data-notify]").forEach((cb) => cb.onchange = async () => {
      try { await postJSON("api/notify-prefs", { on: { [cb.dataset.notify]: cb.checked } }); toast(cb.checked ? "Notisen är på" : "Notisen är avstängd"); }
      catch (e) { cb.checked = !cb.checked; toast(e.message); }
    });
  }
  await mountLegacyNotify();
  scrollPending();
}

async function mountLegacyNotify() {
  let d;
  try { d = await api("api/notifications"); } catch (e) { return; }
  const card = document.getElementById("notifycard"), body = document.getElementById("notifybody");
  if (!card || !body || currentPage !== "installningar" || !d || !d.items || !d.items.length) return;
  card.hidden = false;
  body.insertAdjacentHTML("beforeend", d.items.map(i => `<div class="togglerow"><span>${esc(i.label)}</span><label class="switch"><input type="checkbox" class="notify-toggle" data-key="${esc(i.key)}" ${i.on ? "checked" : ""}><span class="slider"></span></label></div>`).join(""));
  body.querySelectorAll(".notify-toggle").forEach(cb => {
    cb.onchange = () => api(`api/notifications/${cb.dataset.key}`, { method: "POST", body: JSON.stringify({ value: cb.checked }) }).catch(() => { cb.checked = !cb.checked; });
  });
}

async function mountNotifyLog() {
  const slot = document.getElementById("notifylog");
  const card = document.getElementById("notifylogcard");
  if (!slot || !card || currentPage !== "installningar") return;
  const nl = await api("api/notify-log?days=7").catch(() => null);
  if (!slot.isConnected || currentPage !== "installningar" || !nl || !nl.ok || !window.EWJournal) return;
  card.hidden = false;
  slot.innerHTML = EWJournal.notifyHtml(nl);
  scrollPending();
}

// #780: rekommenderat skydd (rumsåterkoppling + ramp + tillsatsvakt). Visas i givarkortet
// (startguiden/entitetsväljaren) och på Värmepump-sidan: mjuk rekommendation när rumsgivare
// finns men återkopplingen är av, skugga först, aktivera med ett klick, och en statusrad som
// visar vilka skydd som är aktiva. Standardvärden fylls bara i för osatta nycklar (servern).
async function mountHeatFeedbackBox(el, alwaysStatus, onDone) {
  if (!el) return;
  let r;
  try { r = await api("api/heat-feedback"); } catch (e) { return; }
  const modeLabel = { av: "Av", skugga: "Skugga", "på": "På" }[r.mode] || r.mode;
  const ramp = r.ramp_active ? `${String(r.ramp_step).replace(".", ",")} °C / ${r.ramp_minutes} min` : "Av";
  const aux = r.aux_guard_active ? `${r.aux_guard_dm} <span>gradminuter</span>` : "Av";
  const status = `<div class="note" style="margin-top:8px"><span>Skydd:</span> <span>Rumsåterkoppling</span> ${modeLabel} · <span>Ramp</span> ${ramp} · <span>Tillsatsvakt</span> ${aux}</div>`;
  let box = "";
  if (r.recommend) {
    box = `<div style="margin-top:10px;padding:10px 12px;border-radius:10px;background:rgba(245,158,11,.12)">
      <b>Rekommenderat: rumsåterkoppling</b>
      <div class="note" style="margin-top:4px">Du har rumsgivare men rumsåterkopplingen är av. Den är oftast den största pris-mot-komfort-vinsten: börvärdet följer hur varmt huset faktiskt är i stället för bara värmekurvan.</div>
      <div class="note" style="margin-top:4px">Starta i skuggläge först: då loggas bara vad den hade gjort, så du ser att givaren sitter bra (inte i sol, vid kamin eller i kök) innan den styr på riktigt. Ramp och tillsatsvakt följer med som skydd när pumpen rapporterar gradminuter eller framledning.</div>
      <button class="icobtn" data-hf-rec="skugga" style="margin-top:8px">Starta rekommenderat skydd i skuggläge</button></div>`;
  } else if (r.mode === "skugga") {
    box = `<div style="margin-top:10px;padding:10px 12px;border-radius:10px;background:rgba(56,189,248,.12)">
      <b>Rumsåterkopplingen går i skuggläge</b>
      <div class="note" style="margin-top:4px">I loggen (Prio 5b) ser du så här hade det styrt, utan att pumpen påverkas. Ser det bra ut aktiverar du med ett klick.</div>
      <button class="icobtn" data-hf-rec="på" style="margin-top:8px">Aktivera rumsåterkopplingen</button></div>`;
  }
  el.innerHTML = box + (alwaysStatus || box ? status : "");
  el.querySelectorAll("[data-hf-rec]").forEach((b) => b.onclick = async () => {
    try {
      await postJSON("api/heat-feedback", { recommended: b.dataset.hfRec });
      toast("Sparat - gäller från nästa beslut (inom 15 min)");
      if (onDone) onDone(); else mountHeatFeedbackBox(el, alwaysStatus, onDone);
    } catch (e) { toast(e.message); }
  });
}

// Givare: innegivare (med korrigering och fukt), utegivare. Inget förval i koden - förslagen kommer från namnen i HA.
async function mountSensorSettings() {
  let d;
  try { d = await api("api/sensors"); } catch (e) { return; }
  const card = document.getElementById("sensorcard"), body = document.getElementById("sensorbody");
  if (!card || !d || !d.ok) { if (card && d && d.error) { card.hidden = false; body.innerHTML = `<div class="note">${esc(d.error)}</div>`; } return; }
  card.hidden = false;
  const sel = {}; (d.selected.indoor || []).forEach((x) => sel[x.entity] = x);
  const num = (v) => v == null ? "–" : `${String(v).replace(".", ",")} °C`;
  // Fuktgivaren på samma enhet hittas på namnet (…_temperature -> …_humidity)
  const humFor = (e) => { const base = e.replace(/_(temperature|temperatur|temp)(_\d+)?$/, "");
    const h = d.humidities.find((x) => x.entity.startsWith(base) && /humid|fukt/.test(x.entity)); return h ? h.entity : ""; };
  const anySel = Object.keys(sel).length > 0;
  const rows = d.temperatures.map((t) => {
    const cur = sel[t.entity] || {};
    if (t.suggest_outdoor)            // utegivare räknas aldrig in i innetemperaturen (issue #149) - välj den nedan
      return `<div class="sensrow" data-e="${esc(t.entity)}" data-out="1" style="display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;padding:7px 0;border-top:1px solid var(--line)">
        <span style="flex:1 1 220px;min-width:0;overflow-wrap:anywhere">🌳 ${esc(t.name)} <span class="note">${num(t.value)}</span>
        <div class="note">Utegivare – räknas inte in i innetemperaturen. Välj den som utegivare nedan.</div></span></div>`;
    const on = sel[t.entity] || (!anySel && t.suggest_indoor);
    return `<div class="sensrow" data-e="${esc(t.entity)}" style="display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;padding:7px 0;border-top:1px solid var(--line)">
      <label style="display:flex;gap:8px;align-items:center;flex:1 1 220px;min-width:0"><input type="checkbox" class="senson"${on ? " checked" : ""}>
        <span style="min-width:0;overflow-wrap:anywhere">${t.suggest_indoor ? "⭐ " : ""}${esc(t.name)} <span class="note">${num(t.value)}</span></span></label>
      <label class="note" style="display:flex;gap:6px;align-items:center">Korrigering <input class="sensoff" inputmode="decimal" style="width:64px" value="${esc(cur.offset ? String(cur.offset).replace(".", ",") : "")}" placeholder="0"> °C</label>
      <input type="hidden" class="senshum" value="${esc(cur.humidity || humFor(t.entity))}"></div>`;
  }).join("");
  const outdoor = d.selected.outdoor || (d.temperatures.find((t) => t.suggest_outdoor) || {}).entity || "";
  body.innerHTML = `
    <div class="note" style="margin-bottom:6px">${d.temperatures.length} temperaturgivare i Home Assistant${anySel ? "" : " - förslagen är förkryssade, kontrollera och spara"}.</div>
    <input id="sensfilter" placeholder="Sök givare…" style="width:100%;margin-bottom:6px">
    <div id="senslist" style="max-height:420px;overflow-y:auto">${rows || `<div class="note">Inga temperaturgivare hittades.</div>`}</div>
    <label style="display:flex;flex-direction:column;gap:4px;margin-top:12px"><span class="note">Utegivare (annars används värmepumpens)</span>
      <select id="sensout"><option value="">– ingen –</option>${d.temperatures.map((t) => `<option value="${esc(t.entity)}"${t.entity === outdoor ? " selected" : ""}>${t.suggest_outdoor ? "⭐ " : ""}${esc(t.name)} (${num(t.value)})</option>`).join("")}</select></label>
    <button class="icobtn" id="senssave" style="margin-top:10px">Spara givare</button>
    <div id="senshf"></div>`;
  mountHeatFeedbackBox(document.getElementById("senshf"));
  document.getElementById("sensfilter").oninput = (ev) => {
    const q = ev.target.value.toLowerCase();
    body.querySelectorAll(".sensrow").forEach((r) => r.hidden = q && !r.textContent.toLowerCase().includes(q) && !r.dataset.e.includes(q));
  };
  document.getElementById("senssave").onclick = async () => {
    const indoor = [...body.querySelectorAll(".sensrow:not([data-out])")].filter((r) => r.querySelector(".senson").checked).map((r) => {
      const t = d.temperatures.find((x) => x.entity === r.dataset.e);
      return { entity: r.dataset.e, label: (sel[r.dataset.e] || {}).label || t.name, offset: r.querySelector(".sensoff").value, humidity: r.querySelector(".senshum").value };
    });
    try {
      const j = await postJSON("api/sensors", { indoor, outdoor: document.getElementById("sensout").value });
      toast(j.message || "Sparat"); mountSensorSettings();
    } catch (e) { toast(e.message); }
  };
}

async function mountPriceSettings() {
  let d, schedules = [];
  try { d = await api("api/price-settings"); } catch (e) { return; }
  const card = document.getElementById("pricecard"), body = document.getElementById("pricebody");
  if (!card || !d.ok) return;
  card.hidden = false;
  moneyCurrency = d.currency;
  moneySymbol = d.symbol;
  const field = (id, label, val, hint, mode = "decimal") => `<label style="display:flex;flex-direction:column;gap:4px;flex:1 1 170px;min-width:0">
      <span class="note">${label}</span><input id="${id}" inputmode="${mode}" value="${esc(val ?? "")}" style="width:100%">${hint ? `<span class="note" style="font-size:.78rem">${hint}</span>` : ""}</label>`;
  const draw = () => {
    const c = d.countries[d.country] || d.countries.SE, sym = d.symbol;
    body.innerHTML = `
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <label style="display:flex;flex-direction:column;gap:4px;flex:1 1 170px"><span class="note">Land</span>
          <select id="pcountry">${Object.entries(d.countries).map(([k, v]) => `<option value="${esc(k)}"${k === d.country ? " selected" : ""}>${esc(v.name)}</option>`).join("")}</select></label>
        <label style="display:flex;flex-direction:column;gap:4px;flex:1 1 170px"><span class="note">Elområde</span>
          <select id="parea">${c.areas.map((a) => `<option${a === d.area ? " selected" : ""}>${a}</option>`).join("")}</select></label>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:10px">
        ${field("ptimezone", "Price timezone", d.timezone, "E.g. Australia/Sydney, Australia/Brisbane or Australia/Adelaide", "text")}
        ${field("pvat", "Moms (%)", d.vat_pct, `Standard för ${esc(c.name)}: ${String(c.vat_pct).replace(".", ",")} %`)}
        ${field("pbuy", `<span>Avgifter vid köp</span> (${esc(sym)}/kWh, <span>inkl. moms</span>)`, d.buy_extra, "Nätöverföring + energiskatt + elhandlarens påslag")}
        ${field("psell", `<span>Ersättning vid försäljning</span> (${esc(sym)}/kWh)`, d.sell_extra, "Utöver spotpriset, t.ex. nätnytta")}
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:10px">
        <label style="display:flex;flex-direction:column;gap:4px;flex:1 1 170px;min-width:0"><span class="note">Köpavtal</span><select id="pbuymode"><option value="spot"${!["fixed", "hdo"].includes(d.buy_mode) ? " selected" : ""}>Spotpris</option><option value="fixed"${d.buy_mode === "fixed" ? " selected" : ""}>Fast pris</option>${d.country === "CZ" ? `<option value="hdo"${d.buy_mode === "hdo" ? " selected" : ""}>NT/VT enligt HDO</option>` : ""}</select></label>
        ${field("pbuyfixed", `<span>Fast inköpspris</span> (${esc(sym)}/kWh, <span>inkl. moms</span>)`, d.buy_fixed ?? "", "Endast elhandel; avgifter och distribution läggs till separat")}
        <label style="display:flex;flex-direction:column;gap:4px;flex:1 1 170px;min-width:0"><span class="note">Säljavtal</span><select id="psellmode"><option value="spot"${d.sell_mode !== "fixed" ? " selected" : ""}>Spotpris</option><option value="fixed"${d.sell_mode === "fixed" ? " selected" : ""}>Fast pris</option></select></label>
        ${field("psellfixed", `<span>Fast försäljningspris</span> (${esc(sym)}/kWh)`, d.sell_fixed ?? "", "Slutpris enligt avtal; justeringen ovan läggs till")}
      </div>
      <div class="note">Även fasta priser och HDO kräver en fungerande spotprissensor för EnergyWizards planering och försäljningspris.</div>
      <details id="phdodetails" style="margin-top:12px"${d.country !== "CZ" ? " hidden" : ""}${(d.hdo_entity || d.buy_mode === "hdo") && d.country === "CZ" ? " open" : ""}><summary><b>HDO-schema och distribution</b></summary>
        <label style="display:flex;flex-direction:column;margin-top:8px"><span class="note">HDO-schema från Home Assistant</span>
          <select id="phdo"><option value="">Av</option>${schedules.map(e => `<option value="${esc(e.entity_id)}"${e.entity_id === d.hdo_entity ? " selected" : ""}>${esc(e.name)} · ${esc(e.entity_id)}</option>`).join("")}${d.hdo_entity && !schedules.some(e => e.entity_id === d.hdo_entity) ? `<option value="${esc(d.hdo_entity)}" selected>${esc(d.hdo_entity)} (otillgänglig)</option>` : ""}</select></label>
        <div id="phdostatus" class="note" role="status" hidden></div>
        <div id="phdobuy" style="margin-top:10px">
          <label style="display:flex;flex-direction:column;gap:4px"><span class="note">Priskälla för NT/VT</span><select id="phdopricesource"><option value="manual"${d.hdo_price_source !== "ha" ? " selected" : ""}>Ange priser manuellt</option><option value="ha"${d.hdo_price_source === "ha" ? " selected" : ""}>Hämta båda priserna från ČEZ HDO</option></select></label>
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px">
            ${field("pbuynt", `<span>Slutpris NT</span> (${esc(sym)}/kWh, <span>inkl. moms</span>)`, d.buy_nt ?? "", "")}
            ${field("pbuyvt", `<span>Slutpris VT</span> (${esc(sym)}/kWh, <span>inkl. moms</span>)`, d.buy_vt ?? "", "")}
          </div>
          <div class="note">Ange slutpriser inklusive moms, distribution och leverantörens avgifter. Samma gäller priser hämtade från ČEZ HDO. Inga köpavgifter, tidstariffer eller distributionspåslag läggs till i detta läge.</div>
          <div class="note">Båda priskällorna kräver HDO-schemat ovan. Saknas framtida intervall används det högre priset. Vid avbrott i Home Assistant används senast sparade NT/VT-priser.</div>
        </div>
        <details id="phdohelp" style="margin-top:8px"><summary>Hur installerar jag ČEZ HDO?</summary>
          <div class="note" style="margin-top:8px">För anslutningar hos ČEZ Distribuce. En separat Home Assistant-integration behövs; EnergyWizard installerar den inte automatiskt.</div>
          <ol class="note" style="padding-left:24px;line-height:1.6">
            <li>Öppna HACS, eller Inställningar → Marketplace i nyare Home Assistant, och sök efter ČEZ HDO. Om den saknas, lägg till Cmajda/ha_cez_distribuce som ett eget integrationsarkiv.</li>
            <li>Installera ČEZ HDO och starta om Home Assistant enligt integrationens anvisningar.</li>
            <li>Öppna Inställningar → Enheter och tjänster → Lägg till integration → ČEZ HDO. Ange anläggningens EAN och HDO-signal och slutför eventuell CAPTCHA.</li>
            <li>När HDO-schemat finns, ladda om EnergyWizard och välj anläggningens schemasensor här. Välj sedan köpavtal och fyll i motsvarande priser från din faktura.</li>
          </ol>
          <div class="note">Välj schemasensorn, inte sensorn för aktuell total elpris. För andra nätägare stöds ännu inte hämtning av HDO-schema här.</div>
          <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:8px">
            <a href="https://my.home-assistant.io/redirect/hacs_repository/?category=Integration&amp;owner=Cmajda&amp;repository=ha_cez_distribuce" target="_blank" rel="noopener noreferrer">Öppna ČEZ HDO i HACS / Marketplace</a>
            <a href="https://github.com/Cmajda/ha_cez_distribuce/wiki/User-Guide-CS" target="_blank" rel="noopener noreferrer">Installationsguide för ČEZ HDO</a>
            <a href="https://www.hacs.xyz/docs/marketplace/" target="_blank" rel="noopener noreferrer">HACS och Marketplace</a>
          </div>
        </details>
        <div id="phdodistribution" style="margin-top:8px">
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px">
          ${field("pnt", `<span>Distribution NT</span> (${esc(sym)}/kWh, <span>inkl. moms</span>)`, d.distribution_nt ?? "", "Endast rörlig distribution, inte elhandel")}
          ${field("pvt", `<span>Distribution VT</span> (${esc(sym)}/kWh, <span>inkl. moms</span>)`, d.distribution_vt ?? "", "Ta bort samma avgift från köpavgiften ovan")}
        </div>
        <div class="note">Använder framtida NT/VT-intervall från ČEZ HDO. Saknas schema används den högre distributionsavgiften. Fasta månadsavgifter ingår inte. HDO påverkar bara köp.</div>
        </div>
      </details>
      <label style="display:flex;gap:8px;align-items:center;margin-top:10px"><input type="checkbox" id="psellvat"${d.sell_vat ? " checked" : ""}> Moms på såld el (oftast nej för privatpersoner)</label>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px">
        ${field("psellfactor", "Faktor vid positivt spotpris", d.sell_factor ?? 1, "")}
        ${field("psellnegativefactor", "Faktor vid negativt spotpris", d.sell_negative_factor ?? 1, "")}
      </div>
      <div class="note">Faktorerna gäller spotdelen. Tillägget läggs på efteråt. Fast säljpris påverkas inte.</div>
      <details id="ptoudetails" style="margin-top:12px"${d.tou_extra ? " open" : ""}><summary><b>Tidstariff</b> <span class="note">(dyrare nätavgift under höglasttid)</span></summary>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px">
          ${field("ptou", `Tillägg under höglast (${sym}/kWh, inkl. moms)`, d.tou_extra || "", "0 eller tomt = ingen tidstariff")}
          ${field("ptouh", "Timmar", d.tou_hours, "T.ex. 6-22 = 06:00–21:59", "text")}
          ${field("ptoum", "Månader", d.tou_months, "T.ex. 11-3 = november–mars", "text")}
        </div>
        <label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" id="ptouwd"${d.tou_weekdays ? " checked" : ""}> Bara vardagar</label>
        <div class="note" style="margin-top:6px">Står på elräkningen eller nätbolagets sida (t.ex. Ellevio, E.ON, Vattenfall). Batteriplanen, planklockan och kostnaderna räknar med den.</div>
      </details>
      <details style="margin-top:12px"${["egen", "av"].includes((d.power_high || {}).choice) ? " open" : ""}><summary><b>Effekttariff</b> <span class="note">(höglasttid för effektvaktens gränser)</span></summary>
        <label style="display:flex;flex-direction:column;gap:4px;margin-top:8px;max-width:420px"><span class="note">Höglasttid</span>
          <select id="phchoice">
            <option value="tidstariff"${!["egen", "av"].includes((d.power_high || {}).choice) ? " selected" : ""}>Samma tider som tidstariffen (eller 07–20 vardagar nov–mars)</option>
            <option value="egen"${(d.power_high || {}).choice === "egen" ? " selected" : ""}>Egna tider</option>
            <option value="av"${(d.power_high || {}).choice === "av" ? " selected" : ""}>Ingen höglasttid</option>
          </select></label>
        <div id="phown" style="display:${(d.power_high || {}).choice === "egen" ? "block" : "none"}">
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px">
            ${field("phh", "Timmar", (d.power_high || {}).hours || "7-20", "T.ex. 7-20 = 07:00–19:59", "text")}
            ${field("phm", "Månader", (d.power_high || {}).months || "11-3", "T.ex. 11-3 = november–mars", "text")}
          </div>
          <label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" id="phwd"${(d.power_high || {}).weekdays !== false ? " checked" : ""}> Bara vardagar</label>
        </div>
        <div class="note" style="margin-top:6px">Effektavgift tas efter din högsta timme under höglasttid. Står på nätbolagets sida.</div>
      </details>
      <div id="pricesrc" style="margin-top:12px"></div>
      <div id="priceexample" style="margin-top:12px;padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:var(--card2);line-height:1.5">
        Exempel: spotpris <span data-noi18n>1,00 ${sym}</span> exkl. moms blir <b>${kr(d.example.buy)} ${sym}/kWh</b> att köpa och <b>${kr(d.example.sell)} ${sym}/kWh</b> att sälja.</div>
      <button class="icobtn" id="psave" style="margin-top:10px">Spara</button>`;
    const loadSchedules = async () => {
      if (d.country !== "CZ" || !document.getElementById("phdodetails").open) return;
      const select = document.getElementById("phdo");
      try {
        const h = await api("api/distribution-schedules");
        if (!select.isConnected || !h.ok) return;
        const selected = select.value;
        schedules = h.entities || [];
        const status = document.getElementById("phdostatus");
        status.hidden = schedules.length > 0;
        status.textContent = schedules.length ? "" : "Inget kompatibelt HDO-schema hittades. Följ installationsguiden nedan eller kontrollera din ČEZ HDO-integration.";
        if (!schedules.length) document.getElementById("phdohelp").open = true;
        select.innerHTML = `<option value="">Av</option>${schedules.map(e => `<option value="${esc(e.entity_id)}"${e.entity_id === selected ? " selected" : ""}>${esc(e.name)} · ${esc(e.entity_id)}</option>`).join("")}${selected && !schedules.some(e => e.entity_id === selected) ? `<option value="${esc(selected)}" selected>${esc(selected)} (otillgänglig)</option>` : ""}`;
        showHdoPrices();
      } catch (e) { /* keep selected entity if HA is temporarily unavailable */ }
    };
    const showHdoPrices = () => {
      const fromHa = document.getElementById("phdopricesource").value === "ha";
      const row = schedules.find(e => e.entity_id === document.getElementById("phdo").value);
      for (const [id, key] of [["pbuynt", "nt"], ["pbuyvt", "vt"]]) {
        const input = document.getElementById(id);
        input.disabled = fromHa;
        if (fromHa) input.value = row && row[key] != null && Number.isFinite(Number(row[key])) ? row[key] : "";
      }
    };
    document.getElementById("phdopricesource").onchange = showHdoPrices;
    document.getElementById("phdo").onchange = showHdoPrices;
    document.getElementById("phdodetails").ontoggle = loadSchedules;
    showHdoPrices();
    if (d.country === "CZ" && d.hdo_entity) loadSchedules();
    for (const [mode, fixed] of [["pbuymode", "pbuyfixed"], ["psellmode", "psellfixed"]]) {
      const select = document.getElementById(mode), field = document.getElementById(fixed).parentElement;
      const show = () => {
        field.style.display = select.value === "fixed" ? "flex" : "none";
        if (mode === "psellmode") d.sell_mode = select.value;
        document.getElementById("priceexample").hidden = d.buy_mode !== "spot" || d.sell_mode !== "spot" || select.value !== "spot";
        if (mode === "pbuymode") {
          d.buy_mode = select.value;
          const hdo = d.country === "CZ" && select.value === "hdo";
          document.getElementById("phdobuy").hidden = !hdo;
          document.getElementById("phdodistribution").hidden = hdo;
          document.getElementById("priceexample").hidden = d.buy_mode !== "spot" || d.sell_mode !== "spot";
          document.getElementById("ptoudetails").hidden = hdo;
          document.getElementById("pbuy").parentElement.style.display = hdo ? "none" : "flex";
          if (hdo) document.getElementById("phdodetails").open = true;
        }
      };
      select.onchange = show; show();
    }
    document.getElementById("pcountry").onchange = (e) => {
      const k = e.target.value, cc = d.countries[k];
      Object.assign(d, { country: k, area: cc.areas[0], vat_pct: cc.vat_pct, currency: cc.currency, symbol: cc.symbol, timezone: cc.timezone,
        buy_mode: k !== "CZ" && d.buy_mode === "hdo" ? "spot" : d.buy_mode,
        buy_extra: k === "SE" ? 0.62675 : 0, sell_extra: k === "SE" ? 0.02125 : 0 });
      draw();
      mountPriceSource("pricesrc", d.country);
    };
    document.getElementById("phchoice").onchange = (e) => { document.getElementById("phown").style.display = e.target.value === "egen" ? "block" : "none"; };
    document.getElementById("psave").onclick = async () => {
      const v = (id) => (document.getElementById(id) || {}).value;
      try {
        await postJSON("api/price-settings", { country: v("pcountry"), area: v("parea"), timezone: v("ptimezone"), vat_pct: v("pvat"), buy_extra: v("pbuy"),
          buy_mode: v("pbuymode"), buy_fixed: v("pbuyfixed"), sell_mode: v("psellmode"), sell_fixed: v("psellfixed"),
          hdo_entity: v("phdo"), distribution_nt: v("pnt"), distribution_vt: v("pvt"),
          buy_nt: v("pbuynt"), buy_vt: v("pbuyvt"), hdo_price_source: v("phdopricesource"),
          sell_extra: v("psell"), sell_vat: document.getElementById("psellvat").checked,
          sell_factor: v("psellfactor"), sell_negative_factor: v("psellnegativefactor"),
          tou_extra: v("ptou"), tou_hours: v("ptouh"), tou_months: v("ptoum"), tou_weekdays: document.getElementById("ptouwd").checked,
          power_high: { choice: v("phchoice"), hours: v("phh"), months: v("phm"), weekdays: document.getElementById("phwd").checked } });
        toast("Sparat - priser och kostnader räknas om inom en minut");
        mountPriceSettings();
      } catch (e) { toast(e.message); }
    };
  };
  draw();
  mountPriceSource("pricesrc", d.country);
}

// Priskälla: en prissensor i Home Assistant (Nord Pool, ENTSO-e, EPEX Spot, Energi Data Service, Octopus, Amber ...)
// eller standard (elprisetjustnu.se, bara Sverige). Visas både under Inställningar och i entitetsväljaren.
async function mountPriceSource(slotId, country) {
  const slot = document.getElementById(slotId);
  if (!slot) return;
  slot.innerHTML = `<div class="note">Letar efter prissensorer i Home Assistant…</div>`;
  let d;
  try { d = await api("api/price-entities"); } catch (e) { slot.innerHTML = ""; return; }
  if (!slot.isConnected) return;                           // fliken byttes medan hämtningen pågick
  // #392: Nord Pools öppna portal täcker de här länderna - där behövs ingen prissensor i HA
  const npAuto = ["NO", "DK", "FI", "EE", "LV", "LT", "DE", "NL", "BE", "AT", "FR", "PL", "GB"].includes(country);
  const opts = [`<option value="">${country && country !== "SE" ? (npAuto ? "Standard: Nord Pool (automatiskt)" : "Ingen vald") : "Standard: elprisetjustnu.se (Sverige)"}</option>`]
    .concat(d.entities.map((e) => `<option value="${esc(e.entity_id)}"${e.entity_id === d.selected ? " selected" : ""}>${esc(e.name)} · ${esc(e.integration)}${e.unit ? " · " + esc(e.unit) : ""}</option>`))
    // Vald sensor som inte (längre) finns i HA: visa den som vald i stället för att väljaren tyst visar standard
    .concat(d.selected && !d.entities.some((e) => e.entity_id === d.selected)
      ? [`<option value="${esc(d.selected)}" selected>${esc(d.selected)} · hittas inte i Home Assistant</option>`] : []);
  slot.innerHTML = `
    <label style="display:flex;flex-direction:column;gap:4px"><span class="note">Priskälla (spotpriset per kvart/timme)</span>
      <select id="psrc" style="max-width:100%">${opts.join("")}</select></label>
    ${d.auto ? `<div class="note" style="margin-top:4px">Prissensorn är vald automatiskt. Välj en annan om du vill och tryck Använd priskällan.</div>` : ""}
    ${npAuto ? `<div class="note" style="margin-top:4px">Spotpriset hämtas automatiskt från Nord Pool. Välj en prissensor bara om du hellre vill använda din elleverantörs pris. Slutar sensorn fungera tar Nord Pool över.</div>` : ""}
    <div class="note" style="margin-top:4px">${d.entities.length ? `${d.entities.length} prissensor${d.entities.length > 1 ? "er" : ""} hittades i Home Assistant.`
      : npAuto ? `Ingen prissensor hittades i Home Assistant. Det behövs inte.` : `Ingen prissensor hittades. Installera t.ex. <a href="https://github.com/custom-components/nordpool" target="_blank" rel="noopener">Nord Pool</a>,
        <a href="https://github.com/JaccoR/hass-entso-e" target="_blank" rel="noopener">ENTSO-e</a> (hela Europa),
        Energi Data Service (Danmark) eller Octopus Energy (Storbritannien) i Home Assistant och skanna igen.`}</div>
    ${country === "CZ" ? `<div class="note">Råa OTE-spotpriser är normalt utan moms. Kontrollera om den valda sensorn redan inkluderar moms innan du sparar.</div>` : ""}
    <div id="psrcsensor"${d.selected ? "" : " hidden"}>
    <label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" id="psrcvat"${d.includes_vat ? " checked" : ""}>
      Priset i sensorn är redan inklusive moms (Nord Pool och Octopus brukar vara det, ENTSO-e och EPEX inte)</label>
    <label style="display:flex;flex-direction:column;gap:4px;margin-top:8px">Publicerade priser
      <select id="psrcfinal">
        <option value="auto"${d.final === "auto" ? " selected" : ""}>Automatiskt (Amber uppdateras var 5:e minut)</option>
        <option value="true"${d.final === "true" ? " selected" : ""}>Slutgiltiga när de publicerats (dagen före-priser)</option>
        <option value="false"${d.final === "false" ? " selected" : ""}>Uppdatera aktuella och kommande priser var 5:e minut</option>
      </select></label>
    <label style="display:flex;flex-direction:column;gap:4px;margin-top:8px">Sensor för aktuellt pris (valfri)
      <input id="psrccurrent" value="${esc(d.current_entity || "")}" placeholder="sensor.amber_general_price">
      <span class="note">Använd det aktuella priset, inte prognosen. Ambers motsvarande _price-sensor provas automatiskt. Välj den här om den har bytt namn.</span></label>
    </div>
    <button class="icobtn" id="psrcsave" style="margin-top:8px">Använd priskällan</button>`;
  // Moms, publicering och aktuellt pris gäller bara en vald prissensor i HA
  slot.querySelector("#psrc").onchange = (e) => { slot.querySelector("#psrcsensor").hidden = !e.target.value; };
  slot.querySelector("#psrcsave").onclick = async () => {
    try { await postJSON("api/price-source", { ha_entity: slot.querySelector("#psrc").value, includes_vat: slot.querySelector("#psrcvat").checked,
      final: slot.querySelector("#psrcfinal").value, current_entity: slot.querySelector("#psrccurrent").value });
      toast("Priskällan sparad - priserna hämtas om inom en minut"); }
    catch (e) { toast(e.message); }
  };
}

async function mountBatteryPowerTest() {
  let d;
  try { d = await api("api/battery-power-test"); } catch (e) { return; }
  if (!d.has_battery) return;
  document.getElementById("batpowercard").hidden = false;
  const kw = (w) => (w == null ? "ej uppmätt" : effekt(w));
  const draw = () => {
    const r = d.result || {}, v = d.valid_w || {}, s = d.status;
    const line = (k, name) => `${name}: <b>${kw(v[k])}</b> (tak ${effekt(d.max_w[k])})` +
      (r[k] && v[k] == null ? ` <span class="note">senast ${esc(String(r[k].at).slice(0, 10))}, för gammalt</span>` : r[k] && v[k] != null ? ` <span class="note">${esc(String(r[k].at).replace("T", " ").slice(0, 16))}${r[k].limited ? ", begränsat av säkringen" : ""}</span>` : "");
    let html = `<div>${line("charge", "Laddning")}</div><div>${line("discharge", "Urladdning")}</div>`;
    if (s && s.state === "running") html += `<div class="note" style="margin-top:6px">⏳ Provet pågår${(s.steps || []).length ? ": " + esc(s.steps.map((x) => x.note || x.name).filter(Boolean).join(" ")) : ""}</div>`;
    else if (s && s.summary) html += `<div class="note" style="margin-top:6px">${esc(s.summary)} ${(s.steps || []).map((x) => esc(x.note || "")).join(" ")}</div>`;
    document.getElementById("batpowerbody").innerHTML = html;
    const busy = (s && s.state === "running") || d.requested;
    const btn = document.getElementById("batpowerrun");
    btn.disabled = busy || !d.can_run;
    document.getElementById("batpowernote").textContent = d.can_run ? "Det automatiska provet hoppas över när den uppmätta effekten redan når taket (max_power_w i house_config.yaml)."
      : "Slå på styrning av batteriet först (battery: control: styr). Provet skickar riktiga kommandon.";
  };
  const nightly = document.getElementById("batpowernight"), tm = document.getElementById("batpowertime");
  nightly.checked = d.enabled; tm.value = d.time;
  draw();
  nightly.onchange = async () => { try { await postJSON("api/battery-power-test/settings", { enabled: nightly.checked }); toast("Sparat"); } catch (e) { nightly.checked = !nightly.checked; toast(e.message); } };
  tm.onchange = async () => { try { await postJSON("api/battery-power-test/settings", { time: tm.value }); toast("Sparat"); } catch (e) { tm.value = d.time; toast(e.message); } };
  document.getElementById("batpowerrun").onclick = async () => {
    if (!confirm("Provet laddar och laddar ur batteriet med full effekt i ca 10 minuter och pausar billaddningen. Urladdningen säljer till nätet. Starta?")) return;
    try { await postJSON("api/battery-power-test/start", { confirm: true }); d.requested = true; draw(); toast("Provet startar inom några sekunder"); } catch (e) { toast(e.message); }
  };
  const poll = async () => {
    if (!document.getElementById("batpowercard")) return;
    try { d = await api("api/battery-power-test"); draw(); } catch (_) {}
    setTimeout(poll, (d.status && d.status.state === "running") || d.requested ? 5000 : 60000);
  };
  setTimeout(poll, 5000);
}

async function mountBatteryPlanSettings() {
  let d;
  try { d = await api("api/battery-plan-settings"); } catch (e) { return; }
  if (!d.has_battery) return;
  document.getElementById("batplancard").hidden = false;
  const draw = () => {
    document.getElementById("batstyle").innerHTML = d.styles.map((k) =>
      `<button class="icobtn${k === d.style ? " on" : ""}" data-style="${k}" style="${k === d.style ? "outline:2px solid var(--acc)" : ""}">${esc(BAT_STYLES[k][0])}</button>`).join("");
    document.getElementById("batstyledesc").textContent = BAT_STYLES[d.style][1];
    document.querySelectorAll("#batstyle [data-style]").forEach((b) => b.onclick = async () => {
      try { await postJSON("api/battery-plan-settings", { style: b.dataset.style }); d.style = b.dataset.style; draw(); toast("Sparat - gäller från nästa plan (inom 15 min)"); }
      catch (e) { toast(e.message); }
    });
  };
  draw();
  const cb = document.getElementById("batexport");
  cb.checked = d.allow_export;
  const support = document.getElementById("batsupportarbitrage");
  support.checked = d.support_arbitrage;
  support.disabled = !cb.checked;
  cb.onchange = async () => {
    try {
      await postJSON("api/battery-plan-settings", { allow_export: cb.checked });
      support.disabled = !cb.checked;
    } catch (_) {
      cb.checked = !cb.checked;
    }
  };
  support.onchange = async () => {
    support.disabled = true;
    try {
      await postJSON("api/battery-plan-settings", { support_arbitrage: support.checked });
      toast("Sparat - gäller från nästa plan (inom 15 min)");
    } catch (e) {
      support.checked = !support.checked;
      toast(e.message);
    } finally {
      support.disabled = !cb.checked;
    }
  };
  const wear = document.getElementById("batwearore");
  wear.value = d.wear_ore_per_kwh ?? "";
  wear.placeholder = d.wear_default_ore_per_kwh ?? "";
  wear.onchange = async () => {
    try {
      const value = String(wear.value).trim();
      const result = await postJSON("api/battery-plan-settings", { wear_ore_per_kwh: value === "" ? null : Number(value) });
      d.wear_ore_per_kwh = result.battery_wear_ore_per_kwh !== undefined ? result.battery_wear_ore_per_kwh : (value === "" ? null : Number(value)); wear.value = d.wear_ore_per_kwh ?? ""; toast("Sparat - gäller från nästa plan (inom 15 min)");
    } catch (e) { wear.value = d.wear_ore_per_kwh ?? ""; toast(e.message); }
  };
  for (const [id, key] of [["batnormalmax", "normal_max_soc"], ["batreservebuffer", "discharge_buffer_soc"]]) {
    const input = document.getElementById(id);
    input.value = d[key];
    input.onchange = async () => {
      try {
        const value = String(input.value).trim();
        if (!value || !Number.isFinite(Number(value))) throw new Error("Ogiltiga batterigränser");
        const result = await postJSON("api/battery-plan-settings", { [key]: Number(value) });
        d[key] = result[key]; input.value = d[key]; toast("Sparat");
      } catch (e) { input.value = d[key]; toast(e.message); }
    };
  }
}

function mountLangSelect(slotId, saveForInstall) {
  const slot = document.getElementById(slotId);
  if (!slot || !window.I18N) return;
  I18N.ready.then(() => {
    slot.innerHTML = I18N.selectHtml(slotId + "_sel");
    document.getElementById(slotId + "_sel").onchange = async (e) => {
      const lang = e.target.value;
      if (saveForInstall) { try { await postJSON("api/setup/language", { language: lang }); } catch (err) { /* bara den här enheten */ } }
      I18N.set(lang);
    };
  });
}

// Värmepumpens mätvärden (frekvens, el, framledning/retur och COP). Visas bara de som pumpen faktiskt ger.
function pumpCardHtml(p) {
  if (!p) return "";
  const tiles = [];
  const tile = (label, value) => tiles.push(`<div><div class="note">${label}</div><div style="font-size:1.25rem;font-weight:700">${value}</div></div>`);
  const dutyName = { heat: "Värme", hot_water: "Varmvatten", other: "Övrigt" };
  if (p.compressor_running != null) tile("Kompressor", Number(p.compressor_running) ? "Går" : "Vilar");
  if (p.duty && dutyName[p.duty]) tile("Drift", dutyName[p.duty]);
  if (p.compressor_frequency_hz != null) tile("Frekvens", `${fmt(p.compressor_frequency_hz, 0, "")} Hz`);
  if (p.compressor_power_w != null) tile("El in", `${fmt(p.compressor_power_w, 0, "")} W`);
  if (p.forward_temp != null) tile("Framledning", fmt(p.forward_temp, 1, "°C"));
  if (p.return_temp != null) tile("Retur", fmt(p.return_temp, 1, "°C"));
  if (p.cop_1h != null) tile("COP, senaste timmen", fmt(p.cop_1h, 1, ""));
  else if (p.cop_est != null) tile("COP (skattad)", fmt(p.cop_est, 1, ""));
  if (!tiles.length && !p.today) return "";
  const hour = p.heat_produced_kwh_1h != null && p.electric_used_kwh_1h != null
    ? `<div class="note" style="margin-top:10px">Senaste timmen: ${fmt(p.heat_produced_kwh_1h, 2, "")} kWh värme för ${fmt(p.electric_used_kwh_1h, 2, "")} kWh el (pumpens egen energilogg).</div>` : "";
  const today = p.today;
  const todayLine = today
    ? `<div class="note" style="margin-top:10px">Idag: ${fmt(today.heat_kwh, 1, "")} kWh värme, ${fmt(today.hot_water_kwh, 1, "")} kWh varmvatten, ${fmt(today.other_kwh, 1, "")} kWh övrigt.</div>` : "";
  return `<div class="card" style="margin-bottom:16px"><h2>📈 Just nu</h2>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:14px;margin-top:8px">${tiles.join("")}</div>${hour}${todayLine}</div>`;
}

// Driftläge som färgremsa: en ruta per tio minuter. Tillsatsen (elpatron) är röd så att den syns direkt.
const PUMP_MODES = { aux2: ["Tillsats 2", "#b91c1c"], aux1: ["Tillsats 1", "#f97316"], hgw: ["HGW (hetgas)", "#0e7490"], hotwater: ["Varmvatten", "#2563eb"],
                     heat: ["Värme", "#16a34a"], other: ["Övrigt", "#64748b"], idle: ["Vilar", "#9ca3af"] };
async function loadPumpModes() {
  const el = document.getElementById("pumpmodes");
  if (!el) return;
  try {
    const d = await api("api/pump-modes?hours=24");
    if (!d.ok || !d.slots.length) { el.querySelector(".note").textContent = "Ingen data än."; return; }
    const step = d.step_s, t0 = d.slots[0].t, t1 = d.slots[d.slots.length - 1].t;
    const byT = {}; d.slots.forEach((s) => { byT[s.t] = s; });
    let cells = "";
    const secs = {};
    for (let t = t0; t <= t1; t += step) {
      const s = byT[t], m = s ? s.m : null, def = m ? PUMP_MODES[m] : null;
      if (m) secs[m] = (secs[m] || 0) + step;
      const hh = new Date(t * 1000).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
      cells += `<span title="${hh} ${def ? def[0] + (s.pct != null ? " " + Math.round(s.pct) + " %" : "") : "ingen data"}" style="flex:1 1 0;min-width:1px;background:${def ? def[1] : "transparent"}"></span>`;
    }
    const lab = (t) => new Date(t * 1000).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
    const dur = (s) => (s >= 3600 ? Math.floor(s / 3600) + " h " : "") + Math.round((s % 3600) / 60) + " min";
    const legend = Object.keys(PUMP_MODES).filter((k) => (k !== "aux2" || d.has_aux) && (k !== "hgw" || d.has_hgw) && (k !== "other" || secs[k])).map((k) =>
      `<span style="white-space:nowrap;margin-right:12px"><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${PUMP_MODES[k][1]};margin-right:4px"></span><span>${PUMP_MODES[k][0]}</span>${secs[k] ? " " + dur(secs[k]) : ""}</span>`).join("");
    const aw = d.aux_week, awh = aw ? (aw.minutes >= 60 ? Math.floor(aw.minutes / 60) + " h " : "") + (aw.minutes % 60) + " min" : "";
    const auxLine = aw ? `<div style="margin:6px 0 2px;padding:8px 10px;border-radius:10px;background:${aw.minutes ? "rgba(239,68,68,.12)" : "rgba(34,197,94,.12)"}">
      <b>Tillsats senaste 7 dagarna: ${aw.minutes ? awh : "ingen"}</b>${aw.minutes ? ` <span class="note">· ca ${aw.kwh.toLocaleString("sv-SE")} kWh · ca ${aw.cost.toLocaleString("sv-SE")} ${moneyUnit()} (uppskattat)</span>` : ""}
      <div class="note">Mätt sedan ${aw.since.slice(0, 10)}.</div></div>` : "";
    el.innerHTML = `<h2>🔥 Driftläge, senaste 24 timmarna</h2>${auxLine}
      <div style="display:flex;height:34px;border-radius:6px;overflow:hidden;background:var(--card-2,#eee);margin-top:8px">${cells}</div>
      <div style="display:flex;justify-content:space-between" class="note"><span>${lab(t0)}</span><span>${lab(t1)}</span></div>
      <div class="note" style="margin-top:6px">${legend}</div>
      ${d.has_aux ? "" : `<div class="note" style="margin-top:6px">Tillsats visas bara för pumpar som rapporterar den (Thermia Diplomat via Husdata). Historiken börjar när funktionen kom.</div>`}`;
  } catch (e) { el.querySelector(".note").textContent = "Kunde inte läsa driftläget."; }
}

async function renderVarmepump() {
  const main = document.getElementById("main");
  main.innerHTML = `<div class="placeholder">Laddar…</div>`;
  const d = await api("api/overview");
  if (!d.ok) { main.innerHTML = `<div class="placeholder">${d.error || "Kunde inte läsa data"}</div>`; return; }
  main.innerHTML = `
    <div class="card" style="margin-bottom:16px">
      <div style="font-size:1.1rem;font-weight:700">♨️ Värmepump</div>
      <div class="note" style="margin-top:4px">Ute ${fmt(d.outdoor_temp, 1, "°C")} · Inne ${fmt(d.indoor_temp, 1, "°C")} (mål ${fmt(d.indoor_target, 1, "°C")})</div>
    </div>
    ${pumpCardHtml(d.pump)}
    <div class="card" style="margin-bottom:16px" id="pumpmodes"><h2>🔥 Driftläge, senaste 24 timmarna</h2><div class="note">Laddar…</div></div>
    <div class="card" style="margin-bottom:16px">
      <h2>🔋 Varmvattenberedaren som värmebatteri</h2>
      <div class="note">${d.heat_battery ? `Laddas till ${d.heat_battery.ceiling.toFixed(0)}°C när elen är billig eller solen räcker - töms (kompressorn vilar) när elen är dyr.` : "Varmvattnets start- och stopptemperatur syns inte än, så laddnivån kan inte visas. Kontrollera att värmepumpens varmvattenentiteter är valda i installationen."}</div>
      <div style="margin-top:18px">${heatBatteryHtml(d.heat_battery, false)}</div>
    </div>
    <div class="grid" style="margin-bottom:16px">
      <div class="card">
        <h2>🌡️ Rumsvärme</h2>
        <div class="note" style="margin-bottom:8px">Auto = AI:n styr efter elpriset (normalläget). Tvinga PÅ/AV håller tills du väljer Auto igen.</div>
        <div class="seg" id="heatseg">${["auto", "on", "off"].map(m => `<button data-m="${m}" class="${d.heat_mode === m ? "on" : ""}">${{ auto: "Auto", on: "Tvinga PÅ", off: "Tvinga AV" }[m]}</button>`).join("")}</div>
        <h3 style="margin:14px 0 4px;font-size:15px">Hemma eller borta</h3>
        <div class="note" style="margin-bottom:8px">${d.away_why === "manual" ? "Pumpen står i manuellt driftläge. Frostskyddet skickas inte till pumpen förrän det är av." : d.away_why === "shadow" ? "Skuggläge är på. Läget sparas, men börvärdena skickas inte." : "Borta frostskyddar huset till 15 °C, stänger varmvatten och låter spabadet svalna. Hemma följer planen igen."}</div>
        <div class="seg" id="awayseg">${[["home", "Hemma"], ["away", "Borta"]].map(([m, l]) => `<button data-m="${m}" class="${(d.away ? "away" : "home") === m ? "on" : ""}">${l}</button>`).join("")}</div>
      </div>
      <div class="card">
        <h2>🚿 Varmvatten</h2>
        <div class="note" style="margin-bottom:8px">Samma princip som rumsvärmen, egen överstyrning.</div>
        <div class="seg" id="hotwaterseg">${["auto", "on", "off"].map(m => `<button data-m="${m}" class="${d.hotwater_mode === m ? "on" : ""}">${{ auto: "Auto", on: "Tvinga PÅ", off: "Tvinga AV" }[m]}</button>`).join("")}</div>
        <h3 style="margin:14px 0 4px;font-size:15px">ML-styrt varmvatten</h3>
        <div class="note">Startvärdet väljs efter era inlärda varmvattenvanor och elpriset: pumpen väntar på dyra timmar när ingen tappning väntas och fyller tanken på de billigaste timmarna före nästa troliga tappning. Skugga loggar bara vad som skulle ha gjorts.</div>
        <div class="seg" id="hwmlseg" style="margin-top:6px">${[["av", "Av"], ["skugga", "Skugga"], ["på", "På"]].map(([k, l]) => `<button data-hw="${k}">${l}</button>`).join("")}</div>
        <h3 style="margin:14px 0 4px;font-size:15px">Legionella</h3>
        <div class="note">Värmer varmvattnet till legionellatemperaturen om det har gått för länge sedan sist.</div>
        <div class="note">${legLast(d.legionella_last)}</div>
        <div class="numfield" style="margin-top:8px;display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px">
          <span style="white-space:nowrap"><span>Intervall</span> <input type="number" id="legdays" step="1" min="3" max="60" value="${esc(d.legionella_days ?? 14)}"> <span>dygn</span></span>
          <span style="white-space:nowrap"><span>Temperatur</span> <input type="number" id="legtemp" step="1" min="55" max="65" value="${esc(d.legionella_temp ?? 60)}"> °C</span>
          <button class="icobtn" id="legsave">Spara</button></div>
        <div class="note">Värmepumpens eget legionellaprogram, om den har ett, ställs på pumpen.</div>
      </div>
    </div>
    <div class="card">
      <h2>🎯 Måltemperatur (Auto-läget)</h2>
      <div class="note">Vid billig el / Auto: ${fmt(d.temp_cheap, 1, "°C")} · Vid dyr el: ${fmt(d.temp_expensive, 1, "°C")}</div>
      <div class="numfield" style="margin-top:10px">Billigt: <input type="number" id="tempcheap" step="0.5" min="16" max="26" value="${esc(d.temp_cheap != null ? d.temp_cheap : "")}"> °C
        Dyrt: <input type="number" id="tempexpensive" step="0.5" min="14" max="24" value="${esc(d.temp_expensive != null ? d.temp_expensive : "")}"> °C
        <button class="icobtn" id="savetempbtn">Spara</button></div>
      <div class="note" style="margin-top:12px">Följ rumsgivarna: när det är dyrt och huset har värme att ge av sänks börvärdet en grad under dyrt-temperaturen, och när det är billigt lagras värme med en grad över billigt-temperaturen tills huset är 0,5 °C under maxgränsen. Nära golvet höjs börvärdet alltid. Skugga loggar bara vad som skulle ha gjorts.</div>
      <div class="seg" id="hfseg" style="margin-top:6px">${[["av", "Av"], ["skugga", "Skugga"], ["på", "På"]].map(([k, l]) => `<button data-hf="${k}">${l}</button>`).join("")}</div>
      <div id="hfbox"></div>
      <div class="numfield" style="margin-top:8px">Börvärde lägst: <input type="number" id="hfmin" step="0.5" min="15" max="25" placeholder="${d.temp_expensive != null ? d.temp_expensive - 1 : 19}"> °C
        högst: <input type="number" id="hfmax" step="0.5" min="15" max="25" placeholder="${d.temp_cheap != null ? d.temp_cheap + 1 : 23}"> °C
        <button class="icobtn" id="hfsave">Spara</button></div>
      <div class="note">Tomt = standard (en grad under dyrt-temperaturen och en över billigt-temperaturen). Tillåtet 15–25 °C. Innetemperaturen hålls ändå mellan golvet och maxgränsen.</div>
      <div class="numfield" style="margin-top:8px">Ledtid: sänk <input type="number" id="hfleaddn" step="5" min="0" max="240" placeholder="0"> min före dyrt · höj
        <input type="number" id="hfleadup" step="5" min="0" max="240" placeholder="0"> min före billigt
        <button class="icobtn" id="hfleadsave">Spara</button></div>
      <div class="note">Värmepumpen styr på gradminuter och svarar först 30 minuter till flera timmar efter ett börvärdesbyte. Med ledtid byts börvärdet före prisskiftet. Tomt eller 0 = av. Golvvakten gäller som vanligt.</div>
    </div>`;
  document.querySelectorAll("#heatseg button").forEach(b => b.onclick = () => postAction("api/home-action/heat", { value: b.dataset.m }).then(renderVarmepump));
  document.querySelectorAll("#awayseg button").forEach(b => b.onclick = () => postAction("api/home-action/away", { value: b.dataset.m }).then(renderVarmepump));
  document.querySelectorAll("#hotwaterseg button").forEach(b => b.onclick = () => postAction("api/home-action/hotwater", { value: b.dataset.m }).then(renderVarmepump));
  api("api/hw-ml").then((r) => document.querySelectorAll("#hwmlseg button").forEach((b) => b.classList.toggle("on", b.dataset.hw === r.mode))).catch(() => {});
  document.querySelectorAll("#hwmlseg button").forEach((b) => b.onclick = async () => {
    try { await postJSON("api/hw-ml", { mode: b.dataset.hw }); document.querySelectorAll("#hwmlseg button").forEach((x) => x.classList.toggle("on", x === b)); toast("Sparat - gäller från nästa beslut (inom 15 min)"); }
    catch (e) { toast(e.message); } });
  document.getElementById("legsave").onclick = async () => {
    await postAction("api/settings-action", { key: "legionella_days", value: parseInt(document.getElementById("legdays").value, 10) });
    await postAction("api/settings-action", { key: "legionella_temp", value: parseFloat(document.getElementById("legtemp").value) });
    renderVarmepump();
  };
  api("api/heat-feedback").then((r) => { document.querySelectorAll("#hfseg button").forEach((b) => b.classList.toggle("on", b.dataset.hf === r.mode));
    if (r.min_sp != null) document.getElementById("hfmin").value = r.min_sp; if (r.max_sp != null) document.getElementById("hfmax").value = r.max_sp;
    if (r.lead_min != null) document.getElementById("hfleaddn").value = r.lead_min; if (r.lead_up_min != null) document.getElementById("hfleadup").value = r.lead_up_min; }).catch(() => {});
  mountHeatFeedbackBox(document.getElementById("hfbox"), true, renderVarmepump);
  loadPumpModes();
  document.getElementById("hfsave").onclick = async () => {
    try { await postJSON("api/heat-feedback", { min_sp: document.getElementById("hfmin").value, max_sp: document.getElementById("hfmax").value }); toast("Sparat - gäller från nästa beslut (inom 15 min)"); }
    catch (e) { toast(e.message); } };
  document.getElementById("hfleadsave").onclick = async () => {
    try { await postJSON("api/heat-feedback", { lead_min: document.getElementById("hfleaddn").value, lead_up_min: document.getElementById("hfleadup").value }); toast("Sparat - gäller från nästa beslut (inom 15 min)"); }
    catch (e) { toast(e.message); } };
  document.querySelectorAll("#hfseg button").forEach((b) => b.onclick = async () => {
    try { await postJSON("api/heat-feedback", { mode: b.dataset.hf }); document.querySelectorAll("#hfseg button").forEach((x) => x.classList.toggle("on", x === b)); toast("Sparat - gäller från nästa beslut (inom 15 min)"); }
    catch (e) { toast(e.message); } });
  document.getElementById("savetempbtn").onclick = async () => {
    await postAction("api/settings-action", { key: "temp_cheap", value: parseFloat(document.getElementById("tempcheap").value) });
    await postAction("api/settings-action", { key: "temp_expensive", value: parseFloat(document.getElementById("tempexpensive").value) });
    renderVarmepump();
  };
  mountTemperaturesOnPump();
}

// Nyheter, veckobrev och "Testa ditt system" (renderNyheter, newsCard, sysReadsHtml, systemTestCard) ligger i static/news_systest.js.

async function renderSystem() {
  const main = document.getElementById("main");
  main.innerHTML = `<div class="placeholder">Laddar…</div>`;
  try { await loadUpdates(false); }
  catch (e) {
    if (currentPage === "system" && main.isConnected) {
      main.innerHTML = `<div class="placeholder">${esc(e.message || "")}</div>`;
    }
  }
  // #774: planer, varmvatten och smarta kontakter är status, inte inställningar.
  if (currentPage !== "system") return;
  const root = document.getElementById("main");
  if (!root || document.getElementById("snapshotstatuscard")) return;
  root.insertAdjacentHTML("beforeend", houseStatusCardsHtml());
  mountHouseStatus();
}

// Installationer: siffrorna överst, sedan ett kort per användare (anonymt, ditt hus först), totalen hopfälld längst ner.
async function renderInstalls() {
  const main = document.getElementById("main");
  main.innerHTML = `<div class="placeholder">Laddar…</div>`;
  const d = await api("api/installs").catch(() => null);
  if (!d || !d.configured) { main.innerHTML = `<div class="placeholder">Inte tillgängligt.</div>`; return; }
  if (!d.ok) { main.innerHTML = installsCard(d); return; }
  const SIZE_PRE = { battery_: "batteri ", car_: "elbil ", fuse_: "huvudsäkring " };
  const prettyDrv = (drv) => {
    if (DRIVER_NAMES[drv]) return DRIVER_NAMES[drv];
    if (drv.startsWith("preset_")) return "förinställning " + drv.slice(7);
    if (drv.startsWith("ftw-")) return "FTW-drivrutin " + drv.slice(4);
    let m;
    if ((m = drv.match(/^ha_sensors_(\d+)$/))) return `${m[1]} givare i HA`;
    if (drv === "heatpump") return "värmepumpens givare";
    if (drv === "none") return "ingen";
    if (drv === "mixed") return "flera märken";
    if ((m = drv.match(/^(inne|ute)_(-?\d+)C$/))) return `${m[1]} ${m[2]} °C`;
    const pre = Object.keys(SIZE_PRE).find((p) => drv.startsWith(p));
    return pre ? SIZE_PRE[pre] + drv.slice(pre.length).replace(/(\d)(kWh|A)$/, "$1 $2") : drv;
  };
  const labelOf = (k) => { const [drv, brandModel] = k.split("@"); const dn = prettyDrv(drv);
    const brand = brandModel ? brandModel.replace("#", " ") : brandModel;
    return brand && brand.toLowerCase() !== dn.toLowerCase() ? `<b>${esc(brand)}</b> <span class="note">${esc(dn)}</span>` : `<b>${esc(dn)}</b>`; };
  const big = (n, t) => `<div><div style="font-size:2rem;font-weight:800">${n}</div><div class="note">${t}</div></div>`;
  const summary = `<div class="card" style="margin-bottom:16px"><div style="font-size:1.1rem;font-weight:700">👥 Installationer</div>
    <div style="display:flex;gap:28px;flex-wrap:wrap;margin-top:10px">${big(d.active, `aktiva (hörda senaste ${d.active_days} dygnen)`)}${big(d.total_known, "totalt sedan start")}${big(d.new_last_7d, "nya senaste veckan")}</div>
    <div class="note" style="margin-top:10px">Ett kort per användare, anonymt numrerade i den ordning de kom. Bara drivrutin och märke, aldrig vem eller var.${d.ping_only ? ` ${d.ping_only} kör en äldre version som bara skickar version (anonymt) – de visar sin utrustning när de uppdaterat till 1.2.45, där telemetrin är obligatorisk.` : ""}</div></div>`;
  const houses = [...(d.houses || [])].sort((x, y) => (y.mine ? 1 : 0) - (x.mine ? 1 : 0));
  const cardHtml = (h) => {
    const n = Object.values(h.devices).reduce((a, l) => a + l.length, 0);
    const rows = INSTALL_CATS.map(([cat, ico, name]) => {
      const list = h.devices[cat] || [];
      if (!list.length && ["meter", "price", "country", "size", "indoor", "temp", "mode"].includes(cat)) return "";   // äldre versioner skickar inte dessa
      const counts = {}; list.forEach((x) => counts[x] = (counts[x] || 0) + 1);
      const val = list.length ? Object.entries(counts).map(([k, c]) => labelOf(k) + (c > 1 ? ` × ${c}` : "")).join(", ") : `<span class="note">–</span>`;
      return `<div style="display:flex;gap:10px;padding:6px 0;border-top:1px solid var(--line)"><span style="flex:0 0 26px">${ico}</span>
        <span class="note" style="flex:0 0 clamp(84px,30%,120px)">${name}</span><span style="flex:1 1 0;min-width:0;overflow-wrap:anywhere">${val}</span></div>`;
    }).join("");
    // Tillfälliga nätverksfel (Home Assistant eller ett moln svarade inte en stund) visas grått - bara riktiga fel rött
    const TRANSIENT = /(ReadTimeout|ConnectTimeout|Timeout|ConnectionError|HTTPError|RemoteDisconnected|ChunkedEncodingError|SSLError|TimeoutError|OSError)$/;
    const allErrs = (h.errors || []), errs = allErrs.filter((e) => !TRANSIENT.test(e)), tmp = allErrs.filter((e) => TRANSIENT.test(e));
    const tmpRow = tmp.length ? `<div style="display:flex;gap:10px;padding:6px 0;border-top:1px solid var(--line)"><span style="flex:0 0 26px">🌐</span>
        <span class="note" style="flex:0 0 clamp(84px,30%,120px)">Tillfälligt (nätet)</span><span class="note" style="flex:1 1 auto;min-width:0;overflow-wrap:anywhere">${tmp.map(esc).join("<br>")}</span></div>` : "";
    const errRow = tmpRow + `<div style="display:flex;gap:10px;padding:6px 0;border-top:1px solid var(--line)"><span style="flex:0 0 26px">${errs.length ? "⚠️" : "✅"}</span>
        <span class="note" style="flex:0 0 clamp(84px,30%,120px)">Fel senaste dygnet</span><span style="flex:1 1 auto;min-width:0;overflow-wrap:anywhere${errs.length ? ";color:#c0392b" : ""}">${errs.length ? errs.map(esc).join("<br>") : `<span class="note">inga</span>`}</span></div>`;
    const sv = h.savings;
    const savedRow = `<div style="display:flex;gap:10px;padding:6px 0;border-top:1px solid var(--line)"><span style="flex:0 0 26px">${h.savings_suspect ? "⚠️" : h.shadow ? "🕶️" : "💰"}</span>
        <span class="note" style="flex:0 0 clamp(84px,30%,120px)">Sparat (snitt/mån)</span><span style="flex:1 1 0;min-width:0;overflow-wrap:anywhere">${h.savings_suspect
          ? `<span style="color:var(--warn)">Orimligt värde (troligt sensorfel)</span>`
          : sv
            ? `${sv.total_monthly != null ? `Total <b>${esc(money(sv.total_monthly, sv.currency))}/mån</b> · ` : ""}${sv.steering_monthly != null ? `${h.shadow ? "Befintlig styrning" : "Smartstyrning"} <b>${esc(money(sv.steering_monthly, sv.currency))}/mån</b> · ` : ""}${sv.total_monthly == null && sv.month != null ? `<b>${esc(money(sv.month, sv.currency))}</b> denna månad${sv.month_days ? ` <span class="note">(${sv.month_days} dygn)</span>` : ""} · ` : ""}<b>${esc(money(sv.total_benefit != null ? sv.total_benefit : (sv.total || 0), sv.currency))}</b> totalt sedan ${esc(sv.since || "start")}`
            : `<span class="note">skickas från nästa version</span>`}</span></div>`;
    const verRow = h.version ? `<div class="note" style="padding-top:6px">Version ${esc(h.version)}</div>` : "";
    return `<div class="card" style="padding:14px${h.mine ? ";border-color:var(--acc)" : ""}${errs.length ? ";box-shadow:0 0 0 2px #e74c3c55" : ""}">
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:baseline;margin-bottom:6px">
        <div style="font-size:1.05rem;font-weight:800">🏠 <span data-noi18n>${esc(h.label)}</span>${(h.devices.country || [])[0] ? ` <span class="note" style="font-weight:600">· ${FLAG[(h.devices.country || [])[0].split("@")[0].replace("country:", "")] || ""} ${labelOf((h.devices.country || [])[0])}</span>` : ""}${h.mine ? ` <span class="badge on">ditt hus</span>` : ""}</div>
        <div class="note">sedan ${esc(h.since)}</div></div>
      ${n ? rows : h.ping_only ? `<div class="note" style="padding:8px 0">Äldre version utan telemetri – utrustningen syns när installationen uppdaterat till 1.2.45.</div>` : `<div class="note" style="padding:8px 0">Har installerat men inte valt några enheter än.</div>`}${savedRow}${errRow}${verRow}</div>`;
  };
  // ---- Översikt (2026-11-08, Emil: svårt att få överblick med ett stort kort per hus) ----
  const TRANS = /(ReadTimeout|ConnectTimeout|Timeout|ConnectionError|HTTPError|RemoteDisconnected|ChunkedEncodingError|SSLError|TimeoutError|OSError)$/;
  const realErr = (h) => (h.errors || []).filter((e) => !TRANS.test(e));
  const isNew = (h) => h.since && (Date.now() - Date.parse(h.since)) < 2 * 864e5;   // "ny" = senaste två dygnen
  const ago = (t) => { if (!t) return "–"; const m = Math.round((Date.now() - Date.parse(t)) / 6e4); return m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`; };
  const short = (h) => {
    const dv = h.devices || {}, txt = (k) => labelOf(k).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const parts = [];
    if ((dv.heatpump || [])[0]) parts.push("🌡️ " + txt(dv.heatpump[0]));
    if ((dv.solar || [])[0]) parts.push("☀️");
    if ((dv.battery || [])[0]) parts.push("🔋");
    if ((dv.car || []).length) parts.push("🚗" + ((dv.car || []).length > 1 ? "×" + dv.car.length : ""));
    if ((dv.charger || [])[0]) parts.push("🔌 " + txt(dv.charger[0]).split(" ")[0]);
    if ((dv.spa || [])[0]) parts.push("🛁");
    return parts.join("  ") || (h.ping_only ? "anonym (äldre version)" : "inga enheter valda");
  };
  // Besparing per hus (total nytta + smartstyrning i snitt/mån), avrundad till tiotal i husets valuta
  const CUR = { SEK: "kr", NOK: "NOK", DKK: "DKK", EUR: "€" };
  const money = (v, cur) => `${Math.round(v).toLocaleString("sv-SE")} ${CUR[cur] || cur || "kr"}`;
  const savedShort = (h) => { const s = h.savings; if (!s) return "";
    if (h.savings_suspect) return `⚠️ sensorfel?`;
    if (s.total_monthly != null || s.steering_monthly != null) {
      const p = [];
      if (s.total_monthly != null) p.push(`Total ${money(s.total_monthly, s.currency)}/mån`);
      if (s.steering_monthly != null) p.push(`${h.shadow ? "Befintlig styrning" : "Styrning"} ${money(s.steering_monthly, s.currency)}/mån`);
      return `${h.shadow ? "🕶️" : "💰"} ${p.join(" · ")}`;
    }
    return s.month != null ? `💰 ${money(s.month, s.currency)}/mån` : s.total != null ? `💰 ${money(s.total, s.currency)} totalt` : ""; };
  const withErr = houses.filter((h) => realErr(h).length);
  const tile = (n, t, col) => `<div style="flex:1 1 145px;min-width:0;overflow:hidden"><div style="font-size:clamp(1.05rem,4.2vw,1.65rem);font-weight:800;line-height:1.15;white-space:nowrap;font-variant-numeric:tabular-nums${col ? ";color:" + col : ""}">${n}</div><div class="note">${t}</div></div>`;
  const savTiles = Object.entries(d.savings || {}).map(([cur, t]) => {
    const out = [];
    const sh = (n) => n === 1 ? "1 skarpt hus" : `${n} skarpa hus`;
    if (t.total_monthly_avg != null) out.push(tile(`${money(t.total_monthly_avg, cur)}/mån`, `total nytta i snitt (${sh(t.total_monthly_houses)})`, "var(--acc)"));
    if (t.steering_monthly_avg != null) out.push(tile(`${money(t.steering_monthly_avg, cur)}/mån`, `endast smartstyrning i snitt (${sh(t.steering_monthly_houses)})`, "var(--acc2)"));
    if (!out.length) out.push(tile(money(t.month, cur), `sparat denna månad (${t.houses} hus, ${money(t.total, cur)} sedan start)`, "var(--acc)"));
    return out.join("");
  }).join("");
  const liveCnt = houses.filter((h) => !h.ping_only && !h.shadow).length;
  const shadowCnt = houses.filter((h) => !h.ping_only && h.shadow).length;
  const modeTiles = `${tile(d.live_houses != null ? d.live_houses : liveCnt, "⚡ skarp styrning", "var(--acc)")}${tile(d.shadow_houses != null ? d.shadow_houses : shadowCnt, "🕶️ i skuggläge", "var(--warn)")}`;
  const head = `<div class="card" style="margin-bottom:16px"><div style="font-size:1.1rem;font-weight:700">👥 Installationer</div>
    <div style="display:flex;gap:18px;flex-wrap:wrap;margin-top:10px">${tile(d.active, `aktiva (${d.active_days} dygn)`)}${modeTiles}${tile(d.new_last_7d, "nya senaste veckan")}
    ${tile(withErr.length, "med fel just nu", withErr.length ? "#e74c3c" : "var(--acc)")}${tile(`${d.current_versions != null ? d.current_versions : "–"}/${d.active}`, "kör en aktuell version")}
    ${savTiles}</div>
    <div class="note" style="margin-top:8px">Anonymt numrerade i den ordning de kom. Bara drivrutin och märke, aldrig vem eller var. Tillfälliga nätverksfel (Home Assistant eller ett moln svarade inte en stund) räknas inte som fel.</div></div>`;
  const groups = (d.error_groups || []);
  const gRow = (g) => { const t = TRANS.test(g.key); return `<div style="display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline;padding:7px 0;border-top:1px solid var(--line)">
      <span style="flex:0 0 22px">${t ? "🌐" : "⚠️"}</span><span style="flex:1 1 180px;min-width:0;overflow-wrap:anywhere"><span style="${t ? "color:var(--mut)" : "color:#e74c3c;font-weight:600"}">${esc(g.key)}</span>${(g.versions || []).length ? `<span class="note" style="display:block">Version: ${g.versions.map(esc).join(", ")}</span>` : ""}</span>
      <span class="note" style="flex:0 1 auto;margin-left:32px">${g.houses} hus · ${g.reports} ggr · ${ago(g.last)} sedan</span>
      <button class="icobtn" data-logkey="${esc(g.key)}" style="flex:0 0 auto">Logg</button></div><div class="loghere" data-for="${esc(g.key)}"></div>`; };
  const errCard = groups.length ? `<div class="card" style="margin-bottom:16px"><h2 style="margin:0 0 4px">Fel senaste 48 h</h2>
    <div class="note">Grupperade över alla hus. Rött = fel att undersöka, grått = tillfälliga nätverksfel.</div>
    ${groups.filter((g) => !TRANS.test(g.key)).map(gRow).join("")}
    ${groups.some((g) => TRANS.test(g.key)) ? `<details style="margin-top:6px"><summary class="note" style="cursor:pointer">${groups.filter((g) => TRANS.test(g.key)).length} tillfälliga nätverksfel</summary>${groups.filter((g) => TRANS.test(g.key)).map(gRow).join("")}</details>` : ""}</div>` : "";
  let flt = "alla";
  const draw = () => {
    const list = houses.filter((h) => flt === "alla" || (flt === "skarp" && !h.ping_only && !h.shadow) || (flt === "skugga" && !h.ping_only && h.shadow) || (flt === "fel" && realErr(h).length) || (flt === "gamla" && h.current === false) || (flt === "nya" && isNew(h)));
    const rows = list.map((h) => { const e = realErr(h); const mBadge = h.ping_only ? "" : (h.shadow ? ' <span class="badge">🕶️ skuggläge</span>' : ' <span class="badge on">⚡ skarp</span>'); return `<details class="card" style="padding:0;margin-bottom:8px${e.length ? ";box-shadow:0 0 0 2px #e74c3c55" : h.mine ? ";border-color:var(--acc)" : ""}">
      <summary style="cursor:pointer;list-style:none;display:flex;gap:8px 12px;align-items:center;flex-wrap:wrap;padding:12px 14px">
        <b style="flex:0 0 auto">${e.length ? "⚠️" : "✅"} <span data-noi18n>${esc(h.label)}</span>${mBadge}${h.mine ? ' <span class="note">(ditt)</span>' : ""}</b>
        <span style="flex:1 1 200px;min-width:0">${esc(short(h))}</span>
        ${savedShort(h) ? `<span style="flex:1 1 auto;min-width:0;overflow-wrap:anywhere;font-weight:600;color:var(--acc)">${esc(savedShort(h))}</span>` : ""}
        <span class="note" style="flex:0 0 auto;white-space:nowrap">${h.current === false ? '<span style="color:var(--warn)">äldre version</span>' : "aktuell"} · hörd ${ago(h.last_seen)} sedan${isNew(h) ? ' · <b style="color:var(--acc)">ny</b>' : ""}</span>
        ${e.length ? `<span style="flex:1 1 100%;color:#e74c3c;font-size:.9rem;overflow-wrap:anywhere">${e.map(esc).join(" · ")}</span>` : ""}
      </summary><div style="padding:0 14px 12px">${cardHtml(h)}</div></details>`; }).join("") || `<div class="note">Inga hus i det här urvalet.</div>`;
    main.innerHTML = head + errCard + `<div class="seg" id="instflt" style="margin-bottom:10px;flex-wrap:wrap">${[["alla", `Alla (${houses.length})`], ["skarp", `⚡ Skarp styrning (${liveCnt})`], ["skugga", `🕶️ Skuggläge (${shadowCnt})`], ["fel", `Med fel (${withErr.length})`], ["gamla", `Äldre version (${houses.filter((h) => h.current === false).length})`], ["nya", `Nya 2 dygn (${houses.filter(isNew).length})`]]
      .map(([k, l]) => `<button data-v="${k}" class="${k === flt ? "on" : ""}">${l}</button>`).join("")}</div>` + rows
      + `<details class="card" style="margin-top:12px"><summary style="cursor:pointer;font-weight:700">Totalt per märke</summary><div style="margin-top:10px">${installsCard(d)}</div></details>`;
    main.querySelectorAll("#instflt button").forEach((b) => b.onclick = () => { flt = b.dataset.v; draw(); });
    main.querySelectorAll("button[data-logkey]").forEach((b) => b.onclick = async () => {
      const box = [...main.querySelectorAll(".loghere")].find((x) => x.dataset.for === b.dataset.logkey);
      if (!box) return;
      if (box.innerHTML) { box.innerHTML = ""; return; }                      // andra klicket stänger
      box.innerHTML = '<div class="note">Hämtar loggen…</div>';
      const r = await api(`api/installs/support?key=${encodeURIComponent(b.dataset.logkey)}`).catch(() => null);
      if (!r || !r.ok) { box.innerHTML = `<div class="note">${esc((r && r.error) || "Kunde inte hämta loggen")}</div>`; return; }
      box.innerHTML = r.items.length ? r.items.map((i, n) => `<details${n === 0 ? " open" : ""} style="margin:6px 0"><summary class="note" style="cursor:pointer">${esc(String(i.received_at).slice(0, 16).replace("T", " "))} UTC · hus ${esc(i.house)} · ${esc(i.version)}</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere;font-size:.8rem;margin:4px 0">${esc(i.support)}</pre></details>`).join("")
        : '<div class="note">Inga loggutdrag för det här felet (användaren har stängt av felsökningsutdrag, eller äldre klient).</div>';
    });
  };
  draw();
}

// Utvecklarens egen räknare: aktiva installationer och deras utrustning (telemetrin, bara märken och drivrutiner).
const FLAG = { SE: "🇸🇪", NO: "🇳🇴", DK: "🇩🇰", FI: "🇫🇮", DE: "🇩🇪", GB: "🇬🇧", NL: "🇳🇱" };   // landet syns i husets rubrik
const INSTALL_CATS = [["heatpump", "🌡️", "Värmepump"], ["spa", "🛁", "Spabad"], ["solar", "☀️", "Solceller / växelriktare"],
  ["battery", "🔋", "Husbatteri"], ["charger", "🔌", "Laddbox"], ["car", "🚗", "Elbil"], ["meter", "📟", "Elmätare"],
  ["price", "💶", "Priskälla"], ["country", "🌍", "Land"], ["size", "📏", "Storlek"], ["indoor", "🏠", "Innegivare"], ["temp", "🌡️", "Temperatur"], ["mode", "⚙️", "Körs som"]];
const DRIVER_NAMES = { thermia_husdata: "Thermia (Husdata)", generic_climate: "climate i HA", nibe_local: "NIBE S (lokalt)",
  myuplink: "myUplink", heishamon: "Panasonic (HeishaMon)", solaredge: "SolarEdge", generic_number: "exportgräns i HA",
  huawei_solar: "Huawei", modbus_register: "Modbus-register", gecko: "Gecko", balboa: "Balboa", switch: "relä/brytare",
  shelly: "Shelly", generic: "generisk", easee: "Easee", tesla: "Tesla", nissan: "Nissan", generic_ev: "generisk elbil",
  ha: "via HA", elprisetjustnu: "elprisetjustnu.se", ha_nordpool: "prissensor i HA", nordpool_api: "Nord Pool", shadow: "skuggläge",
  tou_tariff: "tidstariff", battery_styr: "styr batteriet", battery_samarbete: "läser batteriet", battery_av: "batteri av",
  SE: "Sverige", NO: "Norge", DK: "Danmark", FI: "Finland", DE: "Tyskland", GB: "Storbritannien", NL: "Nederländerna" };
// Samma märke ska bli EN rad (NIBE, Nibe Energy Systems, F750, S1256 ... är alla NIBE) med modellerna bakom en klickbar rad.
const MAKER_ALIASES = [[/^nibe/, "NIBE"], [/^(å|š)koda/, "Škoda"], [/^kia/, "Kia"], [/^volvo/, "Volvo"], [/^(volkswagen|vw\b)/, "Volkswagen"], [/^mercedes/, "Mercedes-Benz"], [/^huawei/, "Huawei"], [/^(f|s|vvm|smo)\s?\d/, "NIBE"], [/^gecko/, "Gecko"], [/^ftw-(.+)$/, null]];
const MAKER_SUFFIX = /\s+(energy systems|energy|technologies|technology|power|alliance|ab|gmbh|inc|ltd|co)\b.*$/;
function makerFamily(maker) {
  let m = String(maker || "").trim().toLowerCase();
  for (const [re, name] of MAKER_ALIASES) { const x = re.exec(m); if (x) { if (name) return [name.toLowerCase(), name]; m = x[1]; break; } }
  m = m.replace(MAKER_SUFFIX, "").trim();
  return [m, null];
}
function groupEquipment(items) {   // [[nyckel, antal]] -> [{name, total, subs:[{model, drv, n}]}]
  const fam = new Map();
  for (let [k, n] of items) {
    k = k.replace(/Åkoda/g, "Škoda");   // äldre telemetri: Š blev Å (UTF-8 lästes som latin-1)
    const [drv, rest] = k.split("@");
    const maker = rest !== undefined ? rest.split("#")[0] : (DRIVER_NAMES[drv] || drv);
    let model = rest !== undefined && rest.includes("#") ? rest.slice(rest.indexOf("#") + 1) : "";
    const [id, fixed] = makerFamily(maker);
    if (fixed === "NIBE" && rest !== undefined && !/^nibe/i.test(maker)) model = `${maker} ${model}`.trim();   // "F750#Cu" -> modell "F750 Cu"
    let g = fam.get(id);
    if (!g) { g = { name: fixed || maker.replace(/^ftw-/i, "").replace(/^./, (c) => c.toUpperCase()), total: 0, top: 0, subs: [] }; fam.set(id, g); }
    g.total += n;
    const same = g.subs.find((x) => x.model === model && x.drv === drv);   // samma modell från flera märkesstavningar: en rad
    if (same) same.n += n; else g.subs.push({ model, drv, n, hasBrand: rest !== undefined });
    if (!fixed && n > g.top) { g.top = n; g.name = maker.replace(/^ftw-/i, "").replace(/^./, (c) => c.toUpperCase()); }
  }
  return [...fam.values()].sort((a, b) => b.total - a.total);
}
// Poster som inte är utrustning av den kategorin (fel entitet vald i startguiden, testposter, HA-beskrivningstexter).
const INSTALL_HIDE = {
  car: /@(Aqara|Mammotion|Teclast|Tractive|HMD Global|AWOW|Victron)\b/i,
  battery: /#äää$/i, solar: /#äää$/i,
  meter: /@providing curated/i,
};
function installsCard(d) {
  if (!d.ok) return `<div class="card" style="margin-bottom:16px">👥 ${esc(d.error || "")}</div>`;
  const row = (l, n) => `<div style="display:flex;justify-content:space-between;gap:10px;padding:3px 0"><span>${l}</span><b>${n}</b></div>`;
  const cats = INSTALL_CATS.map(([key, ico, name]) => {
    const all = Object.entries((d.equipment || {})[key] || {});
    const hide = INSTALL_HIDE[key];
    const shown = hide ? all.filter(([k]) => !hide.test(k)) : all;
    const hidden = all.length - shown.length;
    const groups = groupEquipment(shown);
    const body = groups.length ? groups.map((g) => {
      if (g.subs.length === 1 && !g.subs[0].model) return row(esc(g.name) + (g.subs[0].hasBrand ? ` <span class="note">(${esc(DRIVER_NAMES[g.subs[0].drv] || g.subs[0].drv)})</span>` : ""), g.total);
      const subs = g.subs.sort((a, b) => b.n - a.n).map((x) => row(`${esc(x.model || "–")} <span class="note">(${esc(DRIVER_NAMES[x.drv] || x.drv)})</span>`, x.n)).join("");
      return `<details style="padding:3px 0"><summary style="cursor:pointer;display:flex;justify-content:space-between;gap:10px;list-style:none"><span>▸ ${esc(g.name)} <span class="note">(${g.subs.length})</span></span><b>${g.total}</b></summary><div style="padding:2px 0 4px 14px">${subs}</div></details>`;
    }).join("")
      : `<div class="note">–</div>`;
    const hiddenNote = hidden ? `<div class="note" style="margin-top:6px">${hidden} post${hidden > 1 ? "er" : ""} dold${hidden > 1 ? "a" : ""} (inte ${name.toLowerCase()})</div>` : "";
    return `<div class="card" style="padding:12px"><div style="font-weight:700;margin-bottom:6px">${ico} ${name}</div>${body}${hiddenNote}</div>`;
  }).join("");
  return `<div class="card" style="margin-bottom:16px">
      <div style="font-size:1.1rem;font-weight:700">👥 Installationer</div>
      <div style="display:flex;gap:28px;flex-wrap:wrap;margin-top:10px">
        <div><div style="font-size:2rem;font-weight:800">${d.active}</div><div class="note">aktiva (hörda senaste ${d.active_days} dygnen)</div></div>
        <div><div style="font-size:2rem;font-weight:800">${d.total_known}</div><div class="note">totalt sedan start</div></div>
        <div><div style="font-size:2rem;font-weight:800">${d.new_last_7d}</div><div class="note">nya senaste veckan</div></div>
      </div>
      ${d.without_devices ? `<div class="note" style="margin-top:8px">${d.without_devices} har inte valt några enheter än.</div>` : ""}
      ${d.ping_only ? `<div class="note" style="margin-top:4px">${d.ping_only} kör en äldre version utan telemetri och syns med utrustning efter uppdateringen.</div>` : ""}
      ${d.trial_runs ? `<div class="note" style="margin-top:4px">${d.trial_runs} korta testkörningar (under 30 minuter) räknas inte som hus.</div>` : ""}
      ${(d.suspected_duplicates || []).length ? `<div class="note" style="margin-top:8px;padding:8px 10px;border-radius:10px;background:rgba(239,68,68,.14)"><b>Misstänkt dubblett:</b> ${d.suspected_duplicates.map((x) => `${esc(x.a)} och ${esc(x.b)} (${x.parts} delar)`).join(", ")} har exakt samma utrustning. Rätta orsaken i insamlaren.</div>` : ""}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:10px;margin-top:14px">${cats}</div>
      <div class="note" style="margin-top:10px">Antal enheter, från telemetrin: bara drivrutin och märke, aldrig vem eller var. En installation syns med sina enheter när den valt dem i startguiden.</div>
    </div>`;
}

async function loadUpdates(force) {
  const main = document.getElementById("main");
  main.innerHTML = '<div id="newscard"></div><div id="systest"></div><div id="imageupdates"></div><div id="watchtowerupdates"></div>';
  await Promise.all([newsCard(document.getElementById("newscard")), systemTestCard(document.getElementById("systest")), loadImageUpdates(false), loadWatchtowerUpdates(force)]);
}

async function loadImageUpdates(force) {
  const panel = document.getElementById("imageupdates");
  panel.innerHTML = '<div class="card">Kontrollerar uppdateringar…</div>';
  try {
    const d = await api(`api/image-updates${force ? "?force=1" : ""}`);
    const us = await api("api/update-status").catch(() => null);          // vilken version som körs (tillägget eller Docker)
    const ver = us && ((us.status && us.status.running) || us.version);
    const labels = {checking: "Kontrollerar uppdateringar…", up_to_date: "Du kör senaste versionen", update_available: "Ny version tillgänglig",
      error: "Kunde inte kontrollera uppdateringar", not_configured: "Versionskontroll är inte konfigurerad"};
    const when = d.last_success_at ? new Date(d.last_success_at * 1000).toLocaleString("sv-SE") : "–";
    panel.innerHTML = `<div class="card" style="margin-bottom:16px">
      <h2>EnergyWizard – uppdateringar</h2>${ver && ver !== "dev" && ver !== "local" ? `<div style="font-size:1.4rem;font-weight:800;margin:6px 0"><span>Version</span> ${esc(ver)}</div>` : ""}<b>${esc(labels[d.status] || labels.error)}</b>
      <div class="note"><span>Senast kontrollerad utan fel</span>: ${esc(when)}</div>
      ${d.image ? `<div class="note">${esc(d.image)}</div>` : ""}
      ${d.status === "not_configured" ? '<div class="note">Installationen behöver ange image och körande digest. Se guiden för versionskontroll.</div>' : ""}
      ${d.error ? `<div class="note">${esc(d.error)}</div>` : ""}
      ${d.interval_seconds ? `<div class="note">Automatisk kontroll var ${d.interval_seconds / 3600} timme. Manuella kontroller har 30 sekunders väntetid.</div>` : ""}
      <button class="icobtn" id="imagechecknow" style="margin-top:10px" ${d.status === "not_configured" ? "disabled" : ""}>Sök efter uppdateringar</button>
    </div>`;
    const checkBtn = panel.querySelector("#imagechecknow");          // sidan kan ha bytts medan svaret hämtades: då finns ingen knapp att koppla
    if (checkBtn) checkBtn.onclick = () => loadImageUpdates(true);
    if (d.status === "checking") setTimeout(() => {
      if (document.getElementById("imageupdates") === panel) loadImageUpdates(false);
    }, 1000);
  } catch (_) {
    panel.innerHTML = '<div class="card">Kunde inte kontrollera uppdateringar. <button class="icobtn" id="imageretry">Försök igen</button></div>';
    const retryBtn = panel.querySelector("#imageretry");
    if (retryBtn) retryBtn.onclick = () => loadImageUpdates(true);
  }
}

async function loadWatchtowerUpdates(force) {
  const main = document.getElementById("watchtowerupdates");
  if (!main) return;
  const d = await api(`api/updates${force ? "?force=1" : ""}`);
  if (!d.ok) { main.innerHTML = `<div class="placeholder">${d.error}</div>`; return; }
  if (d.configured === false) {
    main.innerHTML = `<div class="card">${d.addon
      ? "EnergyWizard uppdateras som tillägg i Home Assistant: Inställningar → Tillägg → EnergyWizard → Uppdatera."
      : "EnergyWizard uppdateras genom att hämta de nya bilderna (docker compose pull && docker compose up -d), eller automatiskt med Watchtower."}</div>`;
    return;
  }
  const when = d.checked_at ? new Date(d.checked_at * 1000).toLocaleString("sv-SE") : "–";
  const rows = d.pending.length
    ? d.pending.map(n => `<div class="card" style="margin-bottom:8px">🆕 <b>${n}</b> <span class="note">har en nyare version - Watchtower uppdaterar den vid nästa schemalagda körning</span></div>`).join("")
    : `<div class="card">✅ Allt uppdaterat - inga nya versioner hittade bland ${d.total} containrar.</div>`;
  main.innerHTML = `
    <div class="card" style="margin-bottom:16px">
      <div style="font-size:1.1rem;font-weight:700">🛠️ Systemuppdateringar</div>
      <div class="note" style="margin-top:4px">Watchtower håller koll på alla ${d.total} containrar på servern och uppdaterar dem automatiskt. Senast kollad: ${when}.</div>
      <button class="icobtn" id="checknowbtn" style="margin-top:10px">Kolla nu</button>
    </div>
    ${rows}`;
  const nowBtn = main && main.querySelector("#checknowbtn");        // main kan ha lämnat sidan medan svaret hämtades
  if (nowBtn) nowBtn.onclick = () => loadWatchtowerUpdates(true);
}

let _discovered = null;

function carSocChoices(c) {
  const list = Array.isArray(c.soc_candidates) ? c.soc_candidates : (Array.isArray(c.soc_options) ? c.soc_options : []);
  if (list.length) return list;
  const current = c.soc_entity || c.soc;
  return current ? [{ entity: current, name: current }] : [];
}
function carSocSelect(c, i, cls) {
  const options = carSocChoices(c);
  if (!options.length) return "";
  const selected = c.soc_entity || c.soc || options[0].entity;
  const opts = options.map((o) => {
    const state = o.state != null && o.state !== "" ? ` · ${o.state} %` : "";
    const label = o.name && o.name !== o.entity ? `${o.name}${state} · ${o.entity}` : `${o.entity}${state}`;
    return `<option value="${esc(o.entity)}"${o.entity === selected ? " selected" : ""}>${esc(label)}</option>`;
  }).join("");
  return `<label style="display:block;margin-top:6px"><span>Laddnivå</span>
    <select class="${cls}" data-i="${i}">${opts}</select></label>`;
}
function say(text) { return window.I18N ? I18N.tr(text) : text; }

async function mountConfiguredCars() {
  const panel = document.getElementById("configuredCars");
  if (!panel) return;
  try {
    const [{ cars }, st] = await Promise.all([
      api("api/house-config/cars?choices=1", { cache: "no-store" }),
      api("api/house-config-status").catch(() => ({ writable: false })),
    ]);
    panel.innerHTML = cars.length ? cars.map((car, i) => {
      const options = Array.isArray(car.soc_options) ? car.soc_options : [];
      const picker = st && st.writable && options.length > 1
        ? `${carSocSelect(car, i, "cfg-car-soc")}
           <div class="note">Välj bilens laddnivå, inte 12 V-batteriet.</div>
           <button type="button" class="icobtn cfg-car-soc-save" data-i="${i}" style="margin-top:8px">Spara laddnivå</button>
           <div class="note cfg-car-soc-msg" data-i="${i}"></div>`
        : `<div><span>Laddnivå</span> <code data-noi18n>${esc(car.soc ?? "–")}</code></div>`;
      return `<div class="note" style="margin-top:8px;overflow-wrap:anywhere">
        <b data-noi18n>${esc(car.id ?? "–")}</b> · <span data-noi18n>${esc(car.driver ?? "–")}</span> · <span data-noi18n>${esc(car.battery_kwh == null ? "–" : car.battery_kwh + " kWh")}</span><br>
        ${picker}
        <span>Kabel</span> <code data-noi18n>${esc(car.plugged_in ?? "–")}</code> · <span>Klimat</span> <code data-noi18n>${esc(car.climate ?? "–")}</code>
      </div>`;
    }).join("") : '<div class="note">Inga bilar är konfigurerade.</div>';
    panel.querySelectorAll(".cfg-car-soc-save").forEach((btn) => {
      btn.onclick = async () => {
        const car = cars[btn.dataset.i];
        const sel = panel.querySelector(`.cfg-car-soc[data-i="${btn.dataset.i}"]`);
        const msg = panel.querySelector(`.cfg-car-soc-msg[data-i="${btn.dataset.i}"]`);
        if (!car || !sel) return;
        if (msg) msg.textContent = say("Sparar…");
        try {
          const saved = await postJSON("api/house-config/car-soc", { id: car.id, soc: sel.value });
          if (msg) msg.textContent = say(saved.message || "");
        } catch (e) {
          if (msg) msg.textContent = say(e.message || "");
        }
      };
    });
  } catch (_) {
    panel.textContent = "Kunde inte läsa bilar från house_config.yaml.";
  }
}

// Para Android-app (#785): QR-koden genereras lokalt på servern (smartbox/qr_svg.py),
// råtoken visas en gång och sparas aldrig i webbläsaren. Bara ägaren kan skapa
// och återkalla tokens (403 för familj/gäst/flottkonto).
const ANDROID_APK_URL = "https://murre87.github.io/energywizard/downloads/energywizard-android.apk";
const ANDROID_RELEASES_URL = "https://murre87.github.io/energywizard/#android";

async function mountPairAndroid() {
  const card = document.getElementById("paircard");
  if (!card) return;
  let tokens;
  try { tokens = (await api("api/tokens")).tokens || []; } catch (e) {
    const notice = document.getElementById("pairowneronly");
    if (notice) notice.hidden = false;
    return;
  }
  card.hidden = false;
  const mobileUrl = new URL("mobile", window.location.href).href.replace(/\/$/, "");
  if (window.location.protocol === "https:") {
    document.getElementById("pairremote").value = mobileUrl;
  } else {
    document.getElementById("pairlocal").value = mobileUrl;
  }
  const roleName = { owner: "Ägare", family: "Familj", guest: "Gäst" };
  const renderList = (list) => {
    const box = document.getElementById("pairlist");
    if (!list.length) { box.innerHTML = `<div class="note">Inga parade enheter än.</div>`; return; }
    box.innerHTML = `<div style="font-weight:700;margin-bottom:6px">Parade enheter</div>` + list.map(t => `
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:center;padding:6px 0;border-top:1px solid var(--line)">
        <div><b>${esc(t.name)}</b> <span class="note">${esc(roleName[t.role] || t.role)} · ${esc(t.prefix)}… · ${t.last_used_at ? "senast använd " + esc(String(t.last_used_at).slice(0, 10)) : "aldrig använd"}</span></div>
        <button class="icobtn" data-revoke="${esc(t.id)}">Återkalla</button>
      </div>`).join("");
    box.querySelectorAll("[data-revoke]").forEach(b => b.onclick = async () => {
      try {
        await api(`api/tokens/${encodeURIComponent(b.dataset.revoke)}`, { method: "DELETE" });
        toast("Enhetstoken återkallad");
        renderList((await api("api/tokens")).tokens || []);
      } catch (e) { toast("⚠️ " + e.message); }
    });
  };
  renderList(tokens);
  document.getElementById("pairbtn").onclick = async () => {
    const name = document.getElementById("pairname").value.trim();
    if (!name) { toast("⚠️ Ange ett enhetsnamn"); return; }
    try {
      const res = await api("api/tokens", { method: "POST", body: JSON.stringify({
        name,
        role: document.getElementById("pairrole").value,
        remote_url: document.getElementById("pairremote").value.trim(),
        local_url: document.getElementById("pairlocal").value.trim(),
      }) });
      const box = document.getElementById("pairresult");
      // På själva telefonen går QR-koden inte att skanna: visa en tryckbar
      // länk med samma ewpair://v1-URI som QR-koden innehåller. Appen
      // registrerar schemat som deep link (AndroidManifest). På dator
      // utelämnas knappen, där är QR/kopiera rätt väg.
      const openInApp = /Android/i.test(navigator.userAgent)
        ? `<a class="icobtn" id="pairopen" href="${esc(res.pairing_uri)}" style="text-decoration:none;font-weight:700">Öppna i Android-appen</a>`
        : "";
      box.innerHTML = `
        <div style="display:inline-block;padding:12px;background:#fff;border-radius:12px" id="pairqr"></div>
        <div class="note" style="margin-top:8px"><b>Visas bara en gång</b> – öppna eller kopiera anslutningslänken, eller skanna QR-koden med EnergyWizard-appen.</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
          ${openInApp}
          <button class="icobtn" id="paircopy">Kopiera anslutningslänk</button>
          <a class="icobtn" href="${ANDROID_APK_URL}" target="_blank" rel="noopener" style="text-decoration:none">⬇️ Ladda ner Android-appen (APK)</a>
        </div>`;
      const svgDoc = new DOMParser().parseFromString(res.qr_svg, "image/svg+xml");
      document.getElementById("pairqr").appendChild(document.importNode(svgDoc.documentElement, true));
      document.getElementById("paircopy").onclick = async () => {
        try { await navigator.clipboard.writeText(res.pairing_uri); toast("Anslutningslänken kopierad"); }
        catch (e) { toast("⚠️ Kunde inte kopiera"); }
      };
      renderList((await api("api/tokens")).tokens || []);
    } catch (e) { toast("⚠️ " + e.message); }
  };
}

async function renderApp() {
  const main = document.getElementById("main");
  const mobileUrl = new URL("mobile", window.location.href).href.replace(/\/$/, "");
  const activePort = window.location.port || (window.location.protocol === "https:" ? "443" : "8503");
  main.innerHTML = `
    <div class="card" style="margin-bottom:16px">
      <div style="font-size:1.2rem;font-weight:700">📱 EnergyWizard för Android</div>
      <div class="note" style="margin-top:6px;line-height:1.5">
        Följ husets elflöde i realtid, styr elbilsladdning, värmepump och spabad, se elpriser och få snabb åtkomst med hemskärmswidget och automatisk växling mellan hemma-WiFi och mobilnät.
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px">
        <a class="icobtn" href="${ANDROID_APK_URL}" target="_blank" rel="noopener" style="text-decoration:none;font-weight:700">⬇️ Ladda ner senaste APK</a>
        <a class="icobtn" href="${ANDROID_RELEASES_URL}" target="_blank" rel="noopener" style="text-decoration:none">Alla versioner på GitHub</a>
        <a class="icobtn" href="mobile/" style="text-decoration:none">🌐 Öppna mobilvyn i webbläsaren</a>
      </div>
    </div>

    <div class="card" style="margin-bottom:16px">
      <div style="font-size:1.1rem;font-weight:700">🌐 Komma åt appen utanför hemma-WiFi</div>
      <div class="note" style="margin-top:6px;line-height:1.6">
        På hemma-WiFi fungerar appen direkt utan någon routerinställning.<br>
        För att appen ska fungera även när du är borta (4G/5G) behöver du <b>öppna samma port som för webbdashboarden</b> i din router:
        <ul style="margin:8px 0 6px 18px;padding:0">
          <li><b>Port 8503</b> (EnergyWizards webbdashboard), eller <b>port 443 (HTTPS)</b> om du kör en reverse proxy med eget certifikat framför port 8503.</li>
          <li><b>Ingen separat app-port (8502) behövs</b> – Android-appen använder samma port och samma adress som webbdashboarden under <code>/mobile</code> (just nu: <code style="overflow-wrap:anywhere;word-break:break-word">${esc(mobileUrl)}</code>, port <code>${esc(activePort)}</code>).</li>
          <li>Extern adress i appen kräver <b>HTTPS</b>.</li>
        </ul>
      </div>
    </div>

    <div class="card" style="margin-bottom:16px" id="pairowneronly" hidden>
      <div style="font-size:1.1rem;font-weight:700">🔗 Para Android-app</div>
      <div class="note" style="margin-top:4px">Be husets ägare logga in och skapa en anslutningslänk eller QR-kod här för att para din telefon.</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:10px">
        <a class="icobtn" href="${ANDROID_APK_URL}" target="_blank" rel="noopener" style="text-decoration:none">⬇️ Ladda ner Android-appen (APK)</a>
        <a class="note" href="${ANDROID_RELEASES_URL}" target="_blank" rel="noopener">Alla versioner på GitHub</a>
      </div>
    </div>

    <div class="card" style="margin-bottom:16px" id="paircard" hidden>
      <div style="font-size:1.1rem;font-weight:700">🔗 Para Android-app</div>
      <div class="note" style="margin-top:4px">Skapa en anslutningslänk och QR-kod för att koppla upp EnergyWizard-appen på Android-telefonen. Öppna länken direkt på telefonen, kopiera den, eller skanna QR-koden. Telefonen får en egen enhetstoken som du kan återkalla här när som helst.</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:10px">
        <a class="icobtn" href="${ANDROID_APK_URL}" target="_blank" rel="noopener" style="text-decoration:none;font-weight:700">⬇️ Ladda ner Android-appen (APK)</a>
        <a class="note" href="${ANDROID_RELEASES_URL}" target="_blank" rel="noopener">Alla versioner på GitHub</a>
      </div>
      <div style="display:grid;gap:10px;margin-top:12px;max-width:520px">
        <label>Enhetsnamn
          <input id="pairname" type="text" maxlength="80" placeholder="Min Android"></label>
        <label>Roll
          <select id="pairrole">
            <option value="owner">Ägare</option>
            <option value="family">Familj</option>
            <option value="guest">Gäst</option>
          </select></label>
        <label>Extern adress (HTTPS – samma port som webbdashboarden)
          <input id="pairremote" type="url" placeholder="https://din-adress.se/mobile"></label>
        <label>Lokal adress (valfri – samma port 8503 som webbdashboarden)
          <input id="pairlocal" type="url" placeholder="http://energywizard.local:8503/mobile"></label>
        <div><button class="icobtn" id="pairbtn">Skapa anslutningslänk &amp; QR-kod</button></div>
      </div>
      <div id="pairresult" style="margin-top:14px"></div>
      <div id="pairlist" style="margin-top:14px"></div>
    </div>`;
  mountPairAndroid();
}

// #774 punkt 8: Inställningar är fyra grupper. Statuskorten ritas på System.
const SETTINGS_GROUPS = [
  { id: "utrustning", name: "Utrustning" },
  { id: "elpris", name: "Elpris och batteri" },
  { id: "styrning", name: "Styrning" },
  { id: "appen", name: "Appen" },
];

function settingsNavHtml(groups) {
  return `<nav class="setnav" aria-label="Inställningar">` + (groups || []).map((g) =>
    `<button type="button" class="setnavbtn" data-set="${esc(g.id)}">${esc(g.name)}</button>`
  ).join("") + `</nav>`;
}

function settingsGroupHtml(id, inner) {
  const g = SETTINGS_GROUPS.find((x) => x.id === id);
  if (!g) throw new Error(id);
  return `<section class="setgroup" id="set-${g.id}"><h2 class="sethead">${esc(g.name)}</h2>${inner}</section>`;
}

function houseStatusCardsHtml() {
  return `<section class="setgroup" id="set-status"><h2 class="sethead">Status</h2>
    <div class="card" style="margin-bottom:16px" id="snapshotstatuscard">
      <h2>Planernas ögonblicksbilder</h2>
      <div id="snapshotstatusbody" class="note">Laddar…</div>
      <button class="icobtn" id="snapshotstatusrefresh" style="margin-top:8px">Uppdatera status</button>
    </div>
    <div class="card" style="margin-bottom:16px" id="hotwaterstatuscard" hidden>
      <h2>Varmvatten – rådgivande plan</h2>
      <div id="hotwaterstatusbody" class="note">Laddar…</div>
      <button class="icobtn" id="hotwaterstatusrefresh" style="margin-top:8px">Uppdatera status</button>
    </div>
    <div class="card" style="margin-bottom:16px" id="hotwatercontrolcard" hidden>
      <h2>Varmvattenstyrning</h2>
      <div id="hotwatercontrolbody" class="note">Laddar…</div>
      <button class="icobtn" id="hotwatercontrolrefresh" style="margin-top:8px">Uppdatera status</button>
    </div>
    <div class="card" style="margin-bottom:16px" id="smartplugstatuscard" hidden>
      <h2>🔌 <span>Smarta kontakter – status och besparing</span></h2>
      <div id="smartplugstatusbody" class="note">Laddar…</div>
      <button class="icobtn" id="smartplugstatusrefresh" style="margin-top:8px">Uppdatera status</button>
    </div>
  </section>`;
}

function mountHouseStatus() {
  mountSnapshotStatus();
  const snap = document.getElementById("snapshotstatusrefresh");
  if (snap) snap.onclick = mountSnapshotStatus;
  mountHotWaterStatus();
  const hw = document.getElementById("hotwaterstatusrefresh");
  if (hw) hw.onclick = mountHotWaterStatus;
  mountHotWaterControl();
  const hwc = document.getElementById("hotwatercontrolrefresh");
  if (hwc) hwc.onclick = mountHotWaterControl;
  mountSmartPlugStatus();
  const plugs = document.getElementById("smartplugstatusrefresh");
  if (plugs) plugs.onclick = mountSmartPlugStatus;
}

function wireSettingsNav() {
  const main = document.getElementById("main");
  const nav = main && main.querySelector(".setnav");
  if (!main || !nav) return;
  const buttons = [...nav.querySelectorAll("[data-set]")];
  const groups = buttons.map((b) => document.getElementById("set-" + b.dataset.set)).filter(Boolean);
  const mark = () => {
    if (!nav.isConnected) {
      main.removeEventListener("scroll", mark);
      if (main._setnav === mark) main._setnav = null;
      return;
    }
    const line = main.getBoundingClientRect().top + 72;
    let current = buttons[0] ? buttons[0].dataset.set : "";
    for (const g of groups) {
      if (g.getBoundingClientRect().top <= line) current = g.id.slice(4);
    }
    buttons.forEach((b) => {
      const on = b.dataset.set === current;
      b.classList.toggle("on", on);
      if (on) b.setAttribute("aria-current", "true");
      else b.removeAttribute("aria-current");
    });
  };
  buttons.forEach((b) => {
    b.onclick = () => {
      const el = document.getElementById("set-" + b.dataset.set);
      if (el) el.scrollIntoView({ block: "start" });
      mark();
    };
  });
  if (main._setnav) main.removeEventListener("scroll", main._setnav);
  main._setnav = mark;
  main.addEventListener("scroll", mark, { passive: true });
  mark();
}

async function renderInstallningar() {
  const main = document.getElementById("main");
  main.innerHTML = settingsNavHtml(SETTINGS_GROUPS) + settingsGroupHtml("utrustning", `
    <div class="card" style="margin-bottom:16px">
      <h2>🚗 <span>Dina bilar</span></h2>
      <div id="configuredCars" class="note" aria-live="polite">Laddar…</div>
    </div>
    <div class="card" style="margin-bottom:16px">
      <div style="font-size:1.1rem;font-weight:700">⚙️ Entitetsväljare</div>
      <div class="note" style="margin-top:4px">Skannar ditt Home Assistant efter värmepump, bilar, solceller, batteri, spa och laddare. Kryssa i det som stämmer och tryck <b>Spara och starta</b>.</div>
      <button class="icobtn" id="scanbtn" style="margin-top:10px">Skanna mitt Home Assistant</button>
    </div>

    <div id="discoverResults"></div>
    <div class="card" style="margin-bottom:16px" id="signcard" hidden>
      <div style="font-size:1.1rem;font-weight:700">± Effektgivarnas tecken</div>
      <div class="note" style="margin-top:4px">EnergyWizard räknar nätet som <b>+ när du köper</b> och <b>− när du säljer</b>, och batteriet som <b>+ när det laddar</b>. Visar Översikt tvärtom (t.ex. "Köper" när du säljer): vänd tecknet här. Gäller direkt.</div>
      <div id="signbody" style="margin-top:8px"></div>
    </div>
    <div class="card" style="margin-bottom:16px" id="sensorcard" hidden>
      <div style="font-size:1.1rem;font-weight:700">🏠 Givare inne och ute</div>
      <div class="note" style="margin-top:4px">Välj vilka temperaturgivare som visar husets innetemperatur (medianen används när du har tre eller fler) och vilken som sitter ute. Förslagen är markerade ⭐.</div>
      <div id="sensorbody" style="margin-top:10px"></div>
    </div>
    <div class="card" style="margin-bottom:16px" id="hacard" hidden>
      <div style="font-size:1.1rem;font-weight:700">🏠 Home Assistant</div>
      <div class="note" style="margin-top:4px" id="hainfo"></div>
      <button class="icobtn" id="habtn" style="margin-top:10px">Ändra anslutning</button>
    </div>
    <div class="card" style="margin-bottom:16px">
      <div style="font-size:1.1rem;font-weight:700">📡 Sök Modbus-värmepump på nätverket</div>
      <div class="note" style="margin-top:4px">Om din värmepump inte syns i Home Assistant alls (pratar direkt Modbus) kan den här knappen leta upp den på ditt lokala nätverk istället. Kan ta upp till en minut - söker bara, ändrar inget.</div>
      <button class="icobtn" id="scanmodbusbtn" style="margin-top:10px">Sök Modbus-värmepump på nätverket</button>
    </div>
    <div id="modbusScanResults"></div>
  `) + settingsGroupHtml("elpris", `
    <div class="card" style="margin-bottom:16px" id="pricecard" hidden>
      <div style="font-size:1.1rem;font-weight:700">💶 Elpris och avgifter</div>
      <div class="note" style="margin-top:4px">Gör spotpriset till din verkliga kostnad. Nätavgift, energiskatt och påslag står på elräkningen.</div>
      <div id="pricebody" style="margin-top:10px"></div>
    </div>
    <div class="card" style="margin-bottom:16px" id="batplancard" hidden>
      <div style="font-size:1.1rem;font-weight:700">🔋 Batteriets planering</div>
      <div class="note" style="margin-top:4px">Hur mycket planen litar på prognosen för sol och förbrukning. Säkerhetsgränserna är desamma i alla stilar.</div>
      <div class="seg" id="batstyle" style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap"></div>
      <div style="display:flex;justify-content:space-between;font-size:.8rem;opacity:.7;margin-top:4px"><span>Sparar mer i batteriet</span><span>Litar mer på prognosen</span></div>
      <div class="note" id="batstyledesc" style="margin-top:8px"></div>
      <label style="display:block;margin-top:12px">Normal laddgräns (%)
        <input id="batnormalmax" type="number" min="1" max="100" step="1"></label>
      <div class="note">Gäller vanlig laddning. Balansering kan använda batteriets separata underhållsgräns.</div>
      <label style="display:block;margin-top:12px">Marginal över reservnivån (%)
        <input id="batreservebuffer" type="number" min="0" max="20" step="1"></label>
      <div class="note">Styrd urladdning stoppas vid reservnivån plus denna marginal.</div>
      <label style="display:block;margin-top:12px">Slitagekostnad (öre/kWh genom batteriet)
        <input id="batwearore" type="number" min="0" max="500" step="1"></label>
      <div class="note">Tomt: standardvärdet per urladdad kWh gäller. Ett värde räknas i stället per kWh som passerar batteriet, både vid laddning och urladdning, så planen undviker cykler som inte lönar sig. 0 stänger av slitagekostnaden i planen.</div>
      <label style="display:flex;gap:8px;align-items:flex-start;margin-top:12px"><input type="checkbox" id="batexport">
        <span>Tillåt batteriet att sälja till nätet när planen räknar med en lönsam försäljning.<br><span class="note">Av: batteriet täcker bara husets egen förbrukning. Solelen kan fortfarande säljas.</span></span></label>
      <label style="display:flex;gap:8px;align-items:flex-start;margin-top:12px"><input type="checkbox" role="switch" id="batsupportarbitrage">
        <span>Handla med uppskattat högkostnadsskydd<br>
          <span class="note">Påverkar den aktiva batteriplanen. Beräkningen förutsätter att laddning för återförsäljning omfattas av stödet.</span><br>
          <span class="note">Ordinarie priser används utanför stödperioden och när underlaget för stöd saknas.</span>
        </span></label>
    </div>
    <div class="card" style="margin-bottom:16px" id="batpowercard" hidden>
      <div style="font-size:1.1rem;font-weight:700">⚡ Batteriets effekt</div>
      <div class="note" style="margin-top:4px">Provet beställer största tillåtna effekt i fem minuter åt vardera håll, pausar billaddningen och håller sig inom huvudsäkringen. Urladdningen går mot nätet. Planen räknar med 90 % av det uppmätta värdet i sju dygn. Det automatiska nattprovet är av som standard.</div>
      <div id="batpowerbody" style="margin-top:10px"></div>
      <div style="margin-top:10px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
        <button class="icobtn" id="batpowerrun">Starta batteriprov nu</button>
        <label style="display:flex;gap:6px;align-items:center"><input type="checkbox" role="switch" id="batpowernight"> Prova automatiskt kl <input type="text" id="batpowertime" size="5" style="width:4.5em"></label></div>
      <div class="note" style="margin-top:8px" id="batpowernote"></div>
    </div>
  `) + settingsGroupHtml("styrning", `
    <div class="card" style="margin-bottom:16px" id="shadowcard">
      <div class="togglerow" style="align-items:flex-start;gap:14px"><div>
        <div style="font-size:1.1rem;font-weight:700">🕶️ Skuggläge</div>
        <div class="note" style="margin-top:4px;line-height:1.5">${esc(I18N.tr("Skuggläge låter dig prova planeringen utan enhetskommandon. Separat godkända lokala styrundantag visas nedan."))}</div></div>
        <label class="switch" style="flex:0 0 auto"><input type="checkbox" id="shadowtoggle"><span class="slider"></span></label></div>
      <div id="shadowlist" style="margin-top:10px"></div>
    </div>
    <div class="card" style="margin-bottom:16px" id="mqttcard" hidden>
      <div style="font-size:1.1rem;font-weight:700">📡 Home Assistant via MQTT</div>
      <div class="note" style="margin-top:4px;line-height:1.5"><span>Med MQTT blir EnergyWizard en riktig enhet i Home Assistant: sensorerna behåller sina namn, går att redigera och finns kvar när HA startar om, och du kan slå på/av skuggläget och den automatiska exportstyrningen från HA.</span>
        <span>Använd samma broker som Home Assistant (oftast Mosquitto-tillägget).</span> <span>Tomt = av, sensorerna skickas då som förut.</span></div>
      <div id="mqttbody" style="margin-top:10px"></div>
    </div>
  `) + settingsGroupHtml("appen", `
    <div class="card" style="margin-bottom:16px" id="phonecard" hidden>
      <div style="font-size:1.1rem;font-weight:700">📱 Aviseringar till</div>
      <div class="note" style="margin-top:4px">Vilken telefon, notify-tjänst eller vilket skript i Home Assistant som får EnergyWizards aviseringar.</div>
      <div id="phonebody" style="margin-top:10px"></div>
    </div>
    <div class="card" style="margin-bottom:16px" id="notifycard" hidden>
      <div style="font-size:1.1rem;font-weight:700">🔔 Notiser</div>
      <div class="note" style="margin-top:4px">Välj vilka notiser du vill få. Allt går att stänga av.</div>
      <div id="notifybody" style="margin-top:10px"></div>
    </div>
    <div class="card" style="margin-bottom:16px" id="notifylogcard" hidden>
      <div id="notifylog"></div>
    </div>
    <div class="card" style="margin-bottom:16px" id="supportcard">
      <div class="togglerow" style="align-items:flex-start;gap:14px"><div>
        <div style="font-size:1.1rem;font-weight:700">🩺 Felsökningsutdrag vid fel</div>
        <div class="note" style="margin-top:4px;line-height:1.5"><span>När något går fel skickas ett</span> <b>sanerat</b> <span>utdrag (senaste felloggrader utan entiteter/IP) till utvecklaren tillsammans med felrapporten, så att auto-ärenden på GitHub blir begripliga. På som standard. Stäng av om du inte vill skicka mer än felklass + var i koden.</span></div></div>
        <label class="switch" style="flex:0 0 auto"><input type="checkbox" id="supporttoggle"><span class="slider"></span></label></div>
      <div class="togglerow" style="align-items:flex-start;gap:14px;margin-top:14px"><div>
        <div style="font-size:1.1rem;font-weight:700">Kräv mitt godkännande</div>
        <div class="note" style="margin-top:4px;line-height:1.5">När en administratör ber om den fullständiga loggen (14 dygn, sanerad) skickas den direkt. Kryssa i om appen ska fråga dig först. Loggen raderas efter 7 dagar.</div></div>
        <label class="switch" style="flex:0 0 auto"><input type="checkbox" id="supportapproval"><span class="slider"></span></label></div>
      <div id="supportreq"></div>
    </div>
    <div class="card" style="margin-bottom:16px">
      <div style="font-size:1.1rem;font-weight:700">🌍 Språk / Language</div>
      <div class="note" style="margin-top:4px">Gäller hela installationen och alla enheter som inte valt eget språk.</div>
      <div style="margin-top:10px;display:flex;gap:10px;flex-wrap:wrap;align-items:center"><span id="setlang"></span>
        <a class="icobtn" href="https://github.com/murre87/energywizard/blob/main/TRANSLATING.md" target="_blank" rel="noopener">Hjälp till att översätta</a>
        <button class="icobtn" id="missingbtn" hidden>Ladda ner texter som saknar översättning</button></div>
      <div class="note" style="margin-top:8px">Översättningarna är vanliga textfiler på GitHub. Vem som helst kan rätta en text eller lägga till ett nytt språk.</div>
    </div>
    <div class="card" style="margin-bottom:16px">
      <div style="font-size:1.1rem;font-weight:700">❤️ Sponsra EnergyWizard</div>
      <div class="note" style="margin-top:4px">EnergyWizard är gratis och byggs på fritiden. Ett litet bidrag hjälper till att betala för utvecklingen.</div>
      <div style="margin-top:10px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
        <a class="icobtn" href="${SPONSOR_URL}" target="_blank" rel="noopener">Sponsra på GitHub</a>
        <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="sponsornotice"> Påminn mig en gång i månaden</label></div>
    </div>
  `);
  wireSettingsNav();
  mountConfiguredCars();
  document.getElementById("scanbtn").onclick = runDiscovery;
  // #168: senaste skanningen ligger sparad på servern och visas alltid när man kommer tillbaka (även efter att man
  // sparat, och även när Home Assistant-appen startat en ny session)
  try {
    const last = await api("api/discover/last");
    const results = document.getElementById("discoverResults");
    if (last && last.ok && results && !results.hasChildNodes()) {
      await runDiscovery(null, { d: last });
    }
  } catch (e) {}
  document.getElementById("scanmodbusbtn").onclick = runModbusScan;
  mountLangSelect("setlang", true);
  mountBatteryPlanSettings();
  mountBatteryPowerTest();
  mountPriceSettings();
  mountSensorSettings();
  mountSignSettings();
  mountPhoneSetting();
  mountNotifyPrefs();
  mountNotifyLog();
  mountSupportDiag();
  mountShadow();
  mountMqtt();
  if (window.I18N && I18N.lang !== "sv") {
    const mb = document.getElementById("missingbtn");
    mb.hidden = false; mb.onclick = () => I18N.downloadMissing();
  }
  api("api/sponsor").then(sp => {
    const cb = document.getElementById("sponsornotice");
    cb.checked = sp.enabled;
    cb.onchange = () => postJSON("api/sponsor/notice", { enabled: cb.checked }).catch(() => { cb.checked = !cb.checked; });
  }).catch(() => {});
  setupStatus().then(st => {
    if (!st || st.supervisor || st.ha_from_env || st.ha_url === undefined) return;
    document.getElementById("hacard").hidden = false;
    document.getElementById("hainfo").textContent = st.ha_ok ? `Kopplat till ${st.ha_url}.` : "Inte kopplat.";
    document.getElementById("habtn").onclick = () => setupHA(3, st.ha_url);
  });
}

async function runModbusScan() {
  const results = document.getElementById("modbusScanResults");
  results.innerHTML = `<div class="placeholder">Söker på nätverket... (kan ta upp till en minut)</div>`;
  let d;
  try { d = await api("api/discover-modbus", { method: "POST" }); } catch (e) { results.innerHTML = `<div class="placeholder">${e.message}</div>`; return; }
  if (!d.ok) { results.innerHTML = `<div class="placeholder">${d.error}</div>`; return; }
  if (!d.found.length) { results.innerHTML = `<div class="note">Ingen Husdata-värmepump hittades på nätverket.</div>`; return; }
  results.innerHTML = `<div class="card" style="margin-bottom:16px"><h2>📡 Hittat på nätverket</h2>` +
    d.found.map(f => `<div class="note">Husdata-pump hittad på <b>${f.ip}</b> - lägg till <code>PUMP_IP=${f.ip}</code> i din .env och starta om smartbox.</div>`).join("") +
    `</div>`;
}

// #163/#168: skanningens resultat sparas på servern (api/discover/last) och visas igen när man kommer tillbaka.
// #173: det man valt i guiden (vilka bilar/enheter som är ikryssade, bilarnas namn och batteristorlek) sparas när man
// sparar och fylls i igen när skanningen visas - förut stod guidens förval där (alla ikryssade, gissade namn).
// Nyckeln är enhetens egen entitet/namn, så valen hittar rätt även efter en ny skanning i annan ordning.
const _carKey = (c) => c.soc_entity || c.device_name || "";
function wizardForm() {
  const d = _discovered || {}, f = { cars: {}, chargers: {}, picks: {}, heaters: {} };
  (d.cars || []).forEach((c, i) => {
    const on = document.querySelector(`.car-pick[data-i="${i}"]`), id = document.querySelector(`.car-id[data-i="${i}"]`), kwh = document.querySelector(`.car-kwh[data-i="${i}"]`), soc = document.querySelector(`.car-soc[data-i="${i}"]`);
    if (on) f.cars[_carKey(c)] = { on: on.checked, id: id ? id.value : "", kwh: kwh ? kwh.value : "", soc: soc ? soc.value : "" };
  });
  (d.chargers || []).forEach((c, i) => { const cb = document.querySelector(`.charger-pick[data-i="${i}"]`); if (cb) f.chargers[c.device_name || i] = cb.checked; });
  (d.radiators || []).forEach((r, i) => {
    const on = document.querySelector(`.heat-pick[data-i="${i}"]`), min = document.querySelector(`.heat-min[data-i="${i}"]`), max = document.querySelector(`.heat-max[data-i="${i}"]`);
    if (on) f.heaters[r.entity] = { on: on.checked, min: min ? min.value : "", max: max ? max.value : "" };
  });
  document.querySelectorAll(".pick").forEach((cb) => { f.picks[cb.dataset.cat] = cb.checked; });
  // Elmätarvalen, generisk styrning och direkt anslutning till växelriktare (samma fel som bilarna)
  f.selects = {}; ["pm_main", "pm_export", "pm_second", "hp_compressor"].forEach((id) => { const e = document.getElementById(id); if (e) f.selects[id] = e.value; });
  f.generic = {}; document.querySelectorAll(".generic-pick").forEach((cb) => { f.generic[cb.dataset.key] = cb.checked; });
  const v = (id) => { const e = document.getElementById(id); return !e ? undefined : e.type === "checkbox" ? e.checked : e.value; };
  f.ftw = { drv: v("ftw_drv"), host: v("ftw_host"), port: v("ftw_port"), unit: v("ftw_unit"), bat: v("ftw_bat"), sol: v("ftw_sol") };
  return f;
}
let _pendingFtw = null;
function mountFtwSuggestion(hint) {
  // Knappen fyller i drivrutinen. Den kryssar inte i styrning: den är overifierad och ska vara ett eget val.
  const s = document.getElementById("ftw_drv");
  if (!hint || !/^[a-z0-9_]{1,40}$/.test(String(hint.driver || "")) || !s || s.value) return;
  if (![...s.options].some((o) => o.value === hint.driver) || document.getElementById("ftw_use")) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = "ftw_use";
  btn.className = "icobtn";
  btn.style.marginTop = "8px";
  btn.textContent = "Välj " + hint.driver;
  btn.addEventListener("click", () => {
    s.value = hint.driver;
    if (typeof s.onchange === "function") s.onchange();
    const ctl = document.getElementById("ftw_ctl");
    if (ctl) ctl.checked = false;
  });
  s.insertAdjacentElement("afterend", btn);
}
function applyFtwForm() {
  const f = _pendingFtw, s = document.getElementById("ftw_drv");
  if (!f || !s || !f.drv || ![...s.options].some((o) => o.value === f.drv)) return;
  s.value = f.drv;
  const set = (id, val) => { const e = document.getElementById(id); if (!e || val === undefined) return; if (e.type === "checkbox") e.checked = !!val; else e.value = val; };
  set("ftw_host", f.host); set("ftw_port", f.port); set("ftw_unit", f.unit); set("ftw_bat", f.bat); set("ftw_sol", f.sol);
  _pendingFtw = null;
}
function applyWizardForm(f) {
  if (!f || !_discovered) return;
  (_discovered.cars || []).forEach((c, i) => {
    const s = (f.cars || {})[_carKey(c)]; if (!s) return;
    const on = document.querySelector(`.car-pick[data-i="${i}"]`), id = document.querySelector(`.car-id[data-i="${i}"]`), kwh = document.querySelector(`.car-kwh[data-i="${i}"]`), soc = document.querySelector(`.car-soc[data-i="${i}"]`);
    if (on) on.checked = !!s.on; if (id && s.id) id.value = s.id; if (kwh && s.kwh) kwh.value = s.kwh;
    if (soc && s.soc && [...soc.options].some((o) => o.value === s.soc)) soc.value = s.soc;
  });
  (_discovered.chargers || []).forEach((c, i) => { const v = (f.chargers || {})[c.device_name || i]; const cb = document.querySelector(`.charger-pick[data-i="${i}"]`); if (cb && v != null) cb.checked = !!v; });
  (_discovered.radiators || []).forEach((r, i) => {
    const s = (f.heaters || {})[r.entity]; if (!s) return;
    const on = document.querySelector(`.heat-pick[data-i="${i}"]`), min = document.querySelector(`.heat-min[data-i="${i}"]`), max = document.querySelector(`.heat-max[data-i="${i}"]`);
    if (on) on.checked = !!s.on; if (min && s.min) min.value = s.min; if (max && s.max) max.value = s.max;
  });
  document.querySelectorAll(".pick").forEach((cb) => { const v = (f.picks || {})[cb.dataset.cat]; if (v != null) cb.checked = !!v; });
  Object.entries(f.selects || {}).forEach(([id, val]) => { const e = document.getElementById(id); if (e && [...e.options].some((o) => o.value === val)) e.value = val; });
  document.querySelectorAll(".generic-pick").forEach((cb) => { const v = (f.generic || {})[cb.dataset.key]; if (v != null && cb.checked !== !!v) { cb.checked = !!v; cb.onchange && cb.onchange(); } });
  _pendingFtw = f.ftw || null; applyFtwForm();
}

function compressorPicker(d) {
  if (!d.heat_pump || d.heat_pump.driver !== "ha_entities") return "";
  const selected = (d.heat_pump.entities || {}).compressor || "";
  const options = [...(d.compressor_sensors || [])];
  if (selected && !options.some(e => e.entity === selected)) options.push({ entity: selected, name: selected });
  return `<label style="display:block;margin-top:8px"><span>Kompressorgivare (valfri)</span>
    <select id="hp_compressor"><option value="">– ingen –</option>${options.map(e => `<option value="${esc(e.entity)}"${e.entity === selected ? " selected" : ""}>${esc(e.name)} · ${esc(e.entity)}${e.state != null ? " · " + esc(e.state) : ""}</option>`).join("")}</select></label>
    <div class="note">Välj status eller frekvens för kompressorn. Lämna tomt om givaren saknas.</div>`;
}
function selectedHeatPump(item) {
  const input = document.getElementById("hp_compressor");
  if (!item || item.driver !== "ha_entities" || !input) return item;
  const entities = { ...(item.entities || {}) };
  if (input.value) entities.compressor = input.value; else delete entities.compressor;
  return { ...item, entities };
}
async function runDiscovery(ev, cached) {
  const results = document.getElementById("discoverResults");
  let d = cached ? cached.d : null;
  if (!d) {
    results.innerHTML = `<div class="placeholder">Skannar... (kan ta en liten stund)</div>`;
    try { d = await api("api/discover", { method: "POST" }); } catch (e) { results.innerHTML = `<div class="placeholder">${e.message}</div>`; return; }
    if (!d.ok) { results.innerHTML = `<div class="placeholder">${d.error}</div>`; return; }
  }
  _discovered = d;

  const driverTag = (item, genericKey) => {
    if (item.driver_known) return `<span class="tag">drivrutin: ${item.driver}</span>`;
    const base = `<span class="tag warn">hittades (${item.maker || "okänt märke"}) - ingen drivrutin än, bidra gärna</span>`;
    if (!item.generic_suggestion || !genericKey) return base;
    return base + `<label style="display:block;margin-top:4px;font-size:.8rem">
      <input type="checkbox" class="generic-pick" data-key="${genericKey}"> Använd generisk styrning (grundläggande, inte märkets fulla funktioner)</label>`;
  };

  let html = "";

  const scannedAt = d.scanned_at ? new Date(d.scanned_at * 1000).toLocaleString("sv-SE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
  html += `<div class="card" style="margin-bottom:16px"><h2>🚗 <span>${cached ? "Bilar i senaste skanningen" : "Bilar hittade i Home Assistant"}</span> (${d.cars.length})</h2>
    <div class="note"><span>${cached ? "Sparat skanningsresultat" : "Ny skanning"}</span>${scannedAt ? ` · ${esc(scannedAt)}` : ""}. <span>EnergyWizard använder bilarnas givare från house_config.yaml.</span></div>
    <button type="button" class="icobtn" id="rescanbtn" style="margin-top:8px">Skanna mitt Home Assistant</button>`;
  // #604: ett sparat skanningsresultat kan vara gammalt (givare från första skanningen) och såg ut som bilarnas aktuella
  // inställning. Bilarna som gäller står under Dina bilar; den sparade skanningen fälls ihop.
  if (cached && d.cars.length) html += `<details style="margin-top:10px"><summary>Visa bilarna från den sparade skanningen</summary>
    <div class="note">Det här är vad Home Assistant visade vid skanningen. Det som gäller nu står under Dina bilar.</div>`;
  d.cars.forEach((c, i) => {
    html += `<div class="note" style="margin:10px 0;padding:10px;border:1px solid var(--line);border-radius:10px">
      <label><input type="checkbox" class="car-pick" data-i="${i}" checked> <b data-noi18n>${esc(c.device_name)}</b></label> ${driverTag(c)}<br>
      id: <input type="text" class="car-id" data-i="${i}" value="${esc(c.driver)}" style="width:100px"> &nbsp;
      batteri (kWh): <input type="number" class="car-kwh" data-i="${i}" value="60" style="width:70px"><br>
      ${carSocSelect(c, i, "car-soc")}${(c.soc_candidates || []).length > 1 ? `<div class="note">Välj bilens laddnivå, inte 12 V-batteriet.</div>` : ""}
      <span style="font-size:.8rem"><span>Kabel</span>: ${esc(c.plugged_in_entity || "-")} · <span>Klimat</span>: ${esc(c.climate_entity || "-")}</span>
      <div class="car-learned" data-i="${i}"></div>
    </div>`;
  });
  if (cached && d.cars.length) html += `</details>`;
  if (!d.cars.length) html += `<div class="note">Inga bilar hittades.</div>`;
  html += `<div id="learned-other"></div></div>`;

  const simpleCard = (icon, title, item, fields) => {
    if (!item) return `<div class="card" style="margin-bottom:16px"><h2>${icon} ${title}</h2><div class="note">Inget hittades i Home Assistant${title === "Värmepump" ? " - normalt om din pump pratar direkt via Modbus istället för via en HA-integration (t.ex. Thermia/Husdata). Sätt heat_pump.enabled: true och fyll i anslutningen för hand i den nedladdade filen efteråt." : ""}.</div></div>`;
    return `<div class="card" style="margin-bottom:16px"><h2>${icon} ${title}</h2>
      <label><input type="checkbox" class="pick" data-cat="${title}" checked> Använd detta fynd</label> ${driverTag(item, title)}
      <div class="note" style="margin-top:6px;font-size:.8rem">${fields}</div>${item.note ? `<div class="note" style="margin-top:6px">${esc(item.note)}</div>` : ""}</div>`;
  };
  html += simpleCard("♨️", "Värmepump", d.heat_pump, d.heat_pump ? `<span data-noi18n>${esc(d.heat_pump.device_name || "")}</span> ${compressorPicker(d)}` : "");
  if ((d.radiators || []).length) {
    html += `<div class="card" style="margin-bottom:16px"><h2>Elvärme</h2>
      <div class="note">Kryssa i element och golvvärme som ska följa elpriset. Styrningen är av tills du sätter control: true, så skuggläget visar börvärdet först.</div>`;
    d.radiators.forEach((r, i) => {
      html += `<div class="note" style="margin:10px 0"><label><input type="checkbox" class="heat-pick" data-i="${i}" data-entity="${esc(r.entity)}"> <b data-noi18n>${esc(r.name)}</b></label>
        · <code>${esc(r.entity)}</code>${r.area ? ` · <span data-noi18n>${esc(r.area)}</span>` : ""}${r.power ? ` · <code>${esc(r.power)}</code>` : ""}<br>
        <label>Lägst °C <input type="number" class="heat-min" data-i="${i}" value="15" min="5" max="35" step="0.5" style="width:4.5rem"></label>
        <label>Högst °C <input type="number" class="heat-max" data-i="${i}" value="21" min="5" max="35" step="0.5" style="width:4.5rem"></label></div>`;
    });
    html += `</div>`;
  }
  // Etikett och värde i var sin textnod (#271): ordlistan kan översätta etiketten utan att
  // entitets-id:t hamnar i nyckeln. En sammanslagen sträng matchar bara just den installationen.
  html += simpleCard("☀️", "Solceller", d.solar, d.solar ? `<span>Effekt</span>: ${d.solar.pv_power_entity || "-"} · <span>Dagsenergi</span>: ${d.solar.today_kwh_entity || "-"}` : "");
  html += simpleCard("🛁", "Spabad", d.spa, d.spa ? `Temp: ${d.spa.current_temp_entity || "-"} · Effekt: ${d.spa.power_entity || "-"}` : "");
  html += simpleCard("🔋", "Husbatteri", d.battery, d.battery ? `SOC: ${d.battery.soc_entity || "-"} · Effekt: ${d.battery.power_entity || "-"} · bara läsning/enkel styrning, EnergyWizard fattar inga automatiska laddningsbeslut - kör Predbat parallellt för det.` : "");

  html += `<div class="card" style="margin-bottom:16px"><h2>🔌 Laddare (${d.chargers.length})</h2>`;
  d.chargers.forEach((c, i) => {
    html += `<label style="display:block;margin:6px 0"><input type="checkbox" class="charger-pick" data-i="${i}" checked> <span data-noi18n>${esc(c.device_name)}</span></label> ${driverTag(c, `charger:${i}`)}`;
  });
  if (!d.chargers.length) html += `<div class="note">Inga laddare hittades.</div>`;
  html += `</div>`;

  // Enhet utan Home Assistant-integration: Sourcefuls FTW-drivrutin direkt mot enheten (Modbus/HTTP/MQTT)
  html += `<div class="card" style="margin-bottom:16px"><h2>🔌 Batteri eller växelriktare utan Home Assistant-integration</h2>
    <div class="note">Har du t.ex. Pixii, Sungrow, Deye, Sigenergy eller Victron utan integration i Home Assistant kan EnergyWizard läsa den direkt i nätverket med en av Sourcefuls 93 FTW-drivrutiner. Den läses alltid; har drivrutinen styrning kan du låta EnergyWizard styra batteriet (valet nedan).</div>
    <label style="display:flex;flex-direction:column;gap:4px;margin-top:10px"><span class="note">Drivrutin</span><select id="ftw_drv"><option value="">– ingen –</option></select></label>
    <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px">
      <label style="display:flex;flex-direction:column;gap:4px;flex:2 1 160px"><span class="note">IP-adress</span><input id="ftw_host" placeholder="192.168.1.50"></label>
      <label style="display:flex;flex-direction:column;gap:4px;flex:1 1 70px"><span class="note">Port</span><input id="ftw_port" type="number" value="502"></label>
      <label style="display:flex;flex-direction:column;gap:4px;flex:1 1 70px"><span class="note">Enhets-id</span><input id="ftw_unit" type="number" value="1"></label></div>
    <div style="display:flex;gap:14px;margin-top:8px"><label><input type="checkbox" id="ftw_bat"> som husbatteri</label><label><input type="checkbox" id="ftw_sol"> som solceller</label></div>
    <label style="display:flex;gap:8px;align-items:flex-start;margin-top:8px" id="ftw_ctl_row" hidden><input type="checkbox" id="ftw_ctl" style="margin-top:2px">
      <span>Låt EnergyWizard <b>styra</b> batteriet (laddar billigt, laddar ur dyrt). <span class="note">Drivrutinen har styrning men är inte provad på riktig hårdvara – börja i skuggläge.</span></span></label>
    <div class="note" id="ftw_info" style="margin-top:6px"></div></div>`;

  // #271: "Använd" / "effektsensorn" / Tibber-delarna i egna noder, värdet utanför.
  const useMeter = (pm) => pm.driver === "tibber_pulse"
    ? `<span>Använd</span> Tibber Pulse (${[pm.entities.import_w ? "<span>köp- och säljeffekt</span>" : "", pm.entities.current_l1 ? "<span>ström per fas</span>" : ""].filter(Boolean).join(" + ")})`
    : pm.entities.import_w || pm.entities.import_l1_w
    ? `<span>Använd</span> <span>köp- och säljeffekt</span>: ${esc(pm.entities.import_w || [1, 2, 3].map(ph => pm.entities[`import_l${ph}_w`]).filter(Boolean).join(", "))} / ${esc(pm.entities.export_w || [1, 2, 3].map(ph => pm.entities[`export_l${ph}_w`]).filter(Boolean).join(", "))}${pm.entities.current_l1 ? " · <span>ström per fas</span>" : ""}`
    : `<span>Använd</span> <span>effektsensorn</span> ${esc(pm.entities.power_w)}`;
  html += `<div class="card" style="margin-bottom:16px"><h2>⚡ Elmätare / Tibber Pulse</h2>
    <div class="note">Krävs för effektvakten, säkringsskyddet och solladdningen. Bäst är en mätare med ström per fas (t.ex. Tibber Pulse); en smartmätare (HAN/P1) med bara effekt fungerar också.</div>
    ${d.power_meter ? `<label style="display:block;margin:8px 0"><input type="checkbox" class="pick" data-cat="Elmätare" checked> ${useMeter(d.power_meter)}</label>` : ""}`;
  (d.grid_meters || []).forEach(g => {
    const kind = g.kind === "pulse" ? "Tibber Pulse" : "Smartmätare";
    html += `<div class="note" style="margin-top:6px">• <span>${kind}</span>: ${esc(g.power_entity)} (<span>${esc(g.maker || "okänt märke")}</span>)</div>`;
  });
  if (!(d.grid_meters || []).length) html += `<div class="note" style="margin-top:6px">Ingen hittades.</div>`;
  // Fritt val bland alla effektsensorer i HA (issue #86), plus en valfri mätare för en annan byggnad
  const ps = d.power_sensors || [];
  const opt = (sel0) => ps.map((p) => `<option value="${esc(p.entity)}"${p.entity === sel0 ? " selected" : ""}>${esc(p.name)} (${esc(p.entity)}${p.state != null ? ", " + esc(p.state) + " " + esc(p.unit || "") : ""})</option>`).join("");
  if (ps.length) html += `
    <label style="display:flex;flex-direction:column;gap:4px;margin-top:12px"><span class="note">Elmätare för hela huset (valfri effektsensor, + = köper)</span>
      <select id="pm_main"><option value="">${d.power_meter ? "Förslaget ovan" : "– ingen –"}</option>${opt("")}</select></label>
    <label style="display:flex;flex-direction:column;gap:4px;margin-top:8px"><span class="note">Säljeffekt (valfri – om mätaren har en egen sensor för export, t.ex. Tibber Pulses "effekt produktion"; då räknas sensorn ovan som köp)</span>
      <select id="pm_export"><option value="">– ingen –</option>${opt("")}</select></label>
    <label style="display:flex;flex-direction:column;gap:4px;margin-top:8px"><span class="note">Mätare för en annan byggnad (valfri, t.ex. ett annex - visas, styr inte säkringsskyddet)</span>
      <select id="pm_second"><option value="">– ingen –</option>${opt("")}</select></label>`;
  html += `</div>`;

  html += `<div class="card" style="margin-bottom:16px"><h2>💶 Elpris</h2>
    <div class="note">Varifrån spotpriset hämtas. Utanför Sverige hämtas det automatiskt från Nord Pool, utom i Tjeckien och Australien där du väljer en prissensor i Home Assistant. Moms och avgifter ställer du in under Elpris och avgifter.</div>
    <div id="discprice" style="margin-top:8px"></div></div>`;

  html += `<button class="icobtn" id="savebtn" style="margin-top:6px;display:none">Spara och starta</button>
    <button class="icobtn" id="genbtn" style="margin-top:6px">Ladda ner house_config.yaml</button>
    <div class="note" id="savemsg" style="margin-top:6px"></div>`;
  results.innerHTML = html;
  document.getElementById("rescanbtn").onclick = runDiscovery;
  mountPriceSource("discprice");
  api("api/ftw-drivers").then((r) => {
    const s = document.getElementById("ftw_drv"); if (!s || !r.ok) return;
    const list = r.drivers.filter((x) => x.capabilities.some((c) => ["battery", "pv", "meter"].includes(c)));
    s.innerHTML += list.map((x) => `<option value="${esc(x.id)}">${esc(x.manufacturer ? x.manufacturer + " – " : "")}${esc(x.name)} (${esc(x.protocol)})${x.own ? " · egen" : ""}</option>`).join("");
    s.onchange = () => { const x = list.find((y) => y.id === s.value); const info = document.getElementById("ftw_info");
      if (!x) { info.textContent = ""; return; }
      document.getElementById("ftw_bat").checked = x.capabilities.includes("battery");
      document.getElementById("ftw_sol").checked = x.capabilities.includes("pv") && !x.capabilities.includes("battery");
      document.getElementById("ftw_port").value = x.protocol === "http" ? 80 : x.protocol === "mqtt" ? 1883 : 502;
      document.getElementById("ftw_ctl_row").hidden = !x.can_control;          // bara drivrutiner med batteristyrning
      info.textContent = `Kan: ${x.capabilities.join(", ")}${x.can_control ? ", styra batteriet" : ""}${x.verification ? " · " + x.verification : ""}${x.own ? " · egen drivrutin, inte provad av EnergyWizard: börja i skuggläge" : ""}`; };
    applyFtwForm();
    mountFtwSuggestion(d.ftw_suggestion);
  }).catch(() => {});
  document.getElementById("genbtn").onclick = () => generateConfig(false);
  document.getElementById("savebtn").onclick = () => generateConfig(true);
  // Spara direkt bara i installationer där install.sh gjort filen skrivbar; annars bara nedladdning.
  fetch("api/house-config-status", { credentials: "same-origin" }).then(r => r.ok ? r.json() : {}).then(st => {
    if (st && st.writable) document.getElementById("savebtn").style.display = "";
  }).catch(() => {});

  // Kryssar man i "Använd generisk styrning" skrivs fyndets driver/entities om till
  // förslaget (generic_suggestion) - annars tillbaka till det ursprungliga (okänt märke,
  // ingen drivrutin). generateConfig() läser direkt ur _discovered, så det räcker att
  // mutera objektet här, ingen separat state behövs.
  const itemForKey = (key) => key.startsWith("charger:") ? _discovered.chargers[key.split(":")[1]]
    : key === "Värmepump" ? _discovered.heat_pump
    : key === "Solceller" ? _discovered.solar
    : key === "Husbatteri" ? _discovered.battery
    : null;
  document.querySelectorAll(".generic-pick").forEach(cb => {
    cb.onchange = () => {
      const item = itemForKey(cb.dataset.key);
      if (!item || !item.generic_suggestion) return;
      if (cb.checked) {
        item._original_driver_state = { driver: item.driver, entities: item.entities };
        item.driver = item.generic_suggestion.driver;
        item.entities = item.generic_suggestion.entities;
      } else if (item._original_driver_state) {
        item.driver = item._original_driver_state.driver;
        item.entities = item._original_driver_state.entities;
      }
    };
  });
  document.querySelectorAll(".car-id").forEach((el) => el.addEventListener("input", () => paintLearnedLimits(d)));
  applyWizardForm(d.form);
  paintLearnedLimits(d);
}

function learnedLimitHtml(row, withId) {
  if (!row || typeof row.id !== "string") return "";
  const bits = [];
  if (row.phases === "1" || row.phases === "3") bits.push(`<span>${row.phases}-fas</span>`);
  const ma = row.max_a;
  if (Number.isInteger(ma) && ma >= 6 && ma < 16) bits.push(`<span>max ${ma} A</span>`);
  if (!bits.length) return "";
  const lead = withId
    ? `<span>Inlärt för bil-id</span> <span data-noi18n>${esc(row.id)}</span>: `
    : `<span>Inlärt av laddningarna:</span> `;
  return `${lead}${bits.join(" · ")}. <span>Lämna faser och maxström tomma i installationen så värdet följer med.</span>`;
}

function paintLearnedLimits(d) {
  const rows = (d && d.learned_limits) || [];
  const used = new Set();
  (d.cars || []).forEach((c, i) => {
    const box = document.querySelector(`.car-learned[data-i="${i}"]`);
    const idEl = document.querySelector(`.car-id[data-i="${i}"]`);
    if (!box) return;
    const id = idEl ? idEl.value.trim() : "";
    const row = rows.find((r) => r && r.id === id);
    if (row) used.add(row.id);
    box.innerHTML = learnedLimitHtml(row);
  });
  const other = document.getElementById("learned-other");
  if (other) other.innerHTML = rows.filter((r) => r && !used.has(r.id)).map((r) => `<div class="note">${learnedLimitHtml(r, true)}</div>`).join("");
}

async function generateConfig(save) {
  const sel = { cars: [], heat_pump: null, solar: null, spa: null, battery: null };
  const pickedChargers = [];
  document.querySelectorAll(".charger-pick:checked").forEach(cb => pickedChargers.push(_discovered.chargers[cb.dataset.i]));
  document.querySelectorAll(".car-pick:checked").forEach((cb, idx) => {
    const i = cb.dataset.i;
    const car = { ..._discovered.cars[i] };
    car.id = document.querySelector(`.car-id[data-i="${i}"]`).value || car.driver;
    car.battery_kwh = parseFloat(document.querySelector(`.car-kwh[data-i="${i}"]`).value) || 60;
    const socSel = document.querySelector(`.car-soc[data-i="${i}"]`);
    if (socSel && socSel.value) car.soc_entity = socSel.value;
    // Ihopparning laddare<->bil är en gissning (index-ordning) - markerad i YAML:ns
    // kommentar, inte tyst: handskakningen (se main.py) kan ändå byta dem vid behov.
    car.charger = pickedChargers[idx] || null;
    sel.cars.push(car);
  });
  document.querySelectorAll(".pick:checked").forEach(cb => {
    const cat = cb.dataset.cat;
    if (cat === "Värmepump") sel.heat_pump = selectedHeatPump(_discovered.heat_pump);
    if (cat === "Solceller") sel.solar = _discovered.solar;
    if (cat === "Spabad") sel.spa = _discovered.spa;
    if (cat === "Husbatteri") sel.battery = _discovered.battery;
    if (cat === "Elmätare") sel.power_meter = _discovered.power_meter;
  });
  const fd = (document.getElementById("ftw_drv") || {}).value;
  if (fd) sel.ftw = { driver: fd, host: document.getElementById("ftw_host").value.trim(), port: +document.getElementById("ftw_port").value || 502,
    unit_id: +document.getElementById("ftw_unit").value || 1, battery: document.getElementById("ftw_bat").checked, solar: document.getElementById("ftw_sol").checked,
    control: !!(document.getElementById("ftw_ctl") || {}).checked };
  const pmMain = (document.getElementById("pm_main") || {}).value, pmSecond = (document.getElementById("pm_second") || {}).value;
  const pmExport = (document.getElementById("pm_export") || {}).value;
  if (pmMain) sel.power_meter = pmExport ? { driver: "import_export", entities: { import_w: pmMain, export_w: pmExport } } : { driver: "power_w", entities: { power_w: pmMain } };
  if (pmSecond) sel.power_meter = { ...(sel.power_meter || { driver: "power_w", entities: {} }), secondary_power_w: pmSecond };
  sel.heaters = [];
  document.querySelectorAll(".heat-pick:checked").forEach(cb => {
    const i = cb.dataset.i, r = _discovered.radiators[i];
    const min = parseFloat((document.querySelector(`.heat-min[data-i="${i}"]`) || {}).value);
    const max = parseFloat((document.querySelector(`.heat-max[data-i="${i}"]`) || {}).value);
    sel.heaters.push({ ...r, min_c: min, max_c: max });
  });

  if (save) {
    const msg = document.getElementById("savemsg");
    msg.textContent = "Sparar…";
    const rs = await fetch("api/save-house-config", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sel) });
    const j = await rs.json().catch(() => ({}));
    msg.textContent = rs.ok ? j.message : ("Kunde inte spara: " + (j.error || rs.status));
    if (rs.ok) {
      mountConfiguredCars();
      postJSON("api/discover/form", wizardForm()).catch(() => {});      // #173: valen visas igen nästa gång
      // Sista steget i guiden: erbjud systemtestet när installationen och alla val är sparade
      let sg = document.getElementById("systest-guide");
      if (!sg) { sg = document.createElement("div"); sg.id = "systest-guide"; sg.style.marginTop = "14px"; msg.insertAdjacentElement("afterend", sg); }
      systemTestCard(sg, { guide: true });
      // Veckobrevet läggs direkt under rutan med sparat-meddelandet, ovanför testet (nya element hamnar närmast meddelandet)
      let ng = document.getElementById("news-guide");
      if (!ng) { ng = document.createElement("div"); ng.id = "news-guide"; ng.style.marginTop = "14px"; msg.insertAdjacentElement("afterend", ng); }
      newsCard(ng, { guide: true });
    }
    return;
  }
  const r = await fetch("api/generate-house-config", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sel) });
  if (r.ok) postJSON("api/discover/form", wizardForm()).catch(() => {});
  if (!r.ok) { alert("Kunde inte generera filen: " + (await r.json().catch(() => ({}))).error); return; }
  const blob = await r.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "house_config.yaml"; a.click();
  URL.revokeObjectURL(url);
}

function openPage(id, opts) {
  opts = opts || {};
  pendingAnchor = id === "temperaturer" ? "temps" : id === "aviseringar" ? "notifycard" : "";
  // #161: en dold flik (utrustning installationen inte har) öppnar Översikt. #774: temperaturer och aviseringar slås ihop.
  id = resolveNavId(id, PAGES);
  currentPage = id;
  const page = PAGES.find((p) => p.id === id);
  setPageTitle(page ? page.name : "");
  if (!opts.fromHash) writePageHash(id);
  else if (pageIdFromHash(location.hash) !== id) writePageHash(id);
  renderSidebar();
  closeMobileMenu();
  if (id === "oversikt") {
    renderOversikt();
  } else if (id === "varmepump") {
    renderVarmepump();
  } else if (id === "nyheter") {
    renderNyheter();
  } else if (id === "om") {
    renderOm();
  } else if (id === "system") {
    renderSystem();
  } else if (id === "installationer") {
    renderInstalls();
  } else if (id === "app") {
    renderApp();
  } else if (id === "installningar") {
    renderInstallningar();
  } else if (id === "elbil") {
    renderElbil();
  } else if (id === "solceller") {
    renderSolceller();
  } else if (id === "ekonomi") {
    renderEkonomi();
  } else if (id === "elforbrukning") {
    renderElforbrukning();
  } else if (id === "spabad") {
    renderSpabad();
  } else if (id === "temperaturer") {
    renderTemperaturer();
  } else if (id === "prognos") {
    renderPrognos();
  } else if (id === "historik") {
    renderHistorik();
  } else if (id === "aviseringar") {
    renderAviseringar();
  } else if (id === "logg") {
    renderLogg();
  } else {
    document.getElementById("main").innerHTML = `<div class="placeholder">"${PAGES.find(p => p.id === id)?.name}" byggs i en senare fas.</div>`;
  }
}

async function renderOm() {
  const main = document.getElementById("main");
  const st = await api("api/planner/status").catch(() => ({ active: false }));
  const statusBox = st.active
    ? `<div style="margin:14px 0;padding:10px 14px;border-radius:10px;border:1px solid var(--acc,#10b981);background:rgba(16,185,129,.08)">
        <b>✅ Molnoptimeraren är aktiv (Gratis öppen beta)</b>${st.email ? ` <span class="note">· ${esc(st.email)}</span>` : ""}
      </div>`
    : `<div style="margin:14px 0;padding:12px 14px;border-radius:10px;border:1px solid var(--acc,#10b981)">
        <b>✨ Aktivera molnoptimeraren gratis (öppen beta)</b>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px">
          <input type="email" id="omplanneremail" placeholder="din@epost.se" style="padding:7px 10px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--fg);min-width:200px">
          <button class="icobtn" id="omplannerbtn" style="font-weight:700;background:var(--acc);color:#04251c;border-color:var(--acc)">Aktivera gratis</button>
        </div>
        <div id="omplannermsg" class="note" style="margin-top:6px"></div>
      </div>`;
  main.innerHTML = `
    <div class="card" style="max-width:780px;line-height:1.6">
      <h2 style="margin-top:0">💡 Om EnergyWizard</h2>
      ${statusBox}
      <p><b>Byggt på riktigt – för riktiga hus.</b> EnergyWizard började hemma hos mig ur en enkel frustration: jag hade värmepump, solceller, elbil och spabad, men inget system som pratade med alla delar samtidigt och hade ett enda mål – så lågt snittpris (kr/kWh) som möjligt utan att tappa komfort.</p>
      <p>Idag hjälper EnergyWizard över 100 hushåll i flera länder. Systemet är helt fritt från reklam och säljer aldrig din data.</p>
      <h3 style="margin:18px 0 6px">Varför vi har en molnoptimerare (energywizard-planner)</h3>
      <p>Att bygga, testa och vidareutveckla EnergyWizard i den här takten har kostat hundratals timmar och riktiga pengar ur egen ficka – bland annat <b>miljoner och åter miljoner AI-tokens</b>, löpande testning mot riktig hårdvara och serverdrift.</p>
      <p>För att projektet ska kunna leva vidare och fortsätta utvecklas långsiktigt – utan reklam och utan riskkapitalbolag som säljer användardata – har vi valt en tydlig uppdelning:</p>
      <ul style="padding-left:20px;margin:8px 0 14px">
        <li style="margin-bottom:8px"><b>Alltid öppet och lokalt hos dig (AGPL-3.0):</b> Drivrutiner, Home Assistant-koppling, din egen historik/data och alla säkerhetsspärrar (huvudsäkringsskydd, kompressorskydd och temperaturgolv) körs 100 % lokalt på din egen utrustning. Om internet någon gång går ner fortsätter huset fungera tryggt på lokalt basläge.</li>
        <li><b>Molnoptimeraren (energywizard-planner):</b> Här bygger vi den avancerade optimeringen framöver (värmepumps-MPC, smartare spabads-, elbil- och batteriplanering). Ditt hus skickar bara ett anonymt läge och får tillbaka optimerade börvärden – snabbt och säkert.</li>
      </ul>
      <h3 style="margin:18px 0 6px">Gratis under öppen beta (Early Access)</h3>
      <p>Under betaperioden är molnoptimeraren helt gratis. På sikt kommer den att finansieras med en låg månadsavgift, men tanken är självklar: den ska alltid vara en liten bråkdel av vad EnergyWizard sparar åt dig varje månad.</p>
      <p class="note" style="margin-top:16px">Tack för att du är med och testar, rapporterar och hjälper till att göra EnergyWizard bättre! / Emil</p>
    </div>`;
  const btn = document.getElementById("omplannerbtn");
  if (btn) {
    btn.onclick = async () => {
      const em = (document.getElementById("omplanneremail").value || "").trim();
      const msg = document.getElementById("omplannermsg");
      if (!em || !em.includes("@")) { msg.textContent = "Ange en giltig e-postadress."; return; }
      btn.disabled = true;
      msg.textContent = "Kopplar på molnoptimeraren…";
      try {
        await api("api/planner/register", { method: "POST", body: JSON.stringify({ email: em }) });
        toast("Molnoptimeraren är nu aktiv!");
        renderOm();
      } catch (e) {
        msg.textContent = e.message || "Kunde inte aktivera just nu.";
        btn.disabled = false;
      }
    };
  }
}

// ---------- Startguiden (första start): lösenord -> Home Assistant -> prylar ----------
async function setupStatus() {
  try { const r = await fetch("api/setup/status", { credentials: "same-origin" }); return r.ok ? r.json() : null; }
  catch (e) { return null; }
}

function showSetup(step, total, title, bodyHtml, btnText, onSubmit) {
  document.getElementById("login").classList.remove("off");
  document.getElementById("shell").classList.remove("on");
  document.getElementById("loginform").style.display = "none";
  const f = document.getElementById("setupform");
  f.style.display = "";
  document.getElementById("setupstep").textContent = `Steg ${step} av ${total}: ${title}`;
  document.getElementById("setupbody").innerHTML = bodyHtml;
  document.getElementById("setuperr").textContent = "";
  document.getElementById("setupok").textContent = "";
  const btn = document.getElementById("setupbtn");
  btn.textContent = btnText;
  btn.disabled = false;
  f.onsubmit = async (e) => {
    e.preventDefault();
    btn.disabled = true;
    document.getElementById("setuperr").textContent = "";
    try { await onSubmit(); } catch (err) { document.getElementById("setuperr").textContent = err.message || String(err); btn.disabled = false; }
  };
  const first = f.querySelector("input"); if (first) first.focus();
}

function hideSetup() {
  document.getElementById("setupform").style.display = "none";
  document.getElementById("loginform").style.display = "";
}

async function postJSON(path, body) {
  const r = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.detail || j.error || r.statusText || `Servern svarade med fel ${r.status}`);
  return j;
}

function setupPassword(total) {
  mountLangSelect("setuplang", true);
  showSetup(1, total, "välj lösenord",
    `<div class="note">Lösenordet skyddar webben och mobilappen. Logga in med det sedan (användarnamn behövs inte).</div>
     <input type="password" id="s_pw" placeholder="Lösenord, minst 8 tecken" autocomplete="new-password" required minlength="8">
     <input type="password" id="s_pw2" placeholder="Samma lösenord igen" autocomplete="new-password" required>`,
    "Spara lösenord", async () => {
      const a = document.getElementById("s_pw").value, b = document.getElementById("s_pw2").value;
      if (a !== b) throw new Error("Lösenorden är inte lika.");
      await postJSON("api/setup/password", { password: a });
      boot();
    });
}

function setupHA(total, prev) {
  showSetup(2, total, "koppla Home Assistant",
    `<div class="note">EnergyWizard läser och styr allt via Home Assistant.</div>
     <input type="text" id="s_url" placeholder="Adress, t.ex. 192.168.1.10 eller http://homeassistant.local:8123" value="${esc(prev || "")}" required>
     <input type="password" id="s_tok" placeholder="Token" required>
     <details class="note"><summary>Var hittar jag token?</summary>
       I Home Assistant: klicka på ditt namn längst ner till vänster, välj fliken <b>Säkerhet</b>,
       scrolla längst ner till <b>Långlivade åtkomsttoken</b> och tryck <b>Skapa token</b>. Kopiera den och klistra in här.
     </details>
     <details class="note"><summary>Vad skickas till utvecklaren?</summary>
       <p style="margin:6px 0">En gång per dygn: vilken utrustning du har (drivrutin, märke och modell), priskälla och land, ungefärliga storlekar, inne-/utetemperatur i hela grader. Vid fel: var i koden + feltyp. Om felsökningsutdrag är på (standard) skickas också ett sanerat loggutdrag utan entiteter/IP. Du kan stänga av utdraget under Inställningar. Felen blir auto-ärenden på GitHub. Aldrig namn, adress eller entitets-id.</p><p style="margin:6px 0">Grundtelemetrin är på i EnergyWizards byggen. Koden är AGPL-3.0.</p></details>`,
    "Testa och spara", async () => {
      const j = await postJSON("api/setup/ha", { url: document.getElementById("s_url").value, token: document.getElementById("s_tok").value });
      document.getElementById("setupok").textContent = j.message || "Kopplat!";
      setTimeout(boot, 900);
    });
}

function showRunningVersion(running, status = "unknown") {
  const badge = document.getElementById("running-version");
  if (!running) { badge.hidden = true; return; }
  const labels = {
    up_to_date: "Du kör senaste versionen",
    update_available: "Ny version tillgänglig",
    unknown: "Versionsstatus okänd",
  };
  const label = `${running} · ${I18N.tr(labels[status] || labels.unknown)}`;
  badge.textContent = /^[0-9a-f]{40}$/.test(running) ? running.slice(0, 7) : running;
  badge.dataset.running = running;
  badge.dataset.status = status;
  badge.title = label;
  badge.setAttribute("aria-label", label);
  badge.hidden = false;
}

async function refreshRunningVersion() {
  if (document.hidden || !document.getElementById("shell").classList.contains("on")) return;
  const badge = document.getElementById("running-version");
  try {
    const version = await api("api/version");
    showRunningVersion(version.running || badge.dataset.running, version.status);
  } catch (_) {
    showRunningVersion(badge.dataset.running);
  }
}

async function boot() {
  const st = await setupStatus();
  const total = st && st.supervisor ? 2 : 3;
  if (st && st.needs_password) { setupPassword(total); return; }
  try {
    const me = await api("api/me");
    if (!me.role) { showLogin(); return; }
    hideSetup();
    PAGES = me.pages;
    moneyCurrency = me.currency || "SEK";
    moneySymbol = me.currency_symbol || "kr";
    if (st && me.role === "owner" && !st.ha_ok && !st.supervisor) { setupHA(total, st.ha_url); return; }
    showShell();
    showRunningVersion(me.version);
    refreshRunningVersion();
    if (me.role === "owner") showSponsorBanner();
    if (st && me.role === "owner" && !st.devices_chosen) { openPage("installningar"); return; }
    // Flottkonto (#265): default_page=installationer — aldrig ägarens översikt.
    // #774: #/ekonomi öppnar den sidan, och webbläsarens bakåtknapp följer med.
    openPage(pageIdFromHash(location.hash) || me.default_page || (me.mode === "fleet" ? "installationer" : "oversikt"));
  } catch (e) { showLogin(); }
}

document.getElementById("loginform").onsubmit = async (e) => {
  e.preventDefault();
  const err = document.getElementById("loginerr");
  err.textContent = "";
  try {
    await api("api/login", { method: "POST", body: JSON.stringify({ user: document.getElementById("user").value, password: document.getElementById("pw").value }) });
    boot();
  } catch (e) { err.textContent = e.message || "Fel användarnamn eller lösenord"; }
};

document.getElementById("logoutbtn").onclick = async () => { await api("api/logout", { method: "POST" }); showLogin(); };

function closeMobileMenu() {
  document.getElementById("sidebar").classList.remove("open");
  document.getElementById("sidebarbackdrop").classList.remove("open");
}
document.getElementById("menubtn").onclick = () => {
  document.getElementById("sidebar").classList.toggle("open");
  document.getElementById("sidebarbackdrop").classList.toggle("open");
};
document.getElementById("sidebarbackdrop").onclick = closeMobileMenu;

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("hashchange", () => {
    if (location.hash === ignoreHash) { ignoreHash = ""; return; }
    const id = pageIdFromHash(location.hash);
    if (!id || !document.getElementById("shell").classList.contains("on")) return;
    openPage(id, { fromHash: true });
  });
}

boot();
setInterval(refreshRunningVersion, 60000);
