"use strict";

const API = window.PSYCHOHISTORY_API || "/api";
const $ = (id) => document.getElementById(id);

const CAT_ES = {
  POLITICAL: "Política", ECONOMIC: "Economía", SOCIAL: "Sociedad",
  MILITARY: "Militar", CULTURAL: "Cultura", NATURAL: "Naturaleza",
};
const MODEL_ES = {
  mean: "Media histórica (referencia)",
  recent: "Media reciente (referencia)",
  trend: "Tendencia lineal",
  cycles: "Ciclos + tendencia",
  quantum: "Kernel cuántico + tendencia (simulado)",
  shuffled: "Control desordenado",
};
// Drawn in this order, so the forecast stays on top of what really happened.
const SERIES = [
  { key: "history", label: "Historia", color: "--series-1" },
  { key: "actual", label: "Lo que pasó", color: "--series-3" },
  { key: "forecast", label: "Pronóstico", color: "--series-2", dashed: true },
];

const pct = (x) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(1)}%`;
const fmt = (x, d = 2) => Number(x).toFixed(d);

function verdictEs(v) {
  if (!v) return "";
  if (v.startsWith("signal")) return "Hay señal: los ciclos predicen mejor que la referencia.";
  if (v.startsWith("weak signal")) return "Señal débil: mejora pequeña sobre la referencia.";
  if (v.startsWith("no signal")) return "Sin señal: el motor no mejora a la referencia con estos datos.";
  if (v.startsWith("warning")) return "Aviso: el control desordenado gana; la evaluación no es fiable.";
  return v;
}

async function api(path, opts) {
  const res = await fetch(API + path, opts);
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).detail || msg; } catch (_) { /* keep */ }
    throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
  }
  return res.json();
}

// ---------------------------------------------------------------- form

let datasets = [];

async function loadDatasets() {
  datasets = await api("/datasets");
  const sel = $("dataset");
  sel.innerHTML = "";
  for (const d of datasets) sel.add(new Option(d.name, d.id));
  sel.add(new Option("Subir mi archivo JSON…", "__upload"));
  onDatasetChange();
}

function onDatasetChange() {
  const v = $("dataset").value;
  $("upload-label").hidden = v !== "__upload";
  const d = datasets.find((x) => x.id === v);
  $("dataset-desc").textContent = d ? d.description
    : "Una lista de eventos con al menos 'date' (AAAA-MM-DD), 'description' y 'category' "
      + "(POLITICAL, ECONOMIC, SOCIAL, MILITARY, CULTURAL o NATURAL).";
}

async function onSubmit(ev) {
  ev.preventDefault();
  const body = {
    horizon_years: +$("horizon").value,
    bin_years: +$("bin").value,
  };
  if ($("until").value) body.train_until_year = +$("until").value;
  if ($("dataset").value === "__upload") {
    const f = $("file").files[0];
    if (!f) { $("status").textContent = "Elige un archivo JSON."; return; }
    const data = JSON.parse(await f.text());
    body.events = Array.isArray(data) ? data : data.events;
    body.title = f.name;
  } else {
    body.dataset = $("dataset").value;
  }
  $("run").disabled = true;
  $("status").textContent = "Analizando…";
  try {
    const a = await api("/analyze", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    $("status").textContent = `${a.result.ingested} eventos analizados.`;
    render(a);
    history.replaceState(null, "", `#${a.id}`);
    loadRecent();
  } catch (e) {
    $("status").textContent = `Error: ${e.message}`;
  } finally {
    $("run").disabled = false;
  }
}

// ---------------------------------------------------------------- render

function render(a) {
  const r = a.result;
  $("results").hidden = false;
  renderBacktest(r.backtest);
  renderCycles(r.forecast.cycles);
  renderMultiples(r.forecast);
}

function renderBacktest(bt) {
  if (!bt || bt.error) {
    $("skill-value").textContent = "–";
    $("verdict").textContent = bt ? `No se pudo hacer el backtest: ${bt.error}` : "";
    $("skill-bars").innerHTML = "";
    $("models").innerHTML = "";
    $("bt-desc").textContent = "";
    return;
  }
  $("skill-value").textContent = pct(bt.skill.cycles);
  $("verdict").textContent = verdictEs(bt.verdict);

  const entries = Object.entries(bt.skill_by_category);
  const maxAbs = Math.max(0.05, ...entries.map(([, s]) => Math.abs(s)));
  $("skill-bars").innerHTML = entries.map(([cat, s]) => {
    const w = (Math.abs(s) / maxAbs) * 50;
    return `<div class="bar-row" data-tip="${CAT_ES[cat] || cat}: ${pct(s)}">
      <span>${CAT_ES[cat] || cat}</span>
      <div class="bar-track"><div class="bar-zero"></div>
        <div class="bar ${s >= 0 ? "pos" : "neg"}" style="width:${w}%"></div></div>
      <span class="bar-val">${pct(s)}</span></div>`;
  }).join("");
  for (const el of $("skill-bars").querySelectorAll(".bar-row")) {
    el.addEventListener("mousemove", (e) => showTip(e, el.dataset.tip));
    el.addEventListener("mouseleave", hideTip);
  }

  $("bt-desc").textContent =
    `Entrenado solo hasta cada año de corte (${bt.cutoff_years.join(", ")}) y evaluado en los `
    + `${bt.horizon_years} años siguientes, que el modelo no había visto. Error medio absoluto en eventos por intervalo.`;
  $("models").innerHTML = `<table><thead><tr><th>Modelo</th><th class="num">Error medio</th>
    <th class="num">Mejora</th></tr></thead><tbody>${
    Object.keys(bt.mae).map((m) => `<tr><td>${MODEL_ES[m] || m}</td>
      <td class="num">${fmt(bt.mae[m], 3)}</td><td class="num">${pct(bt.skill[m])}</td></tr>`).join("")
  }</tbody></table>`;
}

function renderCycles(cycles) {
  if (!cycles.length) {
    $("cycles").innerHTML = `<p class="hint">No hay ciclos que superen la validación.</p>`;
    return;
  }
  $("cycles").innerHTML = `<table><thead><tr><th>Categoría</th><th class="num">Periodo</th>
    <th class="num">Amplitud</th><th class="num">Variación explicada</th></tr></thead><tbody>${
    cycles.map((c) => `<tr><td>${CAT_ES[c.category] || c.category}</td>
      <td class="num">${fmt(c.period_years, 1)} años</td>
      <td class="num">±${fmt(c.amplitude)} eventos</td>
      <td class="num">${Math.round(c.variance_explained * 100)}%</td></tr>`).join("")
  }</tbody></table>`;
}

function cssVar(name) {
  return getComputedStyle(document.querySelector(".viz-root")).getPropertyValue(name).trim();
}

function renderMultiples(fc) {
  const hasActual = Array.isArray(fc.actual);
  const series = SERIES.filter((s) => s.key !== "actual" || hasActual);
  $("legend").innerHTML = series.map((s) =>
    `<span class="${s.dashed ? "dashed" : ""}" style="--c:var(${s.color})">${s.label}</span>`).join("");

  const showBins = Math.min(fc.history.length, Math.max(60, fc.forecast.length * 4));
  const hStart = fc.history.length - showBins;
  const yearOf = (i) => fc.history_start_year + i * fc.bin_years;

  $("multiples").innerHTML = "";
  fc.categories.forEach((cat, j) => {
    const pts = { history: [], forecast: [], actual: [] };
    for (let i = hStart; i < fc.history.length; i++) pts.history.push([yearOf(i), fc.history[i][j]]);
    const f0 = fc.forecast_start_year;
    fc.forecast.forEach((row, k) => pts.forecast.push([f0 + k * fc.bin_years, row[j]]));
    if (hasActual) fc.actual.forEach((row, k) => pts.actual.push([f0 + k * fc.bin_years, row[j]]));
    const div = document.createElement("div");
    div.className = "panel";
    div.innerHTML = `<h3>${CAT_ES[cat] || cat}</h3>`;
    div.appendChild(panelSvg(pts, series, f0));
    $("multiples").appendChild(div);
  });
}

function panelSvg(pts, series, splitYear) {
  const W = 320, H = 150, m = { l: 28, r: 8, t: 14, b: 18 };
  const all = series.flatMap((s) => pts[s.key]);
  const x0 = Math.min(...all.map((p) => p[0])), x1 = Math.max(...all.map((p) => p[0]));
  const yMax = Math.max(1, ...all.map((p) => p[1])) * 1.1;
  const X = (x) => m.l + ((x - x0) / Math.max(1, x1 - x0)) * (W - m.l - m.r);
  const Y = (y) => H - m.b - (y / yMax) * (H - m.t - m.b);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("role", "img");

  const ticks = [0, yMax / 2, yMax].map((v) => Math.round(v));
  let html = ticks.map((t) => `<line class="gridline" x1="${m.l}" x2="${W - m.r}" y1="${Y(t)}" y2="${Y(t)}"/>
    <text class="axis" x="${m.l - 4}" y="${Y(t) + 3}" text-anchor="end">${t}</text>`).join("");
  html += `<text class="axis" x="${m.l}" y="${H - 4}">${x0}</text>
    <text class="axis" x="${W - m.r}" y="${H - 4}" text-anchor="end">${x1}</text>
    <line class="divider" x1="${X(splitYear)}" x2="${X(splitYear)}" y1="${m.t}" y2="${H - m.b}"/>`;
  for (const s of series) {
    const d = pts[s.key].map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join("");
    html += `<path d="${d}" fill="none" stroke="var(${s.color})" stroke-width="2"
      stroke-linejoin="round" ${s.dashed ? 'stroke-dasharray="5 3"' : ""}/>`;
  }
  html += `<line class="cross" y1="${m.t}" y2="${H - m.b}" visibility="hidden"/>
    <rect x="${m.l}" y="0" width="${W - m.l - m.r}" height="${H}" fill="transparent"/>`;
  svg.innerHTML = html;

  const cross = svg.querySelector(".cross");
  const hit = svg.querySelector("rect");
  hit.addEventListener("mousemove", (e) => {
    const box = svg.getBoundingClientRect();
    const xv = x0 + ((e.clientX - box.left) / box.width * W - m.l) / (W - m.l - m.r) * (x1 - x0);
    const rows = [];
    let snapped = null;
    for (const s of series) {
      const p = pts[s.key].reduce((best, q) => (!best || Math.abs(q[0] - xv) < Math.abs(best[0] - xv) ? q : best), null);
      if (p && Math.abs(p[0] - xv) <= Math.max(1, (x1 - x0) / 60)) {
        snapped = p[0];
        rows.push(`<i style="background:${cssVar(s.color)}"></i>${s.label}: ${fmt(p[1])}`);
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

// ---------------------------------------------------------------- recent

async function loadRecent() {
  try {
    const items = await api("/analyses?limit=10");
    $("recent").innerHTML = items.length ? items.map((a) =>
      `<li><a data-id="${a.id}">${escapeHtml(a.title)}</a>
        <small>${new Date(a.created_at).toLocaleString("es-ES")} · ${a.ingested} eventos · ${verdictEs(a.verdict)}</small></li>`
    ).join("") : `<li class="hint">Todavía no hay análisis.</li>`;
    for (const el of $("recent").querySelectorAll("a")) el.addEventListener("click", () => openAnalysis(el.dataset.id));
  } catch (_) { /* recent list is optional */ }
}

async function openAnalysis(id) {
  try {
    render(await api(`/analyses/${id}`));
    history.replaceState(null, "", `#${id}`);
  } catch (e) {
    $("status").textContent = `Error: ${e.message}`;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

$("dataset").addEventListener("change", onDatasetChange);
$("form").addEventListener("submit", onSubmit);
loadDatasets().catch((e) => { $("status").textContent = `No se pudo conectar con el servidor: ${e.message}`; });
loadRecent();
if (location.hash.length > 1) openAnalysis(location.hash.slice(1));
