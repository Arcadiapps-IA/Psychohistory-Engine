"use strict";

// ------------------------------------------------------------------ setup

const API = window.PSYCHOHISTORY_API || "/api";
const $ = (id) => document.getElementById(id);
const view = () => $("view");

const CAT_ES = {
  POLITICAL: "Política", ECONOMIC: "Economía", SOCIAL: "Sociedad",
  MILITARY: "Militar", CULTURAL: "Cultura", NATURAL: "Naturaleza",
};
const CAT_DESC = {
  POLITICAL: "Revoluciones, golpes de Estado y tratados",
  ECONOMIC: "Crisis económicas y financieras, hambrunas",
  SOCIAL: "Revueltas, manifestaciones y huelgas",
  MILITARY: "Guerras, batallas y asedios",
  CULTURAL: "Eventos culturales",
  NATURAL: "Terremotos, desastres naturales y epidemias",
};
const MODEL_ES = {
  mean: "Media histórica (referencia)",
  recent: "Media reciente (referencia)",
  trend: "Tendencia lineal",
  cycles: "Ciclos + tendencia (clásico)",
  quantum: "Kernel cuántico + tendencia (simulador)",
  shuffled: "Control desordenado",
};
const SOURCE_ES = { synthetic: "Sintético", wikidata: "Wikidata", upload: "Subido" };

const state = {
  me: null,          // /api/me
  datasets: [],
  current: null,     // last opened analysis
  form: { source: "synthetic", model: "cycles" },
  devMode: false,
};

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(1).replace(".", ",")}%`;
const num = (x, d = 2) => Number(x).toFixed(d).replace(".", ",");
const fmtDate = (iso) => new Date(iso).toLocaleString("es-ES", { dateStyle: "medium", timeStyle: "short" });

function verdictInfo(v) {
  if (!v) return { cls: "none", text: "Sin backtest" };
  if (v.startsWith("signal")) return { cls: "ok", text: "Hay señal" };
  if (v.startsWith("weak signal")) return { cls: "weak", text: "Señal débil" };
  if (v.startsWith("no signal")) return { cls: "none", text: "Sin señal" };
  if (v.startsWith("warning")) return { cls: "weak", text: "Evaluación no fiable" };
  return { cls: "none", text: v };
}
const badge = (v, extra = "") => { const i = verdictInfo(v); return `<span class="badge ${i.cls}">${esc(i.text)}${extra}</span>`; };

// ------------------------------------------------------------------ auth

let auth = null;

async function token() {
  if (state.devMode || !auth || !auth.currentUser) return null;
  return auth.currentUser.getIdToken();
}

async function api(path, opts = {}) {
  const t = await token();
  const headers = { ...(opts.headers || {}) };
  if (t) headers.Authorization = `Bearer ${t}`;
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
  if (!state.datasets.length) state.datasets = await api("/datasets");
  route();
}

function renderMe() {
  const me = state.me;
  $("me-name").textContent = me.name || me.email;
  const q = me.quota;
  $("me-quota").textContent = q.limit === null ? "Administrador · sin límite"
    : `${q.remaining} de ${q.limit} análisis gratuito${q.limit === 1 ? "" : "s"} disponible${q.remaining === 1 ? "" : "s"}`;
  $("me-pic").hidden = !me.picture;
  if (me.picture) $("me-pic").src = me.picture;
  $("nav-users").hidden = !me.is_admin;
  $("logout").hidden = state.devMode;
}

function initAuth() {
  if (!window.firebase || !firebase.apps || !firebase.apps.length) {
    // Local development (no Firebase Hosting): backend must run with AUTH_DISABLED=1.
    state.devMode = true;
    enterApp().catch((e) => showLogin(`No se pudo conectar con el servidor: ${e.message}`));
    return;
  }
  auth = firebase.auth();
  $("google-login").addEventListener("click", async () => {
    $("login-error").textContent = "";
    try {
      await auth.signInWithPopup(new firebase.auth.GoogleAuthProvider());
    } catch (e) {
      $("login-error").textContent = e.code === "auth/popup-closed-by-user" ? "" : `No se pudo iniciar sesión: ${e.message}`;
    }
  });
  $("logout").addEventListener("click", () => auth.signOut());
  auth.onAuthStateChanged((user) => {
    if (!user) { showLogin(); return; }
    enterApp().catch((e) => showLogin(e.status === 401 || e.status === 403 ? e.message : `Error: ${e.message}`));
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
    view().innerHTML = `<p class="error">Error: ${esc(e.message)}</p>`;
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

// ------------------------------------------------------------------ 1 · Nuevo análisis

function renderNew() {
  const q = state.me.quota;
  const blocked = q.remaining === 0;
  const f = state.form;
  const ds = Object.fromEntries(state.datasets.map((d) => [d.id, d]));
  view().innerHTML = `
    <header class="head"><div>
      <h1>Nuevo análisis</h1>
      <p class="muted">Elige unos datos, el horizonte y desde qué año ocultar la historia. El motor busca ciclos y tendencias, predice y comprueba si acierta mejor que una referencia simple.</p>
    </div></header>
    ${blocked ? `<p class="notice">Ya has usado tu análisis gratuito. Puedes seguir consultando tus resultados en la <a href="#/biblioteca">Biblioteca</a>.</p>` : ""}
    <form id="new-form" class="grid" style="gap:28px">
      <section class="grid" style="gap:14px" aria-labelledby="s1">
        <h2 id="s1" class="section-label">1 · Datos</h2>
        <div class="grid g3">
          <button type="button" class="source" data-source="synthetic" aria-pressed="${f.source === "synthetic"}">
            <strong>Sintético de prueba</strong>
            <span>${esc(ds.synthetic?.description || "")}</span>
            <em>5.347 eventos · 1500–2000</em>
          </button>
          <button type="button" class="source" data-source="wikidata" aria-pressed="${f.source === "wikidata"}">
            <strong>Wikidata, eventos reales</strong>
            <span>Guerras, revoluciones, tratados, crisis, hambrunas, terremotos y epidemias, con fecha y país.</span>
            <em>1500–2020 · la primera carga tarda 1–2 min</em>
          </button>
          <button type="button" class="source" data-source="upload" aria-pressed="${f.source === "upload"}">
            <strong>Subir mis eventos</strong>
            <span>Archivo JSON: una lista de eventos con <code>date</code>, <code>description</code> y <code>category</code>.</span>
            <em>${f.file ? esc(f.file.name) : "Elige un archivo"}</em>
          </button>
        </div>
        <input type="file" id="file" accept=".json,application/json" hidden>
      </section>
      <section class="grid" style="gap:14px" aria-labelledby="s2">
        <h2 id="s2" class="section-label">2 · Parámetros</h2>
        <div class="card grid g3" style="display:grid">
          <label class="field">Horizonte de predicción (años)
            <input type="number" id="horizon" min="1" max="200" value="${f.horizon || 30}">
            <small>Cuántos años hacia delante.</small>
          </label>
          <label class="field">Agrupar por
            <select id="bin">${[1, 5, 10].map((b) => `<option value="${b}" ${(f.bin || (f.source === "wikidata" ? 5 : 1)) === b ? "selected" : ""}>${b} año${b > 1 ? "s" : ""}</option>`).join("")}</select>
            <small>Con datos reales, 5 años suaviza el ruido.</small>
          </label>
          <label class="field">Ocultar la historia después de
            <input type="number" id="until" placeholder="Opcional, p. ej. 1950" value="${f.until ?? 1950}">
            <small>Para ver la predicción frente a lo que pasó. Déjalo vacío para predecir el futuro.</small>
          </label>
        </div>
      </section>
      <section class="grid" style="gap:14px" aria-labelledby="s3">
        <h2 id="s3" class="section-label">3 · Motor</h2>
        <div class="pills" role="group" aria-label="Motor de cálculo">
          <button type="button" class="pill" data-model="cycles" aria-pressed="${f.model === "cycles"}">Clásico</button>
          <button type="button" class="pill" data-model="quantum" aria-pressed="${f.model === "quantum"}">Simulador cuántico</button>
          <button type="button" class="pill" disabled aria-pressed="false">IBM Quantum (próximamente)</button>
        </div>
        <p class="hint">Todos los modelos compiten en el mismo backtest. El motor elegido es el que dibuja el pronóstico.</p>
      </section>
      <div class="actions">
        <button type="submit" id="run" class="btn btn-primary btn-lg" ${blocked ? "disabled" : ""}>Analizar</button>
        <span id="status" class="hint" role="status">${q.limit === null ? "" : `Te queda${q.remaining === 1 ? "" : "n"} ${q.remaining} análisis.`}</span>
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
      if (!f.file) { $("status").textContent = "Elige un archivo JSON."; return; }
      try {
        const data = JSON.parse(await f.file.text());
        body.events = Array.isArray(data) ? data : data.events;
      } catch (_) { $("status").textContent = "El archivo no es un JSON válido."; return; }
      body.title = f.file.name;
    } else {
      body.dataset = f.source;
    }
    if (body.train_until_year) body.title = `${body.title || ds[f.source]?.name || "Análisis"}, historia oculta desde ${body.train_until_year}`;
    $("run").disabled = true;
    $("status").textContent = f.source === "wikidata" ? "Descargando eventos de Wikidata y analizando… (1–2 min)" : "Analizando…";
    try {
      const a = await api("/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      state.current = a;
      state.me = await api("/me");
      renderMe();
      location.hash = `#/resultados/${a.id}`;
    } catch (e) {
      $("status").textContent = `Error: ${e.message}`;
      $("run").disabled = false;
    }
  });
}

// ------------------------------------------------------------------ 2 · Resultados

async function renderResults(id) {
  if (!id) {
    if (state.current) { location.replace(`#/resultados/${state.current.id}`); return; }
    const items = await api("/analyses?limit=1");
    if (items.length) { location.replace(`#/resultados/${items[0].id}`); return; }
    view().innerHTML = `<h1>Resultados</h1><p class="empty">Aún no hay análisis. <a href="#/nuevo">Haz el primero</a>.</p>`;
    return;
  }
  view().innerHTML = `<p class="hint">Cargando…</p>`;
  const a = await loadAnalysis(id);
  const r = a.result, bt = r.backtest || {}, fc = r.forecast;
  const p = a.params || {};
  const meta = [
    `${r.ingested.toLocaleString("es-ES")} eventos`,
    `${fc.history_start_year}–${fc.forecast_start_year - 1}`,
    `horizonte ${p.horizon_years} años`,
    `intervalos de ${fc.bin_years} año${fc.bin_years > 1 ? "s" : ""}`,
    p.model === "quantum" ? "simulador cuántico" : "motor clásico",
  ].join(" · ");

  const hasBt = !bt.error && bt.skill;
  const skillCat = hasBt ? Object.entries(bt.skill_by_category) : [];
  const maxAbs = Math.max(0.05, ...skillCat.map(([, s]) => Math.abs(s)));

  view().innerHTML = `
    <header class="head">
      <div>
        <a href="#/biblioteca">‹ Biblioteca</a>
        <h1>${esc(a.title)}</h1>
        <p class="muted">${esc(meta)}</p>
      </div>
      <div class="actions">
        <button type="button" class="btn" id="csv">Exportar CSV</button>
        <button type="button" class="btn" id="copy">Copiar enlace</button>
      </div>
    </header>
    <div class="grid g3">
      <section class="card">
        <span class="tile-label">Mejora frente a la referencia</span>
        <span class="tile-value">${hasBt ? pct(bt.skill.cycles) : "–"}</span>
        ${hasBt ? badge(bt.verdict) : ""}
        <p class="hint">${hasBt ? verdictText(bt) : `No se pudo hacer el backtest: ${esc(bt.error || "")}`}</p>
      </section>
      <section class="card span2">
        <h2>Mejora por categoría</h2>
        <p class="hint">Error del modelo de ciclos frente a la mejor referencia, en el backtest. A la derecha es mejor.</p>
        ${skillCat.map(([cat, s]) => `
          <a class="bar-row" href="#/categoria/${a.id}/${cat}" style="color:inherit;text-decoration:none" data-tip="${esc(CAT_ES[cat])}: ${pct(s)}">
            <span>${esc(CAT_ES[cat] || cat)}</span>
            <span class="bar-track"><span class="bar-zero"></span><span class="bar ${s >= 0 ? "pos" : "neg"}" style="width:${(Math.abs(s) / maxAbs) * 50}%"></span></span>
            <span class="bar-val">${pct(s)}</span>
          </a>`).join("") || `<p class="empty">Sin datos de backtest.</p>`}
      </section>
    </div>
    <section class="card">
      <h2>Ciclos detectados</h2>
      ${cyclesTable(fc.cycles, a.id)}
    </section>
    <section class="card">
      <div class="head" style="align-items:baseline"><h2>Eventos por categoría</h2>${legend(Array.isArray(fc.actual))}</div>
      <div class="multiples" id="multiples"></div>
      <p class="hint">Pulsa una categoría para ver su detalle.</p>
    </section>
    <section class="card">
      <h2>Comparación de modelos</h2>
      ${hasBt ? `<p class="hint">Entrenado solo hasta cada año de corte (${bt.cutoff_years.join(", ")}) y evaluado en los ${bt.horizon_years} años siguientes, que el modelo no había visto. Error medio absoluto en eventos por intervalo.</p>
      ${modelsTable(bt)}` : `<p class="empty">Sin backtest.</p>`}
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
    el.innerHTML = `<strong>${esc(CAT_ES[cat] || cat)}</strong>`;
    el.appendChild(lineChart(seriesFor(fc, j, showBins), { w: 360, h: 130, split: fc.forecast_start_year }));
    $("multiples").appendChild(el);
  });
  $("csv").addEventListener("click", () => downloadCsv(a));
  $("copy").addEventListener("click", async () => {
    await navigator.clipboard.writeText(location.href);
    $("copy").textContent = "Enlace copiado";
  });
}

function verdictText(bt) {
  const q = bt.skill.quantum;
  const qs = q === undefined ? "" : ` El simulador cuántico logra ${pct(q)}.`;
  if (bt.leakage > 0.05) return "El control desordenado gana: la evaluación no es fiable con estos datos.";
  if (bt.verdict.startsWith("no signal")) return `Los ciclos no predicen mejor que la media histórica con estos datos.${qs}`;
  return `Los ciclos predicen mejor que la media histórica en el backtest. El control desordenado no gana (${pct(bt.skill.shuffled)}), así que la evaluación es fiable.${qs}`;
}

function cyclesTable(cycles, id) {
  if (!cycles.length) return `<p class="empty">No hay ciclos que superen la validación.</p>`;
  return `<div class="scroll"><table><thead><tr><th>Categoría</th><th class="num">Periodo</th><th class="num">Amplitud</th><th class="num">Variación explicada</th></tr></thead><tbody>${
    cycles.map((c) => `<tr><td><a href="#/categoria/${id}/${c.category}">${esc(CAT_ES[c.category] || c.category)}</a></td>
      <td class="num">${num(c.period_years, 1)} años</td><td class="num">±${num(c.amplitude)} eventos</td>
      <td class="num">${Math.round(c.variance_explained * 100)}%</td></tr>`).join("")}</tbody></table></div>`;
}

function modelsTable(bt) {
  return `<div class="scroll"><table><thead><tr><th>Modelo</th><th class="num">Error medio</th><th class="num">Mejora</th></tr></thead><tbody>${
    Object.keys(bt.mae).map((m) => `<tr class="${m === "cycles" ? "strong" : ""}"><td>${esc(MODEL_ES[m] || m)}</td>
      <td class="num">${num(bt.mae[m], 3)}</td><td class="num">${pct(bt.skill[m])}</td></tr>`).join("")}</tbody></table></div>`;
}

function legend(hasActual, band = false) {
  return `<div class="legend">
    <span style="--c:var(--series-1)">Historia</span>
    ${hasActual ? `<span style="--c:var(--series-3)">Lo que pasó</span>` : ""}
    <span class="dashed" style="--c:var(--series-2)">Pronóstico</span>
    ${band ? `<span class="band" style="--c:var(--series-2)">Margen de error del backtest</span>` : ""}
  </div>`;
}

function seriesFor(fc, j, showBins) {
  const yearOf = (i) => fc.history_start_year + i * fc.bin_years;
  const start = Math.max(0, fc.history.length - showBins);
  const f0 = fc.forecast_start_year;
  const out = [{ key: "Historia", color: "--series-1", pts: [] }];
  for (let i = start; i < fc.history.length; i++) out[0].pts.push([yearOf(i), fc.history[i][j]]);
  if (Array.isArray(fc.actual)) out.push({ key: "Lo que pasó", color: "--series-3", pts: fc.actual.map((row, k) => [f0 + k * fc.bin_years, row[j]]) });
  out.push({ key: "Pronóstico", color: "--series-2", dashed: true, pts: fc.forecast.map((row, k) => [f0 + k * fc.bin_years, row[j]]) });
  return out;
}

function downloadCsv(a) {
  const fc = a.result.forecast;
  const rows = [["año", "tipo", ...fc.categories]];
  fc.history.forEach((r, i) => rows.push([fc.history_start_year + i * fc.bin_years, "historia", ...r]));
  fc.forecast.forEach((r, i) => rows.push([fc.forecast_start_year + i * fc.bin_years, "pronóstico", ...r.map((v) => v.toFixed(3))]));
  (fc.actual || []).forEach((r, i) => rows.push([fc.forecast_start_year + i * fc.bin_years, "lo que pasó", ...r]));
  const blob = new Blob([rows.map((r) => r.join(",")).join("\n")], { type: "text/csv" });
  const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `psychohistory-${a.id}.csv` });
  link.click();
  URL.revokeObjectURL(link.href);
}

// ------------------------------------------------------------------ 3 · Detalle de categoría

async function renderCategory(id, cat) {
  const a = await loadAnalysis(id);
  const r = a.result, bt = r.backtest || {}, fc = r.forecast;
  const j = fc.categories.indexOf(cat);
  if (j < 0) throw new Error("Categoría desconocida");
  const cycles = fc.cycles.filter((c) => c.category === cat);
  const skill = bt.skill_by_category ? bt.skill_by_category[cat] : null;
  const main = cycles[0];
  const peak = peakInForecast(fc, j);
  const series = seriesFor(fc, j, Math.min(fc.history.length, Math.max(150, fc.forecast.length * 5)));
  const histVals = fc.history.map((row) => row[j]);
  const meanRate = histVals.reduce((s, v) => s + v, 0) / Math.max(1, histVals.length);

  view().innerHTML = `
    <header class="head"><div>
      <a href="#/resultados/${a.id}">‹ Resultados del análisis</a>
      <h1>${esc(CAT_ES[cat] || cat)}</h1>
      <p class="muted">${esc(CAT_DESC[cat] || "")} · eventos por intervalo de ${fc.bin_years} año${fc.bin_years > 1 ? "s" : ""}</p>
    </div></header>
    <div class="grid g4">
      <div class="card"><span class="tile-label">Mejora en backtest</span><span class="stat-value">${skill === null || skill === undefined ? "–" : pct(skill)}</span></div>
      <div class="card"><span class="tile-label">Ciclo dominante</span><span class="stat-value">${main ? `${num(main.period_years, 0)} años` : "Ninguno"}</span></div>
      <div class="card"><span class="tile-label">Variación que explica</span><span class="stat-value">${main ? `${Math.round(main.variance_explained * 100)}%` : "–"}</span></div>
      <div class="card"><span class="tile-label">Pico del pronóstico</span><span class="stat-value">${peak}</span></div>
    </div>
    <section class="card chart">
      <div class="head" style="align-items:baseline"><h2>Historia, lo que pasó y pronóstico</h2>${legend(Array.isArray(fc.actual), true)}</div>
      <div id="big"></div>
    </section>
    <div class="grid g2">
      <section class="card">
        <h2>Por qué predice esto</h2>
        <p style="margin:0;font-size:14px">El pronóstico suma piezas aprendidas solo con datos anteriores a ${fc.forecast_start_year}:</p>
        <ul class="plain">
          <li>Un nivel medio de unos ${num(meanRate, 1)} eventos por intervalo, con su tendencia lineal.</li>
          ${cycles.map((c) => `<li>Un ciclo de ${num(c.period_years, 1)} años de ±${num(c.amplitude)} eventos, que explica el ${Math.round(c.variance_explained * 100)}% de la variación.</li>`).join("") || "<li>Ningún ciclo: los que aparecían no mejoraban la predicción en los datos reservados.</li>"}
        </ul>
        <p class="hint">Un ciclo solo se acepta si reduce el error en datos reservados al menos un 5%.</p>
      </section>
      <section class="card">
        <h2>Fuente de los datos</h2>
        ${sourceBlock(r.source)}
      </section>
    </div>`;
  const band = bandFor(fc, j, bt);
  $("big").appendChild(lineChart(series, { w: 1000, h: 300, split: fc.forecast_start_year, band, label: `Pronóstico desde ${fc.forecast_start_year}` }));
}

function peakInForecast(fc, j) {
  // Year with the most events in the forecast window (flat forecast: no peak).
  const vals = fc.forecast.map((row) => row[j]);
  if (!vals.length || Math.max(...vals) - Math.min(...vals) < 0.05) return "Sin pico";
  const k = vals.indexOf(Math.max(...vals));
  return String(fc.forecast_start_year + k * fc.bin_years);
}

function bandFor(fc, j, bt) {
  const cat = fc.categories[j];
  const err = bt.mae_by_category ? bt.mae_by_category[cat] : undefined;
  if (err === undefined) return null;
  return fc.forecast.map((row, k) => [fc.forecast_start_year + k * fc.bin_years, Math.max(0, row[j] - err), row[j] + err]);
}

function sourceBlock(src) {
  if (!src) return `<p class="empty">Sin información de la fuente.</p>`;
  if (src.source === "wikidata") {
    const rows = Object.entries(src.rows_by_class || {}).map(([k, n]) => `<tr><td>${esc(k)}</td><td class="num">${n.toLocaleString("es-ES")}</td></tr>`).join("");
    return `<p class="hint">Descargado de Wikidata el ${fmtDate(src.fetched_at)}.${src.failed_classes?.length ? ` Clases que fallaron: ${esc(src.failed_classes.join(", "))}.` : ""}</p>
      <div class="scroll"><table><thead><tr><th>Clase de Wikidata</th><th class="num">Filas</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }
  if (src.source === "synthetic") return `<p style="margin:0;font-size:14px">Corpus sintético con ciclos conocidos: militar cada 50 años, económico cada 11, político con tendencia y el resto puro ruido. Sirve para comprobar que el motor encuentra lo que hay y nada más.</p>`;
  return `<p style="margin:0;font-size:14px">Eventos subidos por el usuario.</p>`;
}

// ------------------------------------------------------------------ 4 · Biblioteca

async function renderLibrary() {
  view().innerHTML = `
    <header class="head">
      <div><h1>Biblioteca</h1><p class="muted">${state.me.is_admin ? "Todos los análisis de todos los usuarios." : "Tus análisis guardados, con sus datos, parámetros y resultados."}</p></div>
      ${state.me.quota.remaining === 0 ? "" : `<a class="btn btn-primary" href="#/nuevo">Nuevo análisis</a>`}
    </header>
    <div class="actions">
      <label class="field" style="flex:1 1 280px">Buscar<input type="search" id="q" placeholder="Título o fuente"></label>
      <label class="field">Fuente<select id="fs"><option value="">Todas</option><option value="synthetic">Sintético</option><option value="wikidata">Wikidata</option><option value="upload">Subidos</option></select></label>
      <label class="field">Veredicto<select id="fv"><option value="">Todos</option><option value="ok">Hay señal</option><option value="weak">Señal débil</option><option value="none">Sin señal</option></select></label>
    </div>
    <section class="card" style="padding:8px 12px"><div class="scroll" id="lib"><p class="hint">Cargando…</p></div></section>`;
  const items = await api("/analyses?limit=100");
  const draw = () => {
    const q = $("q").value.toLowerCase(), fs = $("fs").value, fv = $("fv").value;
    const rows = items.filter((a) => (!q || `${a.title} ${a.source} ${a.owner_email}`.toLowerCase().includes(q))
      && (!fs || a.source === fs) && (!fv || verdictInfo(a.verdict).cls === fv));
    $("lib").innerHTML = rows.length ? `<table><thead><tr><th>Análisis</th><th>Fuente</th>${state.me.is_admin ? "<th>Usuario</th>" : ""}<th>Fecha</th><th class="num">Eventos</th><th>Veredicto</th></tr></thead><tbody>${
      rows.map((a) => `<tr><td><a href="#/resultados/${a.id}">${esc(a.title)}</a></td><td>${esc(SOURCE_ES[a.source] || a.source || "–")}</td>
        ${state.me.is_admin ? `<td>${esc(a.owner_email || "–")}</td>` : ""}
        <td style="white-space:nowrap">${fmtDate(a.created_at)}</td><td class="num">${(a.ingested || 0).toLocaleString("es-ES")}</td><td>${badge(a.verdict)}</td></tr>`).join("")
    }</tbody></table>` : `<p class="empty" style="padding:12px">${items.length ? "Ningún análisis coincide con los filtros." : "Todavía no hay análisis."}</p>`;
  };
  for (const id of ["q", "fs", "fv"]) $(id).addEventListener("input", draw);
  draw();
}

// ------------------------------------------------------------------ 5 · Laboratorio cuántico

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
      <h1>Laboratorio cuántico</h1>
      <p class="muted">Aquí los modelos cuánticos compiten con el clásico en el mismo backtest. Un modelo cuántico solo pasa a producción si predice mejor; si no, el laboratorio lo muestra igual.</p>
    </div></header>
    <div class="grid g3">
      <section class="card">
        <h2>Conexión con IBM Quantum</h2>
        <span class="badge none">Sin conectar</span>
        <p class="hint">La ejecución en hardware real de IBM llegará más adelante. El token se guardará en Secret Manager de Google Cloud; la web nunca lo verá.</p>
      </section>
      <section class="card">
        <h2>Dónde se ejecuta</h2>
        <p style="margin:0;font-size:14px"><strong>Simulador exacto</strong> del circuito, en el servidor. Gratis y en segundos.</p>
        <p class="hint">El hardware real añade ruido y cola; se usará para la ejecución final, no para cada prueba.</p>
      </section>
      <section class="card">
        <h2>Circuito</h2>
        <dl class="facts">
          <dt>Qubits</dt><dd>1 por ciclo detectado (máx. 4)</dd>
          <dt>Capas</dt><dd>2 (rotaciones RY + anillo de CNOT)</dd>
          <dt>Kernel</dt><dd>Fidelidad |⟨ψ(t)|ψ(t′)⟩|²</dd>
          <dt>Modelo</dt><dd>Regresión ridge sobre el kernel</dd>
        </dl>
      </section>
    </div>
    <section class="card">
      <div class="head" style="align-items:baseline"><h2>Duelo en el backtest: clásico frente a cuántico</h2>
        ${a ? `<a href="#/resultados/${a.id}">${esc(a.title)}</a>` : ""}</div>
      ${duel ? `<div class="scroll"><table><thead><tr><th>Modelo</th><th>Dónde</th><th class="num">Error medio</th><th class="num">Mejora vs. referencia</th><th class="num">Mejora vs. clásico</th></tr></thead><tbody>
        <tr><td>Media histórica (referencia)</td><td>CPU</td><td class="num">${num(bt.mae.mean, 3)}</td><td class="num">${pct(bt.skill.mean)}</td><td class="num">—</td></tr>
        <tr class="strong"><td>Ciclos + tendencia (clásico)</td><td>CPU</td><td class="num">${num(bt.mae.cycles, 3)}</td><td class="num">${pct(bt.skill.cycles)}</td><td class="num">${pct(0)}</td></tr>
        <tr><td>Kernel cuántico + tendencia</td><td>Simulador</td><td class="num">${num(bt.mae.quantum, 3)}</td><td class="num">${pct(bt.skill.quantum)}</td><td class="num">${pct(vsClassic)}</td></tr>
        <tr><td>Kernel cuántico + tendencia</td><td>IBM Quantum</td><td class="num">—</td><td class="num">—</td><td class="num">—</td></tr>
      </tbody></table></div>
      <p class="hint">${vsClassic >= 0 ? "El cuántico gana al clásico en este análisis." : "El clásico gana en este análisis: el cuántico no pasa a producción."} Mismos cortes, horizonte y datos para todos los modelos.</p>`
      : `<p class="empty">${a ? "Este análisis se hizo antes de que existiera el modelo cuántico." : "Haz un análisis para ver el duelo."}</p>`}
    </section>
    <section class="card">
      <h2>Trabajos en IBM Quantum</h2>
      <p class="empty">Todavía no hay trabajos en hardware real.</p>
    </section>`;
}

// ------------------------------------------------------------------ Usuarios (admin)

async function renderUsers() {
  if (!state.me.is_admin) { location.replace("#/nuevo"); return; }
  view().innerHTML = `<header class="head"><div><h1>Usuarios</h1><p class="muted">Quién ha entrado en la app y cuántos análisis ha hecho.</p></div></header>
    <section class="card" style="padding:8px 12px"><div class="scroll" id="users"><p class="hint">Cargando…</p></div></section>`;
  const users = await api("/admin/users");
  $("users").innerHTML = users.length ? `<table><thead><tr><th>Usuario</th><th>Email</th><th>Primera visita</th><th>Última visita</th><th class="num">Visitas</th><th class="num">Análisis</th></tr></thead><tbody>${
    users.map((u) => `<tr><td>${esc(u.name || "–")}</td><td>${esc(u.email)}</td><td style="white-space:nowrap">${fmtDate(u.first_seen)}</td>
      <td style="white-space:nowrap">${fmtDate(u.last_seen)}</td><td class="num">${u.visits}</td><td class="num">${u.analyses}</td></tr>`).join("")
  }</tbody></table>` : `<p class="empty" style="padding:12px">Nadie ha entrado todavía.</p>`;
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

initAuth();
