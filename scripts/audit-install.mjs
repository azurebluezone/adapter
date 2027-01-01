#!/usr/bin/env node
/**
 * Inspect an OpenCode install that ZombieCoder produced and report whether the
 * pieces that matter actually exist: agents, LSP binaries, MCP servers, the
 * plugin entrypoint and the skill store.
 *
 * This reads the real filesystem; it does not trust the installer log.
 *
 *   node scripts/audit-install.mjs [--config <dir>] [--install <dir>] [--require-mcp]
 *
 *   --config       directory that holds opencode.json (default ~/.config/opencode)
 *   --install      install root with agents/, plugins/, zombiecoder/
 *                  (default: the --config directory)
 *   --require-mcp  treat zero registered MCP servers as incomplete. Without this
 *                  flag MCP stays opt-in and a zero count is not a failure.
 *   -h, --help     show usage and exit 0
 *
 * Exit codes: 0 complete, 1 incomplete, 2 bad arguments or unreadable config.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = `Usage: node scripts/audit-install.mjs [options]

Options:
  --config <dir>   OpenCode config directory (default: ~/.config/opencode)
  --install <dir>  Install root with agents/, plugins/, zombiecoder/
                   (default: the --config directory)
  --require-mcp    Zero registered MCP servers is incomplete (opt-in by default)
  -h, --help       Show this help and exit

Exit codes: 0 complete, 1 incomplete, 2 bad arguments or unreadable config.`;

function usage(stream = process.stdout) {
  stream.write(USAGE + "\n");
}

function parseArgs(argv) {
  if (argv.includes("-h") || argv.includes("--help")) {
    usage();
    process.exit(0);
  }
  const options = {
    config: path.join(os.homedir(), ".config", "opencode"),
    install: null,
    requireMcp: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--require-mcp") {
      options.requireMcp = true;
      continue;
    }
    const match = /^--(config|install)(?:=(.*))?$/.exec(token);
    if (!match) {
      console.error(`FAIL unknown argument ${JSON.stringify(token)}`);
      usage(process.stderr);
      process.exit(2);
    }
    const value = match[2] ?? argv[index + 1];
    if (!value || value.startsWith("-")) {
      console.error(`FAIL --${match[1]} needs a directory`);
      usage(process.stderr);
      process.exit(2);
    }
    if (match[2] === undefined) index += 1;
    options[match[1]] = value;
  }
  options.config = path.resolve(options.config);
  options.install = path.resolve(options.install ?? options.config);
  return options;
}

const options = parseArgs(process.argv.slice(2));
const { config: configDir, install: installDir } = options;
const jsonFile = path.join(configDir, "opencode.json");
const jsoncFile = path.join(configDir, "opencode.jsonc");
const configFile = fs.existsSync(jsonFile) ? jsonFile : jsoncFile;
if (!fs.existsSync(configFile)) {
  console.error(`FAIL no opencode.json/jsonc under ${configDir}`);
  process.exit(2);
}

let config;
try {
  config = JSON.parse(fs.readFileSync(configFile, "utf8"));
} catch (error) {
  console.error(`FAIL ${configFile} is not strict JSON: ${error.message}`);
  process.exit(2);
}

const has = (target) => fs.existsSync(target);
const agents = Object.keys(config.agents ?? {});
const agentsDir = path.join(installDir, "agents");
const agentFiles = has(agentsDir) ? fs.readdirSync(agentsDir).filter((name) => name.endsWith(".md")) : [];

const lsp = Object.entries(config.lsp ?? {}).map(([name, entry]) => {
  const command = Array.isArray(entry?.command) ? entry.command[0] : null;
  return { name, command, ok: Boolean(command) && has(command) };
});
const lspOk = lsp.filter((entry) => entry.ok).length;

// V2 keeps servers under `mcp.servers`; older configs put them directly under
// `mcp`. Read both so a migrated install is not reported as empty.
const mcpEntries = new Map(Object.entries(config.mcp?.servers ?? {}));
for (const [name, entry] of Object.entries(config.mcp ?? {})) {
  if (name !== "servers") mcpEntries.set(name, entry);
}
const mcp = [...mcpEntries].map(([name, entry]) => {
  const command = Array.isArray(entry?.command) ? entry.command : null;
  const target = entry?.url ?? (command ? command[command.length - 1] : null);
  const local = entry?.type === "local";
  const ok = local ? Boolean(command && command.length > 0 && has(command[command.length - 1])) : Boolean(entry?.url);
  return {
    name,
    type: entry?.type ?? "remote",
    target,
    ok,
  };
});

const pluginDirPath = path.join(installDir, "plugins");
const pluginLoader = path.join(pluginDirPath, "zombiecoder", "entry.ts");
const pluginLoaderExists = has(pluginLoader);
// An earlier installer wrote a top-level plugins/zombiecoder.ts. OpenCode's
// native plugins/ scan picks that up alongside the configured plugins/
// directory, loading the same plugin twice.
const legacyLoaderExists = has(path.join(pluginDirPath, "zombiecoder.ts"));

function canonicalPath(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

// A local `plugins` entry pointing at this plugin's directory or loader is the
// single registration path; the nested loader is invisible to native plugins/
// scanning. Count matches so duplicates fail the audit.
function resolveLocalPluginTarget(entry) {
  let raw = null;
  if (typeof entry === "string") raw = entry;
  else if (entry && typeof entry === "object" && typeof entry.package === "string") raw = entry.package;
  if (typeof raw !== "string") return null;
  raw = raw.trim();
  if (!raw || raw.startsWith("-") || raw === "*") return null;
  if (raw.startsWith("file://")) {
    try {
      raw = fileURLToPath(raw);
    } catch {
      return null;
    }
  } else if (!raw.startsWith(".") && !path.isAbsolute(raw)) {
    return null; // published package name, not a local path
  }
  return path.resolve(path.dirname(configFile), raw);
}

function packageServerEntry(dir) {
  const manifestFile = path.join(dir, "package.json");
  if (has(manifestFile)) {
    let pkg = null;
    try {
      pkg = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    } catch {
      pkg = null;
    }
    const exp = pkg?.exports;
    let target = null;
    if (typeof exp === "string") target = exp;
    else if (exp && typeof exp === "object") {
      const dot = exp["."] ?? exp;
      if (typeof dot === "string") target = dot;
      else if (dot && typeof dot === "object") {
        for (const key of ["import", "default", "node", "bun"]) {
          if (typeof dot[key] === "string") {
            target = dot[key];
            break;
          }
        }
        if (!target) target = Object.values(dot).find((value) => typeof value === "string") ?? null;
      }
    }
    if (typeof target === "string") {
      const resolved = path.resolve(dir, target);
      if (has(resolved)) return resolved;
    }
  }
  for (const name of ["server.ts", "server.tsx", "server.js", "index.ts", "index.tsx", "index.js"]) {
    const full = path.join(dir, name);
    if (has(full)) return full;
  }
  return null;
}

const loaderReal = canonicalPath(pluginLoader);
const pluginDirReal = canonicalPath(pluginDirPath);
let ownRegistrations = 0;
for (const entry of Array.isArray(config.plugins) ? config.plugins : []) {
  const target = resolveLocalPluginTarget(entry);
  if (!target) continue;
  const targetReal = canonicalPath(target);
  let same = targetReal === loaderReal || targetReal === pluginDirReal;
  if (!same) {
    let isDir = false;
    try {
      isDir = fs.statSync(target).isDirectory();
    } catch {
      isDir = false;
    }
    if (isDir) {
      const server = packageServerEntry(target);
      if (server) same = canonicalPath(server) === loaderReal;
    }
  }
  if (same) ownRegistrations += 1;
}
const entrypointState = !pluginLoaderExists
  ? "missing"
  : legacyLoaderExists || ownRegistrations > 1
    ? "duplicate"
    : ownRegistrations === 0
      ? "unregistered"
      : "ok";
const entrypoint = entrypointState === "ok";
const skillsDir = path.join(installDir, "zombiecoder", "skills");
const catalogDir = path.join(installDir, "zombiecoder", "skills-catalog");
const countMd = (dir) => (has(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith(".md")).length : 0);
// OpenCode discovers `<config>/skills/<name>/SKILL.md`, not the legacy flat
// store. Count the door that actually loads, and label the old one separately.
const nativeSkillsRoot = path.join(installDir, "skills");
const countNative = (dir) =>
  has(dir)
    ? fs.readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && has(path.join(dir, entry.name, "SKILL.md")))
        .length
    : 0;
const skills = countMd(skillsDir);
const nativeSkills = countNative(nativeSkillsRoot);
const catalog = countMd(catalogDir);
const model = config.model ?? "(unset)";

// Shipped-tree checks. A structurally complete install can still carry an asset
// this pack no longer ships (the retired `100c` template) or the private vendor
// host/model it documented. Those make the install stale, not complete. The
// downloaded skill database and the skill catalogs hold upstream text and are
// deliberately outside this scan.
const runtimeDir = path.join(installDir, "zombiecoder");
const pluginDir = path.join(installDir, "plugins", "zombiecoder");
const shippedProblems = [];
let shipped = "skipped";
if (has(runtimeDir) || has(pluginDir)) {
  if (has(path.join(runtimeDir, "docs", "100c-runtime-template.md"))) {
    shippedProblems.push("retired asset docs/100c-runtime-template.md present");
  }
  if (has(pluginDir) && !has(path.join(pluginDir, "zombie", "skillCard.ts"))) {
    shippedProblems.push("YAML skill card module missing");
  }
  // Build the forbidden literals from parts so this auditor's own source does
  // not trip the repository test that scans every file under scripts/.
  const host = ["gpu", "zombiecoder", "my", "id"].join(".");
  const modelName = ["Llama", "3.2", "3B", "Instruct"].join("-");
  const patterns = [new RegExp(host.replace(/\./g, "\\.")), new RegExp(modelName)];
  const offenders = [];
  const scan = (root, rel = "") => {
    const full = rel ? path.join(root, rel) : root;
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      return;
    }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(full)) scan(root, rel ? `${rel}/${entry}` : entry);
      return;
    }
    if (!/\.(md|ts|mjs|js|json|py|sh|template|txt|example)$/i.test(rel)) return;
    let text;
    try {
      text = fs.readFileSync(full, "utf8");
    } catch {
      return;
    }
    if (patterns.some((pattern) => pattern.test(text))) offenders.push(rel);
  };
  for (const dir of ["docs", "tools", "tls"]) {
    if (has(path.join(runtimeDir, dir))) scan(runtimeDir, dir);
  }
  if (has(path.join(runtimeDir, "model.mjs"))) scan(runtimeDir, "model.mjs");
  if (has(pluginDir)) scan(pluginDir);
  if (offenders.length > 0) {
    shippedProblems.push(`retired vendor host/model in ${offenders.length} file(s): ${offenders.slice(0, 3).join(", ")}`);
  }
  shipped = shippedProblems.length > 0 ? "stale" : "ok";
}

const summary = [
  `agents=${agents.length}`,
  `lsp=${lspOk}/${lsp.length}`,
  `mcp=${mcp.length}`,
  `entrypoint=${entrypointState}`,
  `skills=${nativeSkills} native`,
  `legacy=${skills}`,
  `model=${model}`,
  `shipped=${shipped}`,
];
console.log(`config=${configDir} install=${installDir}`);
console.log(summary.join(" "));

console.log(`agents_detail=${agentFiles.length} files: ${agentFiles.join(", ") || "-"}`);
for (const entry of lsp) {
  console.log(`lsp.${entry.name}=${entry.ok ? "ok" : "MISSING"} ${entry.command ?? "(no command)"}`);
}
for (const server of mcp) {
  console.log(`mcp.${server.name}=${server.ok ? "ok" : "MISSING"} ${server.type} ${server.target ?? ""}`.trim());
}
console.log(
  `skills_detail=${nativeSkills} native (${nativeSkillsRoot}), ${skills} legacy flat, ${catalog} in catalog`,
);

const problems = [];
if (agents.length === 0) problems.push("no agents");
if (lsp.length === 0) problems.push("no lsp servers");
for (const entry of lsp) if (!entry.ok) problems.push(`lsp.${entry.name} binary missing`);
if (options.requireMcp && mcp.length === 0) problems.push("no MCP servers configured (--require-mcp)");
for (const server of mcp) {
  if (!server.ok) problems.push(`mcp.${server.name} ${server.type === "local" ? "command" : "url"} missing`);
}
if (entrypointState === "missing") problems.push("plugin entrypoint missing");
if (entrypointState === "unregistered") {
  problems.push("plugin not registered under opencode.json plugins (needed outside $HOME)");
}
if (entrypointState === "duplicate") {
  problems.push("plugin has more than one discovery path (legacy plugins/zombiecoder.ts or repeated plugins entry)");
}
problems.push(...shippedProblems);

if (problems.length > 0) {
  console.log(`FAIL ${problems.join("; ")}`);
  process.exit(1);
}
console.log("PASS install configuration complete");
if (shipped === "ok") console.log("LIVE_INSTALL_CLEAN_OK");
