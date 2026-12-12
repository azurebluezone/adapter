/**
 * Static HTML report for the code-intel graph.
 *
 * The report follows the project-diagram.html idea: a self-contained page with
 * counts, an architecture flow, a searchable evidence table and the generated
 * Mermaid source. It uses no CDN, no network request and no stored source text.
 */

import fs from "node:fs";
import path from "node:path";
import { graphReport } from "./indexer.mjs";

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function typeCount(status, type) {
  return (status.by_type ?? []).find((row) => row.type === type)?.count ?? 0;
}

function statCard(label, value) {
  return `<div class="stat"><b>${escapeHtml(value)}</b><span>${escapeHtml(label)}</span></div>`;
}

function layerBox(label, value) {
  return `<span class="box">${escapeHtml(label)}<br><small>${escapeHtml(value)}</small></span>`;
}

export function renderReport(data, { title = "Code Intel Report" } = {}) {
  if (!data?.indexed) {
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1><p>No index found. Run <code>index</code> first.</p></body></html>`;
  }
  const status = data.status;
  const routes = data.routes ?? [];
  const nodes = data.nodes ?? [];
  const layers = data.layers ?? {};

  const stats = [
    statCard("Files indexed", status.files),
    statCard("Graph nodes", status.nodes),
    statCard("Graph edges", status.edges),
    statCard("Routes", layers.routes ?? typeCount(status, "route")),
    statCard("Middleware", layers.middleware ?? typeCount(status, "middleware")),
    statCard("Views", layers.views ?? typeCount(status, "view")),
    statCard("Tables", layers.tables ?? typeCount(status, "table")),
    statCard("Config keys", layers.configs ?? typeCount(status, "config")),
    statCard("Env names", layers.envs ?? typeCount(status, "env")),
    statCard("HTTP calls", layers.http_calls ?? typeCount(status, "http_call")),
  ].join("\n");

  const routeRows = routes
    .map((route) => {
      const extra = route.extra ?? {};
      const label = extra.method ? `${extra.method} ${extra.uri ?? ""}`.trim() : route.name_path;
      const controllersForRoute = (route.targets ?? []).filter((target) => target.kind === "routes");
      const middlewareForRoute = (route.targets ?? []).filter((target) => target.kind === "middleware");
      return `<tr>
  <td>${escapeHtml(label)}</td>
  <td>${controllersForRoute.map((target) => escapeHtml(target.name_path || target.name)).join("<br>") || "-"}</td>
  <td>${middlewareForRoute.map((target) => escapeHtml(target.name_path || target.name)).join("<br>") || "-"}</td>
  <td class="loc">${escapeHtml(route.file)}:${escapeHtml(route.line)}</td>
</tr>`;
    })
    .join("\n");

  const nodeRows = nodes
    .map(
      (node) => `<tr>
  <td>${escapeHtml(node.name_path || node.name)}</td>
  <td>${escapeHtml(node.type)}</td>
  <td class="loc">${escapeHtml(node.file)}:${escapeHtml(node.line)}</td>
</tr>`,
    )
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{font-family:system-ui,Arial,sans-serif;margin:0;background:#0d1117;color:#e6edf3}
header{padding:28px;background:linear-gradient(135deg,#0b2a5b,#0077b6)}
h1{margin:0;font-size:28px} .sub{opacity:.85;margin-top:6px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;padding:18px}
.stat{background:#161b22;border:1px solid #30363d;border-radius:10px;padding:14px;text-align:center}
.stat b{display:block;font-size:22px;color:#58a6ff} .stat span{font-size:12px;opacity:.8}
section{padding:10px 18px 26px} h2{color:#58a6ff;border-bottom:1px solid #30363d;padding-bottom:6px}
.flow{display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-weight:600}
.box{background:#161b22;border:1px solid #0077b6;border-radius:10px;padding:12px 16px}
.arrow{color:#58a6ff;font-size:20px}
table{width:100%;border-collapse:collapse;font-size:13px}
td,th{border-bottom:1px solid #21262d;padding:6px 8px;text-align:left;vertical-align:top}
.loc{color:#8b949e;font-family:monospace;font-size:12px}
input{width:100%;padding:13px;border-radius:10px;border:1px solid #30363d;background:#161b22;color:#fff;font-size:16px}
.wrap{max-height:540px;overflow:auto;border:1px solid #21262d;border-radius:10px}
pre{background:#161b22;border:1px solid #30363d;border-radius:10px;padding:12px;overflow:auto;font-size:12px}
</style></head><body>
<header><h1>${escapeHtml(title)}</h1>
<div class="sub">Static index · every entry carries file:line · secret values are never shown, names only</div></header>
<div class="stats">${stats}</div>
<section><h2>Architecture flow</h2><div class="flow">
${layerBox("Route", layers.routes ?? typeCount(status, "route"))}<span class="arrow">-&gt;</span>
${layerBox("Middleware", layers.middleware ?? typeCount(status, "middleware"))}<span class="arrow">-&gt;</span>
${layerBox("Controller", layers.controllers ?? 0)}<span class="arrow">-&gt;</span>
${layerBox("Model", layers.models ?? 0)}<span class="arrow">-&gt;</span>
${layerBox("Table", layers.tables ?? typeCount(status, "table"))}<span class="arrow">-&gt;</span>
${layerBox("View", layers.views ?? typeCount(status, "view"))}
</div></section>
<section><h2>Route flow (${escapeHtml(routes.length)})</h2>
<div class="wrap"><table><thead><tr><th>Route</th><th>Controller</th><th>Middleware</th><th>Defined at</th></tr></thead>
<tbody>${routeRows || `<tr><td colspan="4">No routes indexed.</td></tr>`}</tbody></table></div></section>
<section><h2>Searchable symbol index (${escapeHtml(nodes.length)})</h2>
<input id="q" placeholder="Search symbol, type or file...">
<div class="wrap"><table><thead><tr><th>Name</th><th>Type</th><th>Location</th></tr></thead>
<tbody id="results">${nodeRows || `<tr><td colspan="3">No symbols indexed.</td></tr>`}</tbody></table></div></section>
<section><h2>Mermaid source</h2>
<details><summary>map</summary><pre>${escapeHtml(data.map?.diagram ?? "")}</pre></details>
<details><summary>flow</summary><pre>${escapeHtml(data.flow?.diagram ?? "")}</pre></details>
</section>
<script>
(function () {
  var input = document.getElementById("q");
  var rows = Array.prototype.slice.call(document.querySelectorAll("#results tr"));
  input.addEventListener("input", function () {
    var value = input.value.toLowerCase();
    rows.forEach(function (row) {
      row.style.display = row.textContent.toLowerCase().indexOf(value) === -1 ? "none" : "";
    });
  });
})();
</script>
</body></html>`;
}

export function writeReport(root, outFile, options = {}) {
  const data = graphReport(root, options);
  const html = renderReport(data, { title: options.title ?? "Code Intel Report" });
  const projectRoot = data.status?.root ?? path.resolve(root);
  const target = path.resolve(projectRoot, outFile);
  const relative = path.relative(projectRoot, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`report path escapes the project root: ${outFile}`);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, html, "utf8");
  return {
    ok: true,
    out: target,
    bytes: Buffer.byteLength(html),
    routes: data.routes?.length ?? 0,
    nodes: data.nodes?.length ?? 0,
    indexed: Boolean(data.indexed),
  };
}
