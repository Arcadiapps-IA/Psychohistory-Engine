"use strict";

// Texts live in i18n.js: t("key", {vars}), LANG, setLang(), applyStaticTexts().

// ------------------------------------------------------------------ setup

const API = window.PSYCHOHISTORY_API || "/api";
const $ = (id) => document.getElementById(id);
const view = () => $("view");

const state = {
  me: null,          // /api/me
  current: null,     // last opened analysis
  form: { source: "synthetic", model: "cycles" },
  devMode: false,
};

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const locale = () => LOCALE[LANG];
const num = (x, d = 2) => Number(x).toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d });
const int = (x) => Number(x).toLocaleString(locale());
const pct = (x) => `${x >= 0 ? "+" : "−"}${num(Math.abs(x * 100), 1)}%`;
const fmtDate = (iso) => new Date(iso).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" });
const catName = (c) => t(`cat.${c}`);
const yearsLabel = (n) => t("years", { n });

function verdictInfo(v) {
  if (!v) return { cls: "none", text: t("verdict.noBacktest") };
  if (v.startsWith("signal")) return { cls: "ok", text: t("verdict.ok") };
  if (v.startsWith("weak signal")) return { cls: "weak", text: t("verdict.weak") };
  if (v.startsWith("no signal")) return { cls: "none", text: t("verdict.none") };
  if (v.startsWith("warning")) return { cls: "weak", text: t("verdict.warning") };
  return { cls: "none", text: v };
}
const badge = (v) => { const i = verdictInfo(v); return `<span class="badge ${i.cls}">${esc(i.text)}</span>`; };

// Titles of analyses of built-in datasets are rebuilt in the current language
// from their parameters; uploaded files keep their file name.
function titleOf(a) {
  const p = a.params || {};
  if (!p.dataset) return a.title || t("ds.upload");
  const name = t(`ds.${p.dataset}`);
  return p.train_until_year ? t("title.hidden", { name, year: p.train_until_year }) : name;
}

// ------------------------------------------------------------------ auth

let auth = null;

async function token() {
  if (state.devMode || !auth || !auth.currentUser) return null;
  return auth.currentUser.getIdToken();
}

async function api(path, opts = {}) {
  const t0 = await token();
  const headers = { "Accept-Language": LANG, ...(opts.headers || {}) };
  if (t0) headers.Authorization = `Bearer ${t0}`;
  const res = await fetch(API + path, { ...opts, headers });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).detail || msg; } catch (_) { /* keep */ }
    const err = new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
    err.status = res.status;
    throw err;
  }
  return res.json();
}

function showLogin(message = "") {
  $("app").hidden = true;
  $("login").hidden = false;
  $("login-error").textContent = message;
}

async function enterApp() {
  state.me = await api("/me");
  $("login").hidden = true;
  $("app").hidden = false;
  renderMe();
  route();
}

function renderMe() {
  const me = state.me;
  if (!me) return;
  $("me-name").textContent = me.name || me.email;
  const q = me.quota;
  $("me-quota").textContent = q.limit === null ? t("quota.admin") : t("quota.left", q);
  $("me-pic").hidden = !me.picture;
  if (me.picture) $("me-pic").src = me.picture;
  $("nav-users").hidden = !me.is_admin;
  $("logout").hidden = state.devMode;
}

function initLangSwitch() {
  applyStaticTexts();
  for (const b of document.querySelectorAll("[data-lang]")) {
    b.addEventListener("click", () => {
      if (b.dataset.lang === LANG) return;
      setLang(b.dataset.lang);
      renderMe();
      route();
    });
  }
}

function initAuth() {
  if (!window.firebase || !firebase.apps || !firebase.apps.length) {
    // Local development (no Firebase Hosting): backend must run with AUTH_DISABLED=1.
    state.devMode = true;
    enterApp().catch((e) => showLogin(t("login.noServer", { msg: e.message })));
    return;
  }
  auth = firebase.auth();
  $("google-login").addEventListener("click", async () => {
    $("login-error").textContent = "";
    try {
      await auth.signInWithPopup(new firebase.auth.GoogleAuthProvider());
    } catch (e) {
      $("login-error").textContent = e.code === "auth/popup-closed-by-user" ? "" : t("login.failed", { msg: e.message });
    }
  });
  $("logout").addEventListener("click", () => auth.signOut());
  auth.onAuthStateChanged((user) => {
    if (!user) { showLogin(); return; }
    enterApp().catch((e) => showLogin(e.status === 401 || e.status === 403 ? e.message : t("error", { msg: e.message })));
  });
}

// ------------------------------------------------------------------ router

const ROUTES = {
  nuevo: renderNew,
  resultados: renderResults,
  categoria: renderCategory,
  biblioteca: renderLibrary,
  cuantico: renderQuantum,
  usuarios: renderUsers,
};

function route() {
  if (!state.me) return;
  const [name, ...args] = (location.hash.replace(/^#\/?/, "") || "nuevo").split("/");
  const fn = ROUTES[name] || renderNew;
  for (const a of document.querySelectorAll("[data-nav]")) {
    if (a.dataset.nav === (ROUTES[name] ? name === "categoria" ? "resultados" : name : "nuevo")) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  hideTip();
  Promise.resolve(fn(...args.map(decodeURIComponent))).catch((e) => {
    view().innerHTML = `<p class="error">${esc(t("error", { msg: e.message }))}</p>`;
  });
  view().focus({ preventScroll: true });
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);

async function loadAnalysis(id) {
  if (state.current && state.current.id === id) return state.current;
  state.current = await api(`/analyses/${encodeURIComponent(id)}`);
  return state.current;
}

// ------------------------------------------------------------------ 1 · New analysis

function renderNew() {
  const q = state.me.quota;
  const blocked = q.remaining === 0;
  const f = state.form;
  view().innerHTML = `
    <header class="head"><div>
      <h1>${t("new.title")}</h1>
      <p class="muted">${t("new.lead")}</p>
    </div></header>
    ${blocked ? `<p class="notice">${t("quota.used")}</p>` : ""}
    <form id="new-form" class="grid" style="gap:28px">
      <section class="grid" style="gap:14px" aria-labelledby="s1">
        <h2 id="s1" class="section-label">${t("new.data")}</h2>
        <div class="grid g3">
          <button type="button" class="source" data-source="synthetic" aria-pressed="${f.source === "synthetic"}">
            <strong>${t("new.synthetic.title")}</strong>
            <span>${t("new.synthetic.desc")}</span>
            <em>${t("new.synthetic.meta")}</em>
          </button>
          <button type="button" class="source" data-source="wikidata" aria-pressed="${f.source === "wikidata"}">
            <strong>${t("new.wikidata.title")}</strong>
            <span>${t("new.wikidata.desc")}</span>
            <em>${t("new.wikidata.meta")}</em>
          </button>
          <button type="button" class="source" data-source="upload" aria-pressed="${f.source === "upload"}">
            <strong>${t("new.upload.title")}</strong>
            <span>${t("new.upload.desc")}</span>
            <em>${f.file ? esc(f.file.name) : t("new.upload.pick")}</em>
          </button>
        </div>
        <input type="file" id="file" accept=".json,application/json" hidden>
      </section>
      <section class="grid" style="gap:14px" aria-labelledby="s2">
        <h2 id="s2" class="section-label">${t("new.params")}</h2>
        <div class="card grid g3" style="display:grid">
          <label class="field">${t("new.horizon")}
            <input type="number" id="horizon" min="1" max="200" value="${f.horizon || 30}">
            <small>${t("new.horizon.hint")}</small>
          </label>
          <label class="field">${t("new.bin")}
            <select id="bin">${[1, 5, 10].map((b) => `<option value="${b}" ${(f.bin || (f.source === "wikidata" ? 5 : 1)) === b ? "selected" : ""}>${yearsLabel(b)}</option>`).join("")}</select>
            <small>${t("new.bin.hint")}</small>
          </label>
          <label class="field">${t("new.until")}
            <input type="number" id="until" placeholder="${esc(t("new.until.placeholder"))}" value="${f.until ?? 1950}">
            <small>${t("new.until.hint")}</small>
          </label>
        </div>
      </section>
      <section class="grid" style="gap:14px" aria-labelledby="s3">
        <h2 id="s3" class="section-label">${t("new.engine")}</h2>
        <div class="pills" role="group" aria-label="${esc(t("new.engine.label"))}">
          <button type="button" class="pill" data-model="cycles" aria-pressed="${f.model === "cycles"}">${t("new.engine.classic")}</button>
          <button type="button" class="pill" data-model="quantum" aria-pressed="${f.model === "quantum"}">${t("new.engine.quantum")}</button>
          <button type="button" class="pill" disabled aria-pressed="false">${t("new.engine.ibm")}</button>
        </div>
        <p class="hint">${t("new.engine.hint")}</p>
      </section>
      <div class="actions">
        <button type="submit" id="run" class="btn btn-primary btn-lg" ${blocked ? "disabled" : ""}>${t("new.run")}</button>
        <span id="status" class="hint" role="status">${q.limit === null ? "" : t("quota.status", q)}</span>
      </div>
    </form>`;

  const save = () => {
    f.horizon = +$("horizon").value || 30;
    f.bin = +$("bin").value;
    f.until = $("until").value === "" ? "" : +$("until").value;
  };
  for (const b of view().querySelectorAll("[data-source]")) {
    b.addEventListener("click", () => {
      save();
      f.source = b.dataset.source;
      if (f.source === "wikidata" && f.bin === 1) f.bin = 5;
      if (f.source === "upload") $("file").click();
      renderNew();
    });
  }
  $("file").addEventListener("change", () => { save(); f.file = $("file").files[0]; renderNew(); });
  for (const b of view().querySelectorAll("[data-model]")) {
    b.addEventListener("click", () => { save(); f.model = b.dataset.model; renderNew(); });
  }
  $("new-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    save();
    const body = { horizon_years: f.horizon, bin_years: f.bin, model: f.model };
    if (f.until !== "") body.train_until_year = f.until;
    if (f.source === "upload") {
      if (!f.file) { $("status").textContent = t("new.needFile"); return; }
      try {
        const data = JSON.parse(await f.file.text());
        body.events = Array.isArray(data) ? data : data.events;
      } catch (_) { $("status").textContent = t("new.badJson"); return; }
      body.title = f.file.name;
    } else {
      body.dataset = f.source;
    }
    $("run").disabled = true;
    $("status").textContent = f.source === "wikidata" ? t("new.runningWikidata") : t("new.running");
    try {
      const a = await api("/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      state.current = a;
      state.me = await api("/me");
      renderMe();
      location.hash = `#/resultados/${a.id}`;
    } catch (e) {
      $("status").textContent = t("error", { msg: e.message });
      $("run").disabled = false;
    }
  });
}

// ------------------------------------------------------------------ 2 · Results

async function renderResults(id) {
  if (!id) {
    if (state.current) { location.replace(`#/resultados/${state.current.id}`); return; }
    const items = await api("/analyses?limit=1");
    if (items.length) { location.replace(`#/resultados/${items[0].id}`); return; }
    view().innerHTML = `<h1>${t("res.title")}</h1><p class="empty">${t("res.empty")}</p>`;
    return;
  }
  view().innerHTML = `<p class="hint">${t("loading")}</p>`;
  const a = await loadAnalysis(id);
  const r = a.result, bt = r.backtest || {}, fc = r.forecast;
  const p = a.params || {};
  const meta = [
    t("events", { n: int(r.ingested) }),
    t("res.meta.span", { from: fc.history_start_year, to: fc.forecast_start_year - 1 }),
    t("res.meta.horizon", { n: p.horizon_years }),
    t("res.meta.bins", { n: fc.bin_years }),
    p.model === "quantum" ? t("res.meta.quantum") : t("res.meta.classic"),
  ].join(" · ");

  const hasBt = !bt.error && bt.skill;
  const skillCat = hasBt ? Object.entries(bt.skill_by_category) : [];
  const maxAbs = Math.max(0.05, ...skillCat.map(([, s]) => Math.abs(s)));

  view().innerHTML = `
    <header class="head">
      <div>
        <a href="#/biblioteca">${t("back.library")}</a>
        <h1>${esc(titleOf(a))}</h1>
        <p class="muted">${esc(meta)}</p>
      </div>
      <div class="actions">
        <button type="button" class="btn" id="csv">${t("res.csv")}</button>
        <button type="button" class="btn" id="copy">${t("res.copy")}</button>
      </div>
    </header>
    <div class="grid g3">
      <section class="card">
        <span class="tile-label">${t("res.skill")}</span>
        <span class="tile-value">${hasBt ? pct(bt.skill.cycles) : "–"}</span>
        ${hasBt ? badge(bt.verdict) : ""}
        <p class="hint">${hasBt ? verdictText(bt) : esc(t("res.noBacktest", { msg: bt.error || "" }))}</p>
      </section>
      <section class="card span2">
        <h2>${t("res.byCat")}</h2>
        <p class="hint">${t("res.byCat.hint")}</p>
        ${skillCat.map(([cat, s]) => `
          <a class="bar-row" href="#/categoria/${a.id}/${cat}" style="color:inherit;text-decoration:none" data-tip="${esc(catName(cat))}: ${pct(s)}">
            <span>${esc(catName(cat))}</span>
            <span class="bar-track"><span class="bar-zero"></span><span class="bar ${s >= 0 ? "pos" : "neg"}" style="width:${(Math.abs(s) / maxAbs) * 50}%"></span></span>
            <span class="bar-val">${pct(s)}</span>
          </a>`).join("") || `<p class="empty">${t("res.noBtData")}</p>`}
      </section>
    </div>
    <section class="card">
      <h2>${t("res.cycles")}</h2>
      ${cyclesTable(fc.cycles, a.id)}
    </section>
    <section class="card">
      <div class="head" style="align-items:baseline"><h2>${t("res.series")}</h2>${legend(Array.isArray(fc.actual))}</div>
      <div class="multiples" id="multiples"></div>
      <p class="hint">${t("res.series.hint")}</p>
    </section>
    <section class="card">
      <h2>${t("res.models")}</h2>
      ${hasBt ? `<p class="hint">${t("res.models.hint", { cutoffs: bt.cutoff_years.join(", "), n: bt.horizon_years })}</p>
      ${modelsTable(bt)}` : `<p class="empty">${t("res.noBt")}</p>`}
    </section>`;

  for (const el of view().querySelectorAll("[data-tip]")) {
    el.addEventListener("mousemove", (e) => showTip(e, esc(el.dataset.tip)));
    el.addEventListener("mouseleave", hideTip);
  }
  const showBins = Math.min(fc.history.length, Math.max(60, fc.forecast.length * 4));
  fc.categories.forEach((cat, j) => {
    const el = document.createElement("a");
    el.className = "panel chart";
    el.href = `#/categoria/${a.id}/${cat}`;
    el.innerHTML = `<strong>${esc(catName(cat))}</strong>`;
    el.appendChild(lineChart(seriesFor(fc, j, showBins), { w: 360, h: 130, split: fc.forecast_start_year }));
    $("multiples").appendChild(el);
  });
  $("csv").addEventListener("click", () => downloadCsv(a));
  $("copy").addEventListener("click", async () => {
    await navigator.clipboard.writeText(location.href);
    $("copy").textContent = t("res.copied");
  });
}

function verdictText(bt) {
  const qv = bt.skill.quantum;
  const q = qv === undefined ? "" : t("res.v.quantum", { pct: pct(qv) });
  if (bt.leakage > 0.05) return t("res.v.leak");
  if (bt.verdict.startsWith("no signal")) return t("res.v.none", { q });
  return t("res.v.ok", { pct: pct(bt.skill.shuffled), q });
}

function cyclesTable(cycles, id) {
  if (!cycles.length) return `<p class="empty">${t("cyc.none")}</p>`;
  return `<div class="scroll"><table><thead><tr><th>${t("cyc.cat")}</th><th class="num">${t("cyc.period")}</th><th class="num">${t("cyc.amp")}</th><th class="num">${t("cyc.var")}</th></tr></thead><tbody>${
    cycles.map((c) => `<tr><td><a href="#/categoria/${id}/${c.category}">${esc(catName(c.category))}</a></td>
      <td class="num">${t("yearsShort", { n: num(c.period_years, 1) })}</td><td class="num">${t("eventsPm", { n: num(c.amplitude) })}</td>
      <td class="num">${Math.round(c.variance_explained * 100)}%</td></tr>`).join("")}</tbody></table></div>`;
}

function modelsTable(bt) {
  return `<div class="scroll"><table><thead><tr><th>${t("mt.model")}</th><th class="num">${t("mt.mae")}</th><th class="num">${t("mt.skill")}</th></tr></thead><tbody>${
    Object.keys(bt.mae).map((m) => `<tr class="${m === "cycles" ? "strong" : ""}"><td>${esc(t(`model.${m}`))}</td>
      <td class="num">${num(bt.mae[m], 3)}</td><td class="num">${pct(bt.skill[m])}</td></tr>`).join("")}</tbody></table></div>`;
}

function legend(hasActual, band = false) {
  return `<div class="legend">
    <span style="--c:var(--series-1)">${t("lg.history")}</span>
    ${hasActual ? `<span style="--c:var(--series-3)">${t("lg.actual")}</span>` : ""}
    <span class="dashed" style="--c:var(--series-2)">${t("lg.forecast")}</span>
    ${band ? `<span class="band" style="--c:var(--series-2)">${t("lg.band")}</span>` : ""}
  </div>`;
}

function seriesFor(fc, j, showBins) {
  const yearOf = (i) => fc.history_start_year + i * fc.bin_years;
  const start = Math.max(0, fc.history.length - showBins);
  const f0 = fc.forecast_start_year;
  const out = [{ key: t("lg.history"), color: "--series-1", pts: [] }];
  for (let i = start; i < fc.history.length; i++) out[0].pts.push([yearOf(i), fc.history[i][j]]);
  if (Array.isArray(fc.actual)) out.push({ key: t("lg.actual"), color: "--series-3", pts: fc.actual.map((row, k) => [f0 + k * fc.bin_years, row[j]]) });
  out.push({ key: t("lg.forecast"), color: "--series-2", dashed: true, pts: fc.forecast.map((row, k) => [f0 + k * fc.bin_years, row[j]]) });
  return out;
}

function downloadCsv(a) {
  const fc = a.result.forecast;
  const csvCell = (s) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const rows = [[t("csv.year"), t("csv.type"), ...fc.categories]];
  fc.history.forEach((r, i) => rows.push([fc.history_start_year + i * fc.bin_years, t("lg.history"), ...r]));
  fc.forecast.forEach((r, i) => rows.push([fc.forecast_start_year + i * fc.bin_years, t("lg.forecast"), ...r.map((v) => v.toFixed(3))]));
  (fc.actual || []).forEach((r, i) => rows.push([fc.forecast_start_year + i * fc.bin_years, t("lg.actual"), ...r]));
  const blob = new Blob([rows.map((r) => r.map((c) => csvCell(String(c))).join(",")).join("\n")], { type: "text/csv" });
  const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `psychohistory-${a.id}.csv` });
  link.click();
  URL.revokeObjectURL(link.href);
}

// ------------------------------------------------------------------ 3 · Category detail

async function renderCategory(id, cat) {
  const a = await loadAnalysis(id);
  const r = a.result, bt = r.backtest || {}, fc = r.forecast;
  const j = fc.categories.indexOf(cat);
  if (j < 0) throw new Error(t("cat.unknown"));
  const cycles = fc.cycles.filter((c) => c.category === cat);
  const skill = bt.skill_by_category ? bt.skill_by_category[cat] : null;
  const main = cycles[0];
  const peak = peakInForecast(fc, j);
  const series = seriesFor(fc, j, Math.min(fc.history.length, Math.max(150, fc.forecast.length * 5)));
  const histVals = fc.history.map((row) => row[j]);
  const meanRate = histVals.reduce((s, v) => s + v, 0) / Math.max(1, histVals.length);

  view().innerHTML = `
    <header class="head"><div>
      <a href="#/resultados/${a.id}">${t("back.results")}</a>
      <h1>${esc(catName(cat))}</h1>
      <p class="muted">${esc(t(`catDesc.${cat}`))} · ${t("cat.perBin", { n: fc.bin_years })}</p>
    </div></header>
    <div class="grid g4">
      <div class="card"><span class="tile-label">${t("cat.skill")}</span><span class="stat-value">${skill === null || skill === undefined ? "–" : pct(skill)}</span></div>
      <div class="card"><span class="tile-label">${t("cat.cycle")}</span><span class="stat-value">${main ? t("yearsShort", { n: num(main.period_years, 0) }) : t("cat.cycle.none")}</span></div>
      <div class="card"><span class="tile-label">${t("cat.var")}</span><span class="stat-value">${main ? `${Math.round(main.variance_explained * 100)}%` : "–"}</span></div>
      <div class="card"><span class="tile-label">${t("cat.peak")}</span><span class="stat-value">${peak}</span></div>
    </div>
    <section class="card chart">
      <div class="head" style="align-items:baseline"><h2>${t("cat.chart")}</h2>${legend(Array.isArray(fc.actual), true)}</div>
      <div id="big"></div>
    </section>
    <div class="grid g2">
      <section class="card">
        <h2>${t("cat.why")}</h2>
        <p style="margin:0;font-size:14px">${t("cat.why.lead", { year: fc.forecast_start_year })}</p>
        <ul class="plain">
          <li>${t("cat.why.level", { n: num(meanRate, 1) })}</li>
          ${cycles.map((c) => `<li>${t("cat.why.cycle", { period: num(c.period_years, 1), amp: num(c.amplitude), var: Math.round(c.variance_explained * 100) })}</li>`).join("") || `<li>${t("cat.why.noCycle")}</li>`}
        </ul>
        <p class="hint">${t("cat.why.rule")}</p>
      </section>
      <section class="card">
        <h2>${t("cat.source")}</h2>
        ${sourceBlock(r.source)}
      </section>
    </div>`;
  const band = bandFor(fc, j, bt);
  $("big").appendChild(lineChart(series, { w: 1000, h: 300, split: fc.forecast_start_year, band, label: t("cat.chart.split", { year: fc.forecast_start_year }) }));
}

function peakInForecast(fc, j) {
  // Year with the most events in the forecast window (flat forecast: no peak).
  const vals = fc.forecast.map((row) => row[j]);
  if (!vals.length || Math.max(...vals) - Math.min(...vals) < 0.05) return t("cat.peak.none");
  const k = vals.indexOf(Math.max(...vals));
  return String(fc.forecast_start_year + k * fc.bin_years);
}

function bandFor(fc, j, bt) {
  const cat = fc.categories[j];
  const err = bt.mae_by_category ? bt.mae_by_category[cat] : undefined;
  if (err === undefined) return null;
  return fc.forecast.map((row, k) => [fc.forecast_start_year + k * fc.bin_years, Math.max(0, row[j] - err), row[j] + err]);
}

// "Q198 (MILITARY)" -> "Q198 · war (Military)"
function wikidataClassLabel(k) {
  const m = /^(Q\d+)\s*\((\w+)\)$/.exec(k);
  if (!m) return k;
  const name = t(`wd.${m[1]}`);
  return `${m[1]} · ${name === `wd.${m[1]}` ? "" : name} (${catName(m[2])})`;
}

function sourceBlock(src) {
  if (!src) return `<p class="empty">${t("src.none")}</p>`;
  if (src.source === "wikidata") {
    const rows = Object.entries(src.rows_by_class || {}).map(([k, n]) => `<tr><td>${esc(wikidataClassLabel(k))}</td><td class="num">${int(n)}</td></tr>`).join("");
    return `<p class="hint">${esc(t("src.wikidata", { date: fmtDate(src.fetched_at) }))}${src.failed_classes?.length ? esc(t("src.failed", { list: src.failed_classes.join(", ") })) : ""}</p>
      <div class="scroll"><table><thead><tr><th>${t("src.class")}</th><th class="num">${t("src.rows")}</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }
  if (src.source === "synthetic") return `<p style="margin:0;font-size:14px">${t("src.synthetic")}</p>`;
  return `<p style="margin:0;font-size:14px">${t("src.upload")}</p>`;
}

// ------------------------------------------------------------------ 4 · Library

async function renderLibrary() {
  view().innerHTML = `
    <header class="head">
      <div><h1>${t("lib.title")}</h1><p class="muted">${state.me.is_admin ? t("lib.lead.admin") : t("lib.lead")}</p></div>
      ${state.me.quota.remaining === 0 ? "" : `<a class="btn btn-primary" href="#/nuevo">${t("nav.new")}</a>`}
    </header>
    <div class="actions">
      <label class="field" style="flex:1 1 280px">${t("lib.search")}<input type="search" id="q" placeholder="${esc(t("lib.search.placeholder"))}"></label>
      <label class="field">${t("lib.source")}<select id="fs"><option value="">${t("lib.all.f")}</option><option value="synthetic">${t("source.synthetic")}</option><option value="wikidata">${t("source.wikidata")}</option><option value="upload">${t("lib.uploads")}</option></select></label>
      <label class="field">${t("lib.verdict")}<select id="fv"><option value="">${t("lib.all.m")}</option><option value="ok">${t("verdict.ok")}</option><option value="weak">${t("verdict.weak")}</option><option value="none">${t("verdict.none")}</option></select></label>
    </div>
    <section class="card" style="padding:8px 12px"><div class="scroll" id="lib"><p class="hint">${t("loading")}</p></div></section>`;
  const items = await api("/analyses?limit=100");
  const draw = () => {
    const q = $("q").value.toLowerCase(), fs = $("fs").value, fv = $("fv").value;
    const rows = items.filter((a) => (!q || `${titleOf(a)} ${a.title} ${a.source} ${t(`source.${a.source}`)} ${a.owner_email}`.toLowerCase().includes(q))
      && (!fs || a.source === fs) && (!fv || verdictInfo(a.verdict).cls === fv));
    $("lib").innerHTML = rows.length ? `<table><thead><tr><th>${t("lib.analysis")}</th><th>${t("lib.source")}</th>${state.me.is_admin ? `<th>${t("lib.user")}</th>` : ""}<th>${t("lib.date")}</th><th class="num">${t("lib.events")}</th><th>${t("lib.verdict")}</th></tr></thead><tbody>${
      rows.map((a) => `<tr><td><a href="#/resultados/${a.id}">${esc(titleOf(a))}</a></td><td>${esc(a.source ? t(`source.${a.source}`) : "–")}</td>
        ${state.me.is_admin ? `<td>${esc(a.owner_email || "–")}</td>` : ""}
        <td style="white-space:nowrap">${fmtDate(a.created_at)}</td><td class="num">${int(a.ingested || 0)}</td><td>${badge(a.verdict)}</td></tr>`).join("")
    }</tbody></table>` : `<p class="empty" style="padding:12px">${items.length ? t("lib.noMatch") : t("lib.empty")}</p>`;
  };
  for (const id of ["q", "fs", "fv"]) $(id).addEventListener("input", draw);
  draw();
}

// ------------------------------------------------------------------ 5 · Quantum lab

async function renderQuantum() {
  let a = state.current;
  if (!a) {
    const items = await api("/analyses?limit=1");
    if (items.length) a = await loadAnalysis(items[0].id);
  }
  const bt = a?.result?.backtest;
  const duel = bt && bt.mae && bt.mae.quantum !== undefined;
  const vsClassic = duel ? 1 - bt.mae.quantum / bt.mae.cycles : null;
  view().innerHTML = `
    <header class="head"><div>
      <h1>${t("q.title")}</h1>
      <p class="muted">${t("q.lead")}</p>
    </div></header>
    <div class="grid g3">
      <section class="card">
        <h2>${t("q.ibm")}</h2>
        <span class="badge none">${t("q.ibm.off")}</span>
        <p class="hint">${t("q.ibm.hint")}</p>
      </section>
      <section class="card">
        <h2>${t("q.where")}</h2>
        <p style="margin:0;font-size:14px">${t("q.where.text")}</p>
        <p class="hint">${t("q.where.hint")}</p>
      </section>
      <section class="card">
        <h2>${t("q.circuit")}</h2>
        <dl class="facts">
          <dt>${t("q.qubits")}</dt><dd>${t("q.qubits.v")}</dd>
          <dt>${t("q.layers")}</dt><dd>${t("q.layers.v")}</dd>
          <dt>${t("q.kernel")}</dt><dd>${t("q.kernel.v")}</dd>
          <dt>${t("q.model")}</dt><dd>${t("q.model.v")}</dd>
        </dl>
      </section>
    </div>
    <section class="card">
      <div class="head" style="align-items:baseline"><h2>${t("q.duel")}</h2>
        ${a ? `<a href="#/resultados/${a.id}">${esc(titleOf(a))}</a>` : ""}</div>
      ${duel ? `<div class="scroll"><table><thead><tr><th>${t("mt.model")}</th><th>${t("q.th.where")}</th><th class="num">${t("mt.mae")}</th><th class="num">${t("q.th.vsRef")}</th><th class="num">${t("q.th.vsClassic")}</th></tr></thead><tbody>
        <tr><td>${t("model.mean")}</td><td>CPU</td><td class="num">${num(bt.mae.mean, 3)}</td><td class="num">${pct(bt.skill.mean)}</td><td class="num">—</td></tr>
        <tr class="strong"><td>${t("model.cycles")}</td><td>CPU</td><td class="num">${num(bt.mae.cycles, 3)}</td><td class="num">${pct(bt.skill.cycles)}</td><td class="num">${pct(0)}</td></tr>
        <tr><td>${t("q.row.quantum")}</td><td>${t("q.sim")}</td><td class="num">${num(bt.mae.quantum, 3)}</td><td class="num">${pct(bt.skill.quantum)}</td><td class="num">${pct(vsClassic)}</td></tr>
        <tr><td>${t("q.row.quantum")}</td><td>IBM Quantum</td><td class="num">—</td><td class="num">—</td><td class="num">—</td></tr>
      </tbody></table></div>
      <p class="hint">${vsClassic >= 0 ? t("q.win") : t("q.lose")}${t("q.same")}</p>`
      : `<p class="empty">${a ? t("q.old") : t("q.none")}</p>`}
    </section>
    <section class="card">
      <h2>${t("q.jobs")}</h2>
      <p class="empty">${t("q.jobs.none")}</p>
    </section>`;
}

// ------------------------------------------------------------------ Users (admin)

async function renderUsers() {
  if (!state.me.is_admin) { location.replace("#/nuevo"); return; }
  view().innerHTML = `<header class="head"><div><h1>${t("u.title")}</h1><p class="muted">${t("u.lead")}</p></div></header>
    <section class="card" style="padding:8px 12px"><div class="scroll" id="users"><p class="hint">${t("loading")}</p></div></section>`;
  const users = await api("/admin/users");
  $("users").innerHTML = users.length ? `<table><thead><tr><th>${t("u.user")}</th><th>${t("u.email")}</th><th>${t("u.first")}</th><th>${t("u.last")}</th><th class="num">${t("u.visits")}</th><th class="num">${t("u.analyses")}</th></tr></thead><tbody>${
    users.map((u) => `<tr><td>${esc(u.name || "–")}</td><td>${esc(u.email)}</td><td style="white-space:nowrap">${fmtDate(u.first_seen)}</td>
      <td style="white-space:nowrap">${fmtDate(u.last_seen)}</td><td class="num">${int(u.visits)}</td><td class="num">${int(u.analyses)}</td></tr>`).join("")
  }</tbody></table>` : `<p class="empty" style="padding:12px">${t("u.empty")}</p>`;
}

// ------------------------------------------------------------------ charts

function cssVar(name) {
  return getComputedStyle(document.querySelector(".viz-root")).getPropertyValue(name).trim();
}

function lineChart(series, { w, h, split, band = null, label = null }) {
  const m = { l: 30, r: 8, t: 16, b: 20 };
  const all = series.flatMap((s) => s.pts).concat(band ? band.map((b) => [b[0], b[2]]) : []);
  const x0 = Math.min(...all.map((p) => p[0])), x1 = Math.max(...all.map((p) => p[0]));
  const yMax = Math.max(1, ...all.map((p) => p[1])) * 1.1;
  const X = (x) => m.l + ((x - x0) / Math.max(1, x1 - x0)) * (w - m.l - m.r);
  const Y = (y) => h - m.b - (y / yMax) * (h - m.t - m.b);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", series.map((s) => s.key).join(", "));
  const ticks = [0, yMax / 2, yMax].map((v) => Math.round(v));
  let html = ticks.map((t) => `<line class="gridline" x1="${m.l}" x2="${w - m.r}" y1="${Y(t)}" y2="${Y(t)}"/><text class="axis" x="${m.l - 4}" y="${Y(t) + 3}" text-anchor="end">${t}</text>`).join("");
  html += `<text class="axis" x="${m.l}" y="${h - 4}">${x0}</text><text class="axis" x="${w - m.r}" y="${h - 4}" text-anchor="end">${x1}</text>`;
  if (split >= x0 && split <= x1) {
    html += `<text class="axis" x="${X(split)}" y="${h - 4}" text-anchor="middle">${split}</text><line class="divider" x1="${X(split)}" x2="${X(split)}" y1="${m.t}" y2="${h - m.b}"/>`;
    if (label) html += `<text class="axis" x="${X(split) + 6}" y="${m.t + 2}">${esc(label)}</text>`;
  }
  if (band) {
    const top = band.map((b) => `${X(b[0]).toFixed(1)},${Y(b[2]).toFixed(1)}`);
    const bot = band.slice().reverse().map((b) => `${X(b[0]).toFixed(1)},${Y(b[1]).toFixed(1)}`);
    html += `<path d="M${top.join("L")}L${bot.join("L")}Z" fill="var(--series-2)" opacity="0.15"/>`;
  }
  for (const s of series) {
    const d = s.pts.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join("");
    html += `<path d="${d}" fill="none" stroke="var(${s.color})" stroke-width="${s.dashed ? 2.5 : 1.5}" stroke-linejoin="round" ${s.dashed ? 'stroke-dasharray="6 3"' : ""}/>`;
  }
  html += `<line class="cross" y1="${m.t}" y2="${h - m.b}" visibility="hidden"/><rect x="${m.l}" y="0" width="${w - m.l - m.r}" height="${h}" fill="transparent"/>`;
  svg.innerHTML = html;

  const cross = svg.querySelector(".cross");
  const hit = svg.querySelector("rect");
  hit.addEventListener("mousemove", (e) => {
    const box = svg.getBoundingClientRect();
    const xv = x0 + ((e.clientX - box.left) / box.width * w - m.l) / (w - m.l - m.r) * (x1 - x0);
    let snapped = null;
    const rows = [];
    for (const s of series) {
      const p = s.pts.reduce((best, q) => (!best || Math.abs(q[0] - xv) < Math.abs(best[0] - xv) ? q : best), null);
      if (p && Math.abs(p[0] - xv) <= Math.max(1, (x1 - x0) / 60)) {
        snapped = p[0];
        rows.push(`<i style="background:${cssVar(s.color)}"></i>${esc(s.key)}: ${num(p[1])}`);
      }
    }
    if (snapped === null) { hideTip(); cross.setAttribute("visibility", "hidden"); return; }
    cross.setAttribute("x1", X(snapped)); cross.setAttribute("x2", X(snapped));
    cross.setAttribute("visibility", "visible");
    showTip(e, `<b>${snapped}</b><br>${rows.join("<br>")}`);
  });
  hit.addEventListener("mouseleave", () => { hideTip(); cross.setAttribute("visibility", "hidden"); });
  return svg;
}

function showTip(e, html) {
  const t = $("tooltip");
  t.innerHTML = html;
  t.hidden = false;
  t.style.left = `${Math.min(e.clientX + 12, window.innerWidth - t.offsetWidth - 8)}px`;
  t.style.top = `${e.clientY + 12}px`;
}
function hideTip() { $("tooltip").hidden = true; }

initLangSwitch();
initAuth();
