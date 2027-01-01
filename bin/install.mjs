#!/usr/bin/env node
// ZombieCoder install pipeline — spec §7.
//
// Two install shapes:
//   default (--global) : the OpenCode config directory (Linux/macOS ~/.config/opencode,
//                        Windows %USERPROFILE%\.config\opencode). One install covers
//                        every working directory; no .opencode is created in projects.
//   --dir <path>       : a project-local install in <path>/.opencode.
//   --home             : legacy OS-root install in <home>/.opencode.
//
// In global mode the installer writes:
//   <global>/opencode.json      provider + models + V2 agents + permissions + MCP
//   <global>/agents/*.md        persona markdown (second documented agent door)
//   <global>/plugins/…          plugin runtime + entrypoint
//   <global>/zombiecoder/…      internal config/model-plan/MCP probe state
//
// Per working directory the runtime creates only .zombiecoder (SSOT, syllabus,
// memory, .state). Project config/models/fingerprint/footprint/mcp are not
// created. Skills live once at <install>/skills/<name>/SKILL.md, which OpenCode
// discovers natively; a legacy flat copy stays in <install>/zombiecoder/skills
// for the plugin transform, and the installer seeds the offline catalog.
// `skill_catalog` fetches a named skill on demand. No .opencode and no skills
// directory is created in arbitrary working directories.
//
// NO backups, NO .bak files, NO archives: the owner keeps their own. Writes are atomic
// (temp + rename) and existing files are only replaced when the content actually differs.
// Legacy generated entries are removed directly; hand-written files are never touched.
//
// Usage:
//   node --experimental-strip-types bin/install.mjs
//   node --experimental-strip-types bin/install.mjs --global
//   node --experimental-strip-types bin/install.mjs --dir /path/to/project
//   node --experimental-strip-types bin/install.mjs --home
//   node --experimental-strip-types bin/install.mjs --no-install
//   node --experimental-strip-types bin/install.mjs --no-provider-config
//   node --experimental-strip-types bin/install.mjs --provider-url https://host/v1
//   node --experimental-strip-types bin/install.mjs --provider-id my-gateway
//   node --experimental-strip-types bin/install.mjs --origin-url https://origin.example
//   ZOMBIECODER_PROVIDER_KEY=... node --experimental-strip-types bin/install.mjs
//   node --experimental-strip-types bin/install.mjs --provider-key <key>
//   node --experimental-strip-types bin/install.mjs --config-dir ~/.opencode
//
// --config-dir makes one directory the complete install root: opencode.json,
// agents/, plugins/, node_modules/ and zombiecoder/config.json all live inside
// it. That is different from --dir, which keeps the project's opencode.json at
// the project root and .opencode only for OpenCode-owned files.
//
// The provider API key is read from --provider-key, ZOMBIECODER_PROVIDER_KEY
// (or ZOMBIECODER_API_KEY), or the previous install. It is written to
// opencode.json because OpenCode needs it, and is never printed by this script.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(HERE, "..");
const PKG = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8"));

// Fail early and in plain language: this file imports .ts modules below, and old
// Node versions otherwise die with ERR_UNKNOWN_FILE_EXTENSION.
if (!nodeVersionAtLeast(process.versions.node, "22.6.0")) {
  console.error(
    `ZombieCoder needs Node.js 22.6 or newer (found ${process.version}). ` +
      "Install the LTS build from https://nodejs.org and run the installer again.",
  );
  process.exit(1);
}
function nodeVersionAtLeast(current, minimum) {
  const a = current.split(".").map(Number);
  const b = minimum.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left > right) return true;
    if (left < right) return false;
  }
  return true;
}

// A stale checkout is the one install source that can silently reintroduce a
// retired asset: an older clone still had docs/100c-runtime-template.md and no
// YAML card module, yet looked installable. Refuse before the first write and
// name the exact missing module, so the fix is `git pull`, not a debugging trip.
const REQUIRED_SOURCE = [
  "src/plugin.ts",
  "src/agents/runtime.ts",
  "src/zombie/skillCard.ts",
  "src/zombie/skillLibrary.ts",
  "src/zombie/skillCatalog.ts",
  "docs/SKILL-LIBRARY.md",
];
const missingSource = REQUIRED_SOURCE.filter((rel) => !fs.existsSync(path.join(PACKAGE_ROOT, rel)));
if (missingSource.length > 0) {
  console.error(`[zc] FAIL stale checkout: ${PACKAGE_ROOT} is missing ${missingSource.join(", ")}.`);
  console.error(
    "[zc] This source predates the current pack. Run `git pull --ff-only` in that checkout, or install from a fresh clone of the main branch.",
  );
  process.exit(2);
}

// Import the runtime's own defaults instead of copying provider URLs, IDs,
// baseline model or API URL into this installer.
const defaults = await import(
  pathToFileURL(path.join(PACKAGE_ROOT, "src", "zombie", "defaults.ts")).href
);
const modelsModule = await import(
  pathToFileURL(path.join(PACKAGE_ROOT, "src", "zombie", "models.ts")).href
);
const { redact } = await import(
  pathToFileURL(path.join(PACKAGE_ROOT, "src", "zombie", "io.ts")).href
);
const {
  DEFAULT_CUSTOM_PROVIDER_URL,
  DEFAULT_CUSTOM_PROVIDER_KEY,
  DEFAULT_OPENCODE_API_URL,
  DEFAULT_MCP_URL: DEFAULT_MCP_URL_FROM_DEFAULTS,
  BASELINE_MODEL,
} = defaults;
const { modelRef } = modelsModule;
const { DEFAULT_SKILL_REPO } = await import(
  pathToFileURL(path.join(PACKAGE_ROOT, "src", "zombie", "skillCatalog.ts")).href
);
// LSP detection/config is shared with the tests and the runtime docs.
const { lspPackageList, resolveLspServers, syncLspConfig } = await import(
  pathToFileURL(path.join(PACKAGE_ROOT, "src", "zombie", "lspConfig.ts")).href
);
// Pure install-space planner; the installer supplies live filesystem numbers.
const { planInstallSpace, formatMb } = await import(
  pathToFileURL(path.join(PACKAGE_ROOT, "src", "install", "space.ts")).href
);
// OpenCode V2 runtime detection. V1 (opencode-ai) and V2 (@opencode/cli) are
// different packages; this install writes V2 config, so it must not accept V1.
const {
  OPENCODE_PACKAGE,
  findOpenCodeBinary,
  inspectVersion,
  npmInstallArgs,
  parseMode: parseOpenCodeMode,
  parseOpenCodeVersion,
} = await import(pathToFileURL(path.join(PACKAGE_ROOT, "src", "zombie", "opencodeRuntime.ts")).href);
// V2 puts every MCP server under mcp.servers and uses `disabled`; a V1-shaped
// entry is silently ignored, which shows up as "no tools" in the agent.
const { migrateMcpConfig, mcpServerNames } = await import(
  pathToFileURL(path.join(PACKAGE_ROOT, "src", "zombie", "mcpConfig.ts")).href
);

const argv = process.argv.slice(2);
function flag(name) {
  return argv.indexOf(name) >= 0;
}
function value(name, fallback) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}

// --help must be side-effect free. Before this guard, `install.mjs --help`
// performed a full install and overwrote config.
if (flag("--help") || flag("-h")) {
  console.log(`ZombieCoder install — ${PKG.name} v${PKG.version}

Usage:
  node --experimental-strip-types bin/install.mjs [options]

Modes:
  (default)              standard global install in ~/.config/opencode
  --global               explicit global install
  --dir <path>           project-local install in <path>/.opencode
  --home                 legacy OS-root install in ~/.opencode
  --config-dir <path>    self-contained install root

Options:
  --provider-url <url>   OpenAI-compatible gateway URL; "none" disables it
  --provider-id <id>     provider ID used in opencode.json
  --provider-key <key>   provider key; prefer ZOMBIECODER_PROVIDER_KEY
  --model-strategy <s>   auto | custom | free | baseline | random (default: auto)
  --fast                 free/baseline model; disables the custom provider
  --allow-slow           keep a provider even when prompt throughput is below 20 tok/s
  --no-probe-tools       skip the tool-call capability probe
  --mcp-url <url>        optional remote MCP server URL
  --no-local-mcp         skip copying/registering bundled stdio MCP servers (enabled by default)
  --origin-url <url>     optional public origin handshake URL
  --no-install           skip npm install
  --no-lsp               skip LSP server install + lsp config generation
  --opencode <mode>      auto | install | none (default: auto)
                         auto    use an existing V2 binary; never downloads
                         install download @opencode/cli when no V2 binary is found
                         none    only write config; do not look for OpenCode
  --no-opencode          same as --opencode none
  --opencode-path <bin>  use this OpenCode binary instead of PATH discovery
  --opencode-prefix <d>  npm global prefix for --opencode install
  --no-mcp-check         skip the local stdio tools/list verification
  --no-space-check       skip the free-space preflight
  --keep-cache           never clean the npm cache automatically
  --force-low-space      proceed even when the preflight says space is short
  --force-install        reinstall dependencies even when already satisfied
  --no-provider-config   skip opencode.json provider/agent merge
  --yes, --defaults      non-interactive install
  --help, -h             show this help and exit
  --version, -v          show the package version and exit
`);
  process.exit(0);
}
if (flag("--version") || flag("-v")) {
  console.log(PKG.version);
  process.exit(0);
}

const GLOBAL_DIR = path.join(
  process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"),
  "opencode",
);
const HOME_MODE = flag("--home");
const DIR_FLAG = value("--dir", null);
const CONFIG_DIR_FLAG = value("--config-dir", null);
const SELF_MODE = CONFIG_DIR_FLAG !== null;
const GLOBAL_MODE = !SELF_MODE && !HOME_MODE && (flag("--global") || DIR_FLAG === null);

// The owner's rule: one global install, every working directory underneath it.
// os.homedir() and XDG_CONFIG_HOME are resolved per platform, so no OS path is
// hardcoded. --dir keeps the old project-local shape available. --config-dir
// makes that directory the complete root (config + agents + plugins + state).
const TARGET = path.resolve(
  SELF_MODE ? CONFIG_DIR_FLAG : GLOBAL_MODE ? GLOBAL_DIR : HOME_MODE ? os.homedir() : DIR_FLAG,
);
const CONFIG_DIR = SELF_MODE || GLOBAL_MODE ? TARGET : path.join(TARGET, ".opencode");
const ZOMBIE_DIR =
  SELF_MODE || GLOBAL_MODE ? path.join(TARGET, "zombiecoder") : path.join(TARGET, ".zombiecoder");
const PLUGINS_DIR = path.join(CONFIG_DIR, "plugins");
const AGENTS_DIR = path.join(CONFIG_DIR, "agents");
const RUNTIME_ASSETS_DIR = path.join(CONFIG_DIR, "zombiecoder");
// The generated entrypoint is nested inside the plugin graph folder so the
// top-level plugins/ directory has no .ts/.js file for OpenCode's native scan.
// OpenCode loads it once through the `plugins` config key pointing at plugins/.
const ENTRY = path.join(PLUGINS_DIR, "zombiecoder", "entry.ts");
const LEGACY_ENTRY = path.join(PLUGINS_DIR, "zombiecoder.ts");
const PLUGIN_MANIFEST = path.join(PLUGINS_DIR, "package.json");
const OPENCODE_JSON = path.join(TARGET, "opencode.json");
const OPENCODE_JSONC = path.join(TARGET, "opencode.jsonc");
const ZOMBIE_CONFIG = path.join(ZOMBIE_DIR, "config.json");

// sudo installs create root-owned files that the normal user cannot update
// later. Warn instead of failing: containers legitimately run as root.
if (typeof process.getuid === "function" && process.getuid() === 0 && !process.env.ZOMBIECODER_ALLOW_ROOT) {
  console.warn(
    `[zc] WARN running as root; ${TARGET} will be owned by root. ` +
      "Run the installer as your normal user instead (set ZOMBIECODER_ALLOW_ROOT=1 to silence).",
  );
}

const DO_INSTALL = !flag("--no-install");
const DO_PROVIDER_CONFIG = !flag("--no-provider-config");
const DO_LSP = !flag("--no-lsp");
const DO_SPACE_CHECK = !flag("--no-space-check");
const KEEP_CACHE = flag("--keep-cache");
const FORCE_LOW_SPACE = flag("--force-low-space");
const FORCE_INSTALL = flag("--force-install");
const DO_MCP_CHECK = !flag("--no-mcp-check");

// --opencode is a mode, not a boolean: `auto` must never download behind the
// owner's back. `install` is the explicit download consent.
let OPENCODE_MODE;
try {
  OPENCODE_MODE = parseOpenCodeMode(value("--opencode", "auto"), flag("--no-opencode"));
} catch (error) {
  console.error(`[zc] FAIL ${String(error?.message ?? error)}`);
  process.exit(2);
}
const OPENCODE_PATH = value("--opencode-path", null);
const OPENCODE_PREFIX = value("--opencode-prefix", null);

// ---- disk preflight -----------------------------------------------------------
// A live USB can die halfway through npm and leave a tree that looks installed.
// Check before the first write; a shortfall stops with numbers, not a stack trace.
function parseSemver(text) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(text ?? "").trim());
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) } : null;
}

function satisfiesRange(version, range) {
  const v = parseSemver(version);
  if (!v) return false;
  const wanted = String(range ?? "").trim();
  if (!wanted || wanted === "*" || wanted === "latest") return true;
  if (wanted.startsWith("^")) {
    const base = parseSemver(wanted.slice(1));
    if (!base || v.major !== base.major) return false;
    if (v.minor !== base.minor) return v.minor > base.minor;
    return v.patch >= base.patch;
  }
  const exact = parseSemver(wanted);
  return Boolean(exact && v.major === exact.major && v.minor === exact.minor && v.patch === exact.patch);
}

function installedDependencyVersion() {
  try {
    const file = path.join(CONFIG_DIR, "node_modules", "@opencode", "plugin", "package.json");
    return String(JSON.parse(fs.readFileSync(file, "utf8")).version ?? "");
  } catch {
    return "";
  }
}

function nearestExistingDir(target) {
  let dir = path.resolve(target);
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return dir;
}

function freeBytesAt(target) {
  // Test seam for scripts/e2e-install.mjs: a 7 GB /tmp cannot simulate a full
  // USB. Only a plain integer is accepted; a real user has no reason to set it.
  const fake = process.env.ZOMBIECODER_FAKE_FREE_BYTES;
  if (fake && /^\d+$/.test(fake)) return Number(fake);
  try {
    const stat = fs.statfsSync(nearestExistingDir(target));
    return Number(stat.bsize) * Number(stat.bavail);
  } catch {
    return -1;
  }
}

function npmCacheDir() {
  return process.env.npm_config_cache || path.join(os.homedir(), ".npm");
}

function dirBytes(dir) {
  try {
    if (process.platform === "win32") return 0;
    const result = spawnSync("du", ["-sb", dir], { encoding: "utf8" });
    if (result.status !== 0) return 0;
    return Number(String(result.stdout).trim().split(/\s+/)[0]) || 0;
  } catch {
    return 0;
  }
}

const DEPENDENCY_RANGE = PKG.dependencies?.["@opencode/plugin"] ?? "";
const INSTALLED_DEPENDENCY = installedDependencyVersion();
const NEEDS_DEPS = DO_INSTALL && (FORCE_INSTALL || !satisfiesRange(INSTALLED_DEPENDENCY, DEPENDENCY_RANGE));
const NEEDS_LSP = DO_LSP && DO_INSTALL && resolveLspServers(CONFIG_DIR).missing.length > 0;
let NPM_CACHE = null;

if (DO_SPACE_CHECK) {
  const free = freeBytesAt(CONFIG_DIR);
  if (free < 0) {
    console.warn("[zc] free space measure করা যায়নি; disk preflight skipped.");
  } else {
    let plan = planInstallSpace({
      freeBytes: free,
      needDeps: NEEDS_DEPS,
      needLsp: NEEDS_LSP,
      cacheBytes: 0,
      keepCache: KEEP_CACHE,
      force: FORCE_LOW_SPACE,
    });
    // Only pay for measuring the cache when the first pass says space is short.
    if (plan.shortfallBytes > 0 && !KEEP_CACHE) {
      plan = planInstallSpace({
        freeBytes: free,
        needDeps: NEEDS_DEPS,
        needLsp: NEEDS_LSP,
        cacheBytes: dirBytes(npmCacheDir()),
        keepCache: KEEP_CACHE,
        force: FORCE_LOW_SPACE,
      });
    }
    for (const line of plan.messages) console.log("[zc] " + line);
    if (!plan.ok) {
      console.error("[zc] ইনস্টল বন্ধ — জায়গা যথেষ্ট নয়। উপরের বিকল্প দেখে আবার চালান।");
      process.exit(3);
    }
    if (plan.cleanCache) {
      const npm = process.platform === "win32" ? "npm.cmd" : "npm";
      const cleaned = spawnSync(npm, ["cache", "clean", "--force"], {
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        shell: process.platform === "win32",
      });
      if (cleaned.status !== 0) {
        console.warn("[zc] npm cache পরিষ্কার করা যায়নি: " + String(cleaned.stderr ?? "").trim().slice(0, 200));
      }
      const after = freeBytesAt(CONFIG_DIR);
      console.log(`[zc] cache পরিষ্কারের পর খালি ${formatMb(after)} / দরকার ≈ ${formatMb(plan.requiredBytes)}.`);
      if (after < plan.requiredBytes && !FORCE_LOW_SPACE) {
        console.error("[zc] ইনস্টল বন্ধ — cache পরিষ্কারের পরেও জায়গা কম। কিছুই লেখা হয়নি।");
        process.exit(3);
      }
      // Keep the next npm download off the USB: a temporary cache that is
      // removed when the process exits.
      NPM_CACHE = path.join(os.tmpdir(), `zombiecoder-npm-cache-${process.pid}`);
      process.on("exit", () => {
        try {
          fs.rmSync(NPM_CACHE, { recursive: true, force: true });
        } catch {
          /* cleanup is best effort */
        }
      });
    }
  }
}

// A root that was copied or unpacked read-only cannot receive a temp file even
// though the process owns it. Restore missing owner permission bits before the
// first write; a missing root is created by the scaffold step as usual.
// Imported lazily so a stale checkout refuses on its missing modules before
// Node tries to resolve installer helpers this copy does not have yet.
const { ensureOwnerWritable } = await import("./fs-permissions.mjs");
const healedRoot = ensureOwnerWritable(CONFIG_DIR);
if (healedRoot.changed > 0) {
  console.log(
    `[zc] restored owner write permissions on ${healedRoot.changed} entries under ${CONFIG_DIR}`,
  );
}
if (healedRoot.errors.length > 0) {
  console.warn(
    `[zc] could not restore owner write permissions on ${healedRoot.errors.length} entries under ${CONFIG_DIR}`,
  );
}

const FAST_MODE = flag("--fast");
const ALLOW_SLOW = flag("--allow-slow");
const PROBE_TOOLS = !flag("--no-probe-tools");
// Bundled MCP servers are configured by default so clean installs expose their
// shipped tools without a manual second step. Owners can explicitly opt out.
const WITH_LOCAL_MCP = !flag("--no-local-mcp");
const MODEL_STRATEGY_FLAG = value("--model-strategy", null);
const ALLOWED_STRATEGIES = new Set(["auto", "custom", "free", "baseline", "random"]);
if (MODEL_STRATEGY_FLAG !== null && !ALLOWED_STRATEGIES.has(String(MODEL_STRATEGY_FLAG))) {
  console.error(
    `invalid --model-strategy: ${MODEL_STRATEGY_FLAG} (use auto, custom, free, baseline or random)`,
  );
  process.exit(2);
}
const OPENAI_COMPATIBLE_PACKAGE = "@opencode/ai/providers/openai-compatible";
const DEFAULT_PROVIDER_URL = DEFAULT_CUSTOM_PROVIDER_URL;
const DEFAULT_MCP_URL = DEFAULT_MCP_URL_FROM_DEFAULTS;

function cleanUrl(input, fallback) {
  if (input === null || input === undefined) return fallback;
  const value = String(input).trim();
  if (!value || /^(none|skip|no)$/i.test(value)) return "";
  return value;
}

const providerFlag = value("--provider-url", null);
const providerIdFlag = value("--provider-id", null);
const providerKeyFlag = value("--provider-key", null);
const mcpFlag = value("--mcp-url", null);
const originFlag = value("--origin-url", null);

// Environment wins over a previous install, matching the runtime's loadConfig().
const envText = (name) => {
  const raw = process.env[name];
  const text = typeof raw === "string" ? raw.trim() : "";
  return text || null;
};
function readEnvironmentFile(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return {};
  }
  const values = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!match) continue;
    let value = match[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    values[match[1]] = value;
  }
  return values;
}

const environmentRoot = SELF_MODE || GLOBAL_MODE || HOME_MODE ? PACKAGE_ROOT : TARGET;
const environmentFile = readEnvironmentFile(path.join(environmentRoot, ".environment"));
const externalProviderKey = "EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL";
const externalProviderValue = Object.prototype.hasOwnProperty.call(process.env, externalProviderKey)
  ? String(process.env[externalProviderKey] ?? "")
  : environmentFile[externalProviderKey];
const environmentProviderApiKey = environmentFile.EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_API_KEY;
const environmentMcpUrl = environmentFile.EXTERNAL_MCP_URL;
const envProviderId = envText("ZOMBIECODER_PROVIDER_ID");
const envProviderUrl = envText("ZOMBIECODER_PROVIDER_URL");
const envMcpUrl = envText("ZOMBIECODER_MCP_URL");
const envOriginUrl = envText("ZOMBIECODER_ORIGIN_URL");

// Re-install should remember the owner's previous answer instead of silently
// resetting it to the shipped default.
function priorConfig() {
  try {
    return JSON.parse(fs.readFileSync(ZOMBIE_CONFIG, "utf8"));
  } catch {
    return {};
  }
}
const previous = priorConfig();
const initialProvider =
  providerFlag !== null
    ? cleanUrl(providerFlag, DEFAULT_PROVIDER_URL)
    : externalProviderValue !== undefined
      ? cleanUrl(externalProviderValue, "")
      : envProviderUrl ??
        (typeof previous.customProviderUrl === "string" &&
        previous.customProviderUrl !== DEFAULT_PROVIDER_URL
          ? previous.customProviderUrl
          : "");
// Per-agent model pins are opt-in and live in the seeded config. Read them at
// each use instead of caching, because the seed step runs later than this line.
function modelPinsEnabled() {
  try {
    return JSON.parse(fs.readFileSync(ZOMBIE_CONFIG, "utf8")).agentModelPins === true;
  } catch {
    return false;
  }
}

const initialMcp =
  mcpFlag !== null
    ? cleanUrl(mcpFlag, DEFAULT_MCP_URL)
    : envText("EXTERNAL_MCP_URL") ??
      envMcpUrl ??
      (typeof environmentMcpUrl === "string" && environmentMcpUrl.trim()
        ? cleanUrl(environmentMcpUrl, "")
        : null) ??
      (typeof previous.mcpUrl === "string" ? previous.mcpUrl : DEFAULT_MCP_URL);
const originProvided = originFlag !== null || envOriginUrl !== null;
const ORIGIN_URL = originProvided
  ? cleanUrl(originFlag ?? envOriginUrl, "")
  : typeof previous.originUrl === "string"
    ? previous.originUrl
    : "";

let PROVIDER_URL = initialProvider;
let MCP_URL = initialMcp;
if (FAST_MODE) PROVIDER_URL = "";
const INSTALL_MODEL_STRATEGY = MODEL_STRATEGY_FLAG ?? (PROVIDER_URL ? "auto" : "free");

// Provider identity and credential, resolved once. A flag wins, then the
// environment, then the previous install. When the owner supplies only a URL,
// the id comes from the URL host; no vendor id is shipped as a fallback.
function deriveProviderID(url) {
  try {
    const host = new URL(String(url)).hostname
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return host || "custom";
  } catch {
    return "custom";
  }
}
const explicitProviderID = String(providerIdFlag ?? envProviderId ?? "").trim();
const rememberedProviderID = PROVIDER_URL ? String(previous.customProviderID ?? "").trim() : "";
const PROVIDER_ID = PROVIDER_URL
  ? explicitProviderID || rememberedProviderID || deriveProviderID(PROVIDER_URL)
  : "";
let PROVIDER_KEY =
  providerKeyFlag !== null
    ? String(providerKeyFlag).trim()
    : (envText("EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_API_KEY") ??
      envText("ZOMBIECODER_PROVIDER_KEY") ??
      envText("ZOMBIECODER_API_KEY") ??
      (typeof environmentProviderApiKey === "string" && environmentProviderApiKey.trim()
        ? environmentProviderApiKey.trim()
        : "")) ||
      DEFAULT_CUSTOM_PROVIDER_KEY ||
      (typeof previous.customProviderApiKey === "string"
        ? previous.customProviderApiKey.trim()
        : "");

// Ask only when a human is actually there. CI and `--yes` use the flags or the
// documented defaults, so an automated install can never hang on a prompt.
const INTERACTIVE = Boolean(process.stdin.isTTY) && !flag("--yes") && !flag("--defaults");
if (INTERACTIVE) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("");
    console.log("ZombieCoder setup — press Enter to accept the bracketed value.");
    if (providerFlag === null) {
      const shown = initialProvider || "none";
      const answer = (
        await rl.question(
          `OpenAI-compatible URL [${shown}] ("none" = OpenCode free models only): `,
        )
      ).trim();
      PROVIDER_URL = cleanUrl(answer, initialProvider);
    }
    if (mcpFlag === null) {
      const shown = initialMcp || "skip";
      const answer = (await rl.question(`MCP URL [${shown}]: `)).trim();
      MCP_URL = cleanUrl(answer, initialMcp);
    }
    console.log("");
  } finally {
    rl.close();
  }
}

const report = {
  target: TARGET,
  mode: SELF_MODE || GLOBAL_MODE ? "global" : HOME_MODE ? "home" : "project",
  steps: [],
};
let mcpProbe = null;
let providerProbe = null;
let chatProbe = null;
let toolProbe = null;
let providerSlow = false;
let providerReachable = false;
let candidates = [];
let installAssignment = {};
// The agent that owns the interactive session keeps the model selected in the
// OpenCode UI, so no model pin is ever written for it.
let mainAgentID = "zombiecoder";

async function step(name, fn) {
  try {
    const detail = await fn();
    report.steps.push({ step: name, ok: true, detail: typeof detail === "string" ? detail : undefined });
    return detail;
  } catch (error) {
    const message = redact(String(error?.message ?? error));
    report.steps.push({ step: name, ok: false, error: message });
    console.error(`  FAIL  ${name}: ${message}`);
    return undefined;
  }
}

function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (error) {
    if (error?.code === "EACCES" || error?.code === "EPERM") {
      throw new Error(
        `cannot write ${dir} (${error.code}). If an earlier sudo install created it, ` +
          `fix ownership first: sudo chown -R "$USER" "${dir}" — then run the installer as your normal user.`,
      );
    }
    throw error;
  }
}

// OpenCode configs are often symlinks: ~/.config/opencode/opencode.json points at
// ~/.opencode/opencode.json on a shared install. Renaming tmp onto the link path
// replaces the link with a real file, silently forking the config into two roots
// that drift apart. Write through the link instead.
function resolveWriteTarget(file) {
  try {
    if (fs.lstatSync(file).isSymbolicLink()) return fs.realpathSync(file);
  } catch {
    /* missing file: the caller's path is the target */
  }
  return file;
}

function writeIfChanged(file, content) {
  const target = resolveWriteTarget(file);
  ensureDir(path.dirname(target));
  const current = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;
  if (current === content) return false;
  // Preserve an existing mode: opencode.json and zombiecoder/config.json carry
  // the provider key and must not become world-readable after an install.
  let mode = 0o644;
  try {
    if (fs.existsSync(target)) mode = fs.statSync(target).mode & 0o777;
  } catch {
    /* keep the default */
  }
  const tmp = target + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, content, { encoding: "utf8", mode });
  fs.renameSync(tmp, target);
  return true;
}

function secureSecretFile(file) {
  // POSIX mode 600; on Windows chmod is best-effort and may be a no-op.
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best effort */
  }
}

function mergeJson(file, patch) {
  const existing = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const merged = { ...existing, ...patch };
  merged.dependencies = { ...(existing.dependencies ?? {}), ...(patch.dependencies ?? {}) };
  merged.scripts = { ...(existing.scripts ?? {}), ...(patch.scripts ?? {}) };
  writeIfChanged(file, JSON.stringify(merged, null, 2) + "\n");
  return merged;
}

// A git checkout may carry executable bits from the author's machine (or an
// umask 000 shell). Installed runtime files are read-only data, so normalize
// them: 0644 files, 0755 directories. Best effort on Windows.
function normalizeModes(dir, fileMode = 0o644, dirMode = 0o755) {
  let files = 0;
  const walk = (current) => {
    try {
      fs.chmodSync(current, dirMode);
    } catch {
      /* best effort */
    }
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        try {
          fs.chmodSync(full, fileMode);
          files += 1;
        } catch {
          /* best effort */
        }
      }
    }
  };
  walk(dir);
  return files;
}

function listMcpServers(root) {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ name: entry.name, entry: path.join(root, entry.name, "server.mjs") }))
    .filter((server) => fs.existsSync(server.entry))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function listFiles(dir, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + "/" + e.name : e.name;
    if (e.isDirectory()) out.push(...listFiles(path.join(dir, e.name), r));
    else out.push(r);
  }
  return out;
}

// A self-contained ~/.opencode install still needs the global loader at
// ~/.config/opencode. Make that loader point at one copy instead of leaving
// stale regular files behind. Only the documented default root is linked.
// Windows symlinks need Developer Mode/Administrator; a junction needs neither.
// If even a junction is denied, copy instead so the install still completes.
// Linux/macOS keep real symlinks. The step detail reports any copies so a stale
// copy after an update is visible instead of silently wrong.
function linkEntry(source, link) {
  const isDir = fs.statSync(source).isDirectory();
  try {
    fs.symlinkSync(
      source,
      link,
      isDir ? (process.platform === "win32" ? "junction" : "dir") : "file",
    );
    return "symlink";
  } catch {
    if (isDir) {
      try {
        fs.symlinkSync(source, link, "junction");
        return "junction";
      } catch {
        /* fall through to copy */
      }
    }
    try {
      fs.cpSync(source, link, { recursive: true, force: true });
      return "copy";
    } catch (copyError) {
      throw new Error(
        `cannot link or copy ${source} -> ${link}: ${copyError?.message ?? copyError}. ` +
          `Check ownership of ${path.dirname(link)} (sudo chown -R "$USER" ...), ` +
          "or enable symlinks with Windows Developer Mode.",
      );
    }
  }
}

function linkSelfContainedGlobal() {
  if (!SELF_MODE) return "skipped (not --config-dir)";
  const selfRoot = path.resolve(TARGET);
  const defaultSelfRoot = path.resolve(path.join(os.homedir(), ".opencode"));
  if (selfRoot !== defaultSelfRoot) return "skipped (not the default ~/.opencode root)";
  const globalDir = path.resolve(GLOBAL_DIR);
  if (globalDir === selfRoot) return "not needed (target is the global directory)";

  ensureDir(globalDir);
  // `plugins` is deliberately not linked: OpenCode scans both config roots, so a
  // plugins symlink makes it discover the same file twice and fail the second with
  // "Duplicate plugin ID". The self-contained root keeps the only plugin entry.
  // `skills` is one root: the stale ~/.config/opencode copy is moved to
  // The documented global path points at the canonical install root. Two
  // real skill trees made the audit count and the loaded set disagree.
  const items = ["opencode.json", "agents", "skills", "zombiecoder", "node_modules", "package.json"];
  const linked = [];
  const modes = [];
  for (const item of items) {
    const source = path.join(selfRoot, item);
    if (!fs.existsSync(source)) continue;
    const link = path.join(globalDir, item);
    let current = null;
    try {
      current = fs.readlinkSync(link);
    } catch {
      /* regular file/directory or absent */
    }
    if (current && path.resolve(path.dirname(link), current) === source) {
      linked.push(item);
      modes.push("symlink");
      continue;
    }
    if (fs.existsSync(link) || current) {
      fs.rmSync(link, { recursive: true, force: true });
    }
    modes.push(linkEntry(source, link));
    linked.push(item);
  }
  const copied = modes.filter((mode) => mode === "copy").length;
  const suffix = copied
    ? ` (${copied} copied: symlink not permitted — enable Developer Mode, or re-run the installer after every update)`
    : "";
  return `${linked.length} linked: ${linked.sort().join(", ")}${suffix}`;
}

// OpenCode reads both ~/.config/opencode and ~/.opencode when both exist. MCP
// servers are keyed by name there, so an old 5-tool copy in the other root can
// win and hide a newly added tool. Update the generated copy; do not edit or
// delete the owner's config.
function alternateConfigRoot() {
  const current = path.resolve(CONFIG_DIR);
  const globalRoot = path.resolve(GLOBAL_DIR);
  const homeRoot = path.resolve(path.join(os.homedir(), ".opencode"));
  if (current === globalRoot && globalRoot !== homeRoot) {
    return { root: homeRoot, label: "legacy --home install" };
  }
  if (current === homeRoot && globalRoot !== homeRoot) {
    return { root: globalRoot, label: "global install" };
  }
  return null;
}

function syncAlternateMcpCopy() {
  return "skipped (legacy alternate root not synchronized; canonical install owns MCP)";
}

// Within this root, the top-level plugins/zombiecoder.ts from an earlier
// installer is discovered natively next to the configured nested entrypoint.
// Remove only our generated file, never a hand-written plugin.
function retireLegacyTopLevelEntry() {
  if (!fs.existsSync(LEGACY_ENTRY)) return "not found";
  let text = "";
  try {
    text = fs.readFileSync(LEGACY_ENTRY, "utf8");
  } catch {
    return "kept (unreadable)";
  }
  if (!text.includes("GENERATED by zombiecoder-opencode")) return "kept (not generated)";
  const backupRoot = path.join(CONFIG_DIR, ".backups");
  ensureDir(backupRoot);
  const stamp = `${Date.now()}-${process.pid}`;
  let backup = path.join(backupRoot, `legacy-top-level-${stamp}`);
  let suffix = 0;
  while (fs.existsSync(backup)) backup = path.join(backupRoot, `legacy-top-level-${stamp}-${++suffix}`);
  ensureDir(backup);
  fs.cpSync(LEGACY_ENTRY, path.join(backup, "zombiecoder.ts"));
  fs.rmSync(LEGACY_ENTRY, { force: true });
  return `retired plugins/zombiecoder.ts (backup ${path.relative(CONFIG_DIR, backup)})`;
}

// One plugin must load once. A global install and an old --home install both put
// a loader on OpenCode's plugin path; the second registration fails with
// "Duplicate plugin ID: zombiecoder". Retire only a generated entry in the other
// root so a hand-written file is never touched. The rest of the old root stays
// where it is: this removes the duplicate loader, not the user's config or state.
function retireLegacyDuplicateEntry() {  const installRoot = path.resolve(CONFIG_DIR);
  const defaultHome = path.resolve(path.join(os.homedir(), ".opencode"));
  const other = GLOBAL_MODE
    ? { root: defaultHome, label: "legacy --home install" }
    : HOME_MODE
      ? { root: path.resolve(GLOBAL_DIR), label: "global install" }
      : SELF_MODE && path.resolve(TARGET) === defaultHome
        ? { root: path.resolve(GLOBAL_DIR), label: "global install" }
        : SELF_MODE && path.resolve(TARGET) === path.resolve(GLOBAL_DIR)
          ? { root: defaultHome, label: "legacy --home install" }
          : null;
  if (!other) return "skipped (project or non-default self-contained install)";
  if (other.root === installRoot) return "not needed (same root)";
  const otherLegacyEntry = path.join(other.root, "plugins", "zombiecoder.ts");
  const otherNestedEntry = path.join(other.root, "plugins", "zombiecoder", "entry.ts");
  const otherEntry = fs.existsSync(otherLegacyEntry)
    ? otherLegacyEntry
    : fs.existsSync(otherNestedEntry)
      ? otherNestedEntry
      : null;
  if (!otherEntry) return `not found (${other.label})`;

  let text = "";
  try {
    text = fs.readFileSync(otherEntry, "utf8");
  } catch {
    return `kept (unreadable: ${other.label})`;
  }
  if (!text.includes("GENERATED by zombiecoder-opencode")) {
    return `kept (not generated: ${other.label})`;
  }

  const installPlugins = path.join(installRoot, "plugins");
  const otherPlugins = path.join(other.root, "plugins");
  const isLink = (target) => {
    try {
      return fs.lstatSync(target).isSymbolicLink();
    } catch {
      return false;
    }
  };
  const removeGenerated = (source) => {
    fs.rmSync(source, { recursive: true, force: true });
  };
  const legacyEntry = path.join(otherPlugins, "zombiecoder.ts");
  const legacyGraph = path.join(otherPlugins, "zombiecoder");
  const legacyManifest = path.join(otherPlugins, "package.json");
  const isOwnManifest = (file) => {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      const target = parsed?.exports?.["."];
      return (
        (parsed?.name === "zombiecoder-local-plugin" ||
          parsed?.name === "zombiecoder-local-plugin-next") &&
        (target === "./zombiecoder.ts" || target === "./zombiecoder/entry.ts")
      );
    } catch {
      return false;
    }
  };
  if (
    fs.existsSync(legacyEntry) ||
    fs.existsSync(legacyGraph) ||
    isLink(otherPlugins) ||
    (fs.existsSync(legacyManifest) && isOwnManifest(legacyManifest))
  ) {
    const backupRoot = path.join(other.root, ".backups");
    ensureDir(backupRoot);
    let backup = path.join(backupRoot, `duplicate-plugin-${Date.now()}-${process.pid}`);
    let suffix = 0;
    while (fs.existsSync(backup)) backup = path.join(backupRoot, `duplicate-plugin-${Date.now()}-${process.pid}-${++suffix}`);
    ensureDir(backup);
    if (isLink(otherPlugins)) {
      fs.writeFileSync(path.join(backup, "plugins.symlink"), fs.readlinkSync(otherPlugins) + "\\n");
    }
    if (isLink(installPlugins)) {
      fs.writeFileSync(path.join(backup, "install-plugins.symlink"), fs.readlinkSync(installPlugins) + "\n");
    }
    if (fs.existsSync(legacyEntry)) fs.cpSync(legacyEntry, path.join(backup, "zombiecoder.ts"));
    if (fs.existsSync(legacyGraph)) fs.cpSync(legacyGraph, path.join(backup, "zombiecoder"), { recursive: true });
    if (fs.existsSync(legacyManifest) && isOwnManifest(legacyManifest)) {
      fs.cpSync(legacyManifest, path.join(backup, "package.json"));
    }
  }

  let sameFile = false;
  try {
    sameFile = fs.realpathSync(otherEntry) === fs.realpathSync(ENTRY);
  } catch {
    /* separate files: retire below */
  }
  let samePluginsDir = false;
  try {
    samePluginsDir = fs.realpathSync(otherPlugins) === fs.realpathSync(installPlugins);
  } catch {
    /* separate dirs: retire below */
  }

  if (samePluginsDir || sameFile) {
    if (isLink(installPlugins)) {
      // The install root reaches the other root through a symlink, so OpenCode
      // sees the same plugin graph under two paths. Make the install root real
      // and copy the current graph (including the nested entrypoint) into it.
      const realPlugins = fs.realpathSync(installPlugins);
      removeGenerated(installPlugins);
      ensureDir(installPlugins);
      for (const item of ["zombiecoder", "package.json"]) {
        const source = path.join(realPlugins, item);
        if (!fs.existsSync(source)) continue;
        fs.cpSync(source, path.join(installPlugins, item), { recursive: true, force: true });
      }
    } else if (isLink(otherPlugins)) {
      // Only the other root has the symlink; remove that path, keep the real install.
      removeGenerated(otherPlugins);
      return `retired duplicate loader (${other.label} plugins symlink)`;
    } else if (sameFile) {
      // Same inode without a symlink: moving a hardlink is safe, but a bind mount
      // would remove the only copy. Leave it for a human instead of guessing.
      return `kept (same file, no symlink: check ${other.label} manually)`;
    } else {
      return `kept (same plugins directory, no symlink: check ${other.label} manually)`;
    }
  }

  const moved = [];
  for (const item of ["zombiecoder.ts", "zombiecoder"]) {
    const source = path.join(otherPlugins, item);
    if (!fs.existsSync(source)) continue;
    removeGenerated(source);
    moved.push(item);
  }
  if (fs.existsSync(legacyManifest) && isOwnManifest(legacyManifest)) {
    removeGenerated(legacyManifest);
    moved.push("package.json");
  }
  if (moved.length === 0) return `kept (nothing to move: ${other.label})`;
  return `retired ${moved.join(", ")} from ${other.label}`;
}

// OpenAI-compatible gateways disagree about the envelope. A `data` array of ids is
// the one thing every implementation returns, so that is what we accept.
async function probeProviderModels(url, timeoutMs = 5000, apiKey = "") {
  const base = String(url).replace(/\/+$/, "");
  const target = base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`;
  const headers = {};
  if (String(apiKey).trim()) headers.authorization = `Bearer ${String(apiKey).trim()}`;
  try {
    const response = await fetch(target, {
      signal: AbortSignal.timeout(timeoutMs),
      headers,
    });
    if (!response.ok) return { ok: false, url: target, models: [], error: `HTTP ${response.status}` };
    const body = await response.json();
    if (!Array.isArray(body?.data)) {
      return { ok: false, url: target, models: [], error: "response has no data[]" };
    }
    const models = body.data.map((m) => m?.id).filter((id) => typeof id === "string");
    return { ok: true, url: target, models, error: models.length ? undefined : "empty model list" };
  } catch (error) {
    return { ok: false, url: target, models: [], error: String(error?.message ?? error) };
  }
}

function chatEndpoint(url) {
  const base = String(url).replace(/\/+$/, "");
  return base.endsWith("/v1") ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
}

// /v1/models only proves that a gateway is alive. It does not prove that the
// model can answer, that tools work, or that prompt processing is fast enough
// for an agent. The installer probes all three and records the evidence.
async function probeChatCompletion(url, model, apiKey = "", timeoutMs = 30000) {
  const target = chatEndpoint(url);
  const headers = { "content-type": "application/json" };
  if (String(apiKey).trim()) headers.authorization = `Bearer ${String(apiKey).trim()}`;
  const started = Date.now();
  try {
    const response = await fetch(target, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Reply with exactly: pong" }],
        max_tokens: 8,
        temperature: 0,
      }),
    });
    const text = await response.text();
    const ms = Date.now() - started;
    if (!response.ok) {
      return { ok: false, status: response.status, ms, model, error: `HTTP ${response.status}: ${text.slice(0, 200)}` };
    }
    let body = {};
    try {
      body = JSON.parse(text);
    } catch {
      return { ok: false, status: response.status, ms, model, error: "response is not JSON" };
    }
    const message = body?.choices?.[0]?.message;
    const content = typeof message?.content === "string" ? message.content.trim() : "";
    const usage = body?.usage ?? {};
    const timings = body?.timings ?? {};
    // Prefer the server's prompt-processing counters. `usage.prompt_tokens` can
    // include cached tokens, which makes a slow CPU model look fast on a warm
    // cache. `timings.prompt_n` is the work that actually happened this call.
    const promptTokens = Number(timings.prompt_n ?? usage.prompt_tokens ?? 0) || 0;
    const promptMs = Number(timings.prompt_ms ?? 0) || 0;
    const tokensPerSecond =
      promptTokens > 0 && promptMs > 0
        ? promptTokens / (promptMs / 1000)
        : promptTokens > 0 && ms > 0
          ? promptTokens / (ms / 1000)
          : null;
    return {
      ok: content.length > 0,
      status: response.status,
      ms,
      model,
      contentBytes: content.length,
      promptTokens,
      promptMs,
      tokensPerSecond: tokensPerSecond === null ? null : Math.round(tokensPerSecond * 10) / 10,
      error: content.length > 0 ? undefined : "empty assistant content",
    };
  } catch (error) {
    return {
      ok: false,
      status: null,
      ms: Date.now() - started,
      model,
      error: String(error?.message ?? error),
    };
  }
}

async function probeToolCall(url, model, apiKey = "", timeoutMs = 45000) {
  const target = chatEndpoint(url);
  const headers = { "content-type": "application/json" };
  if (String(apiKey).trim()) headers.authorization = `Bearer ${String(apiKey).trim()}`;
  const started = Date.now();
  try {
    const response = await fetch(target, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Use get_time. Do not explain." }],
        tools: [
          {
            type: "function",
            function: {
              name: "get_time",
              description: "Get the current time",
              parameters: { type: "object", properties: {}, required: [] },
            },
          },
        ],
        tool_choice: "auto",
        max_tokens: 32,
        temperature: 0,
      }),
    });
    const text = await response.text();
    const ms = Date.now() - started;
    if (!response.ok) {
      return { ok: false, status: response.status, ms, model, error: `HTTP ${response.status}: ${text.slice(0, 200)}` };
    }
    let body = {};
    try {
      body = JSON.parse(text);
    } catch {
      return { ok: false, status: response.status, ms, model, error: "response is not JSON" };
    }
    const message = body?.choices?.[0]?.message;
    const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
    const names = calls
      .map((call) => call?.function?.name)
      .filter((name) => typeof name === "string");
    return {
      ok: names.length > 0,
      status: response.status,
      ms,
      model,
      tools: names,
      error: names.length > 0 ? undefined : "model did not return a tool call",
    };
  } catch (error) {
    return {
      ok: false,
      status: null,
      ms: Date.now() - started,
      model,
      error: String(error?.message ?? error),
    };
  }
}

function providerEntry(baseURL, modelIDs, apiKey = "", tools = true) {
  const models = {};
  for (const id of modelIDs) {
    models[id] = {
      name: id,
      capabilities: { tools: Boolean(tools), input: ["text"], output: ["text"] },
      cost: { input: 0, output: 0 },
    };
  }
  const settings = { baseURL };
  if (String(apiKey).trim()) settings.apiKey = String(apiKey).trim();
  return {
    name: defaults.DEFAULT_PROVIDER_NAME,
    package: OPENAI_COMPATIBLE_PACKAGE,
    settings,
    models,
  };
}

console.log("=".repeat(72));
console.log(`ZombieCoder install — ${PKG.name} v${PKG.version}`);
console.log(
  `target: ${TARGET}  [${
    SELF_MODE
      ? "self-contained config root"
      : GLOBAL_MODE
        ? "global OpenCode config"
        : HOME_MODE
          ? `${process.platform} home/.opencode`
          : "project .opencode"
  }]`,
);
console.log("=".repeat(72));

// ---- 0. OpenCode runtime -----------------------------------------------------
// The config below is V2 (`mcp.servers`, V2 agent shape). Pointing it at V1
// (package opencode-ai) produces a config the running binary silently ignores.
// `auto` only reuses an existing V2 binary; downloading needs `install`.
let opencodeInfo = null;
await step("ensure OpenCode runtime", () => {
  if (OPENCODE_MODE === "none") return "skipped (--opencode none)";

  const runVersion = (binary) => {
    let lastError = "no output";
    // A concurrent install/test run can catch the CLI mid-startup and return an
    // empty line with exit 0. One short retry separates that from a broken
    // binary; the final error carries the real output instead of a bare guess.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const probe = spawnSync(binary, ["--version"], {
        encoding: "utf8",
        timeout: 20000,
        shell: process.platform === "win32" && /\.cmd$/i.test(binary),
      });
      if (probe.error) {
        lastError = String(probe.error.message ?? probe.error);
      } else {
        const output = `${probe.stdout ?? ""}\n${probe.stderr ?? ""}`.trim();
        if (probe.status !== 0) {
          lastError = `exited ${probe.status}: ${output || "(no output)"}`;
        } else if (parseOpenCodeVersion(output)) {
          return { output };
        } else {
          lastError = `exited 0 with unparseable output: ${JSON.stringify(output)}`;
        }
      }
      if (attempt === 0) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
      }
    }
    return { error: lastError };
  };

  const accept = (binary) => {
    const versionRun = runVersion(binary);
    const info = inspectVersion(binary, () => versionRun.output ?? "");
    if (!info.found) {
      const raw = String(versionRun.output ?? "").trim();
      return {
        error: `could not read a version from ${binary} --version${
          versionRun.error
            ? ` (${versionRun.error})`
            : raw
              ? ` (raw output: ${JSON.stringify(raw.slice(0, 200))})`
              : " (no output)"
        }`,
      };
    }
    if (info.major < 2) {
      return {
        error:
          `found OpenCode ${info.version} (V1) at ${binary}. This installer writes V2 config ` +
          `and refuses to point it at V1; install @opencode/cli (not opencode-ai) or ` +
          `use --opencode install.`,
      };
    }
    opencodeInfo = info;
    return { info };
  };

  let binary = OPENCODE_PATH;
  if (binary) {
    if (!fs.existsSync(binary)) {
      throw new Error(`--opencode-path does not exist: ${binary}`);
    }
    const checked = accept(binary);
    if (checked.error) throw new Error(checked.error);
    return `using ${checked.info.version} at ${binary} (--opencode-path)`;
  }

  binary = findOpenCodeBinary({ home: os.homedir(), env: process.env });
  if (binary) {
    const checked = accept(binary);
    if (!checked.error) return `using existing ${checked.info.version} at ${binary}`;
    // A binary on PATH that cannot report a version is broken, not absent.
    throw new Error(checked.error);
  }

  if (OPENCODE_MODE === "auto") {
    return (
      "not found (V2 config written); install @opencode/cli or rerun with " +
      "--opencode install, or --opencode none to silence this check"
    );
  }

  // Explicit download consent. npm is the documented V2 install method that
  // works on every platform this installer supports.
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const npmPrefix = () => {
    const result = spawnSync(npm, ["prefix", "-g"], {
      encoding: "utf8",
      timeout: 30000,
      shell: process.platform === "win32",
    });
    return String(result.stdout ?? "").trim() || null;
  };
  const prefix = OPENCODE_PREFIX ?? npmPrefix();
  const args = npmInstallArgs(prefix);
  const install = spawnSync(npm, args, {
    encoding: "utf8",
    timeout: 300000,
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (install.error) throw new Error(`npm install failed: ${String(install.error.message ?? install.error)}`);
  if (install.status !== 0) {
    const tail = String(install.stderr || install.stdout || "").trim().split("\n").slice(-4).join(" ");
    throw new Error(`npm exited ${install.status} while installing ${OPENCODE_PACKAGE}: ${tail}`);
  }

  const exe = process.platform === "win32" ? "opencode.cmd" : "opencode";
  const candidates = [
    prefix ? path.join(prefix, "bin", exe) : null,
    prefix ? path.join(prefix, exe) : null,
  ].filter(Boolean);
  binary = candidates.find((file) => fs.existsSync(file)) ?? findOpenCodeBinary({ home: os.homedir(), env: process.env });
  if (!binary) {
    throw new Error(
      `installed ${OPENCODE_PACKAGE} but no binary found under ${prefix || "npm prefix"}; ` +
        `add it to PATH or pass --opencode-path`,
    );
  }
  const checked = accept(binary);
  if (checked.error) throw new Error(checked.error);
  return `installed ${checked.info.version} at ${binary}`;
});

// ---- 1. scaffold ---------------------------------------------------------------
await step("scaffold install root", () => {
  // Project skills are created by the plugin's first setup, not by the global
  // installer. The global install only seeds the runtime catalog.
  for (const d of [TARGET, CONFIG_DIR, PLUGINS_DIR, AGENTS_DIR, ZOMBIE_DIR]) ensureDir(d);
  return [
    path.relative(TARGET, CONFIG_DIR) || ".",
    path.relative(TARGET, PLUGINS_DIR),
    path.relative(TARGET, AGENTS_DIR),
    path.relative(TARGET, ZOMBIE_DIR),
  ].join(", ");
});

// ---- 2. copy the runtime import graph -----------------------------------------
const pluginFolder = path.join(PLUGINS_DIR, "zombiecoder");
await step("copy plugin source graph", () => {
  const entries = ["plugin.ts", "roster.ts", "agents", "zombie"];
  ensureDir(pluginFolder);
  for (const entry of entries) {
    const from = path.join(PACKAGE_ROOT, "src", entry);
    if (!fs.existsSync(from)) throw new Error(`missing source entry: src/${entry}`);
    // Session state, git metadata and installed dependencies never belong in
    // the copied graph. A working checkout can carry `.zombiecoder` (SSOT,
    // syllabus, memory); copying it installed a second copy of project state.
    fs.cpSync(from, path.join(pluginFolder, entry), {
      recursive: true,
      force: true,
      filter: (source) => {
        const parts = path.relative(PACKAGE_ROOT, source).split(path.sep);
        return !parts.some(
          (part) =>
            part === ".zombiecoder" ||
            part === ".git" ||
            part === "node_modules" ||
            part === ".DS_Store",
        );
      },
    });
  }
  const normalized = normalizeModes(pluginFolder);
  const files = listFiles(pluginFolder);
  return `${files.length} files: ${files.sort().join(", ")} (${normalized} modes normalized to 0644)`;
});

// ---- 2b. runtime assets ------------------------------------------------------
// These are not imported by plugin.ts, but the evidence gate, model mapper,
// scanner and TLS template must travel with the install instead of staying only
// in the source checkout.
await step("copy runtime assets", () => {
  const assets = [
    ["model.mjs", "model.mjs", 0o755],
    ["tools/evidence_gate.py", "tools/evidence_gate.py", 0o755],
    ["tools/hulia_100c.py", "tools/hulia_100c.py", 0o755],
    ["tools/origin_profile.py", "tools/origin_profile.py", 0o755],
    ["tools/render_nginx.py", "tools/render_nginx.py", 0o755],
    ["tools/tls_verify.py", "tools/tls_verify.py", 0o755],
    ["tls/nginx.conf.template", "tls/nginx.conf.template", 0o644],
    ["docs/SKILL-LIBRARY.md", "docs/SKILL-LIBRARY.md", 0o644],
    ["docs/skill-map.md", "docs/skill-map.md", 0o644],
    ["doc/identity.js", "docs/identity.js", 0o644],
    ["doc/ethics.js", "docs/ethics.js", 0o644],
    ["doc/runtime-operations.js", "docs/runtime-operations.js", 0o644],
    ["doc/index.js", "docs/index.js", 0o644],
  ];
  ensureDir(RUNTIME_ASSETS_DIR);
  for (const [fromRel, toRel, mode] of assets) {
    const from = path.join(PACKAGE_ROOT, fromRel);
    if (!fs.existsSync(from)) throw new Error(`missing runtime asset: ${fromRel}`);
    const to = path.join(RUNTIME_ASSETS_DIR, toRel);
    ensureDir(path.dirname(to));
    fs.copyFileSync(from, to);
    fs.chmodSync(to, mode);
  }

  // Research corpora are documentation, not prompts, but agents retrieve them on
  // demand from the installed docs tree. Copy every markdown file so the corpus
  // stays available offline with the runtime.
  const expected = new Set(assets.map(([, toRel]) => toRel));
  const researchSource = path.join(PACKAGE_ROOT, "docs", "skills-research");
  if (fs.existsSync(researchSource)) {
    for (const name of fs.readdirSync(researchSource)) {
      if (!name.endsWith(".md")) continue;
      const to = path.join(RUNTIME_ASSETS_DIR, "docs", "skills-research", name);
      ensureDir(path.dirname(to));
      fs.copyFileSync(path.join(researchSource, name), to);
      fs.chmodSync(to, 0o644);
      expected.add(`docs/skills-research/${name}`);
    }
  }

  // Seed the runtime skill catalog. The plugin copies only the skills a project
  // needs; keeping the full catalog here means setup is offline and fast.
  const skillSource = path.join(PACKAGE_ROOT, "docs", "skills");
  const skillTarget = path.join(RUNTIME_ASSETS_DIR, "skills-catalog");
  let skillFiles = 0;
  if (fs.existsSync(skillSource)) {
    ensureDir(skillTarget);
    for (const entry of fs.readdirSync(skillSource, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      fs.copyFileSync(path.join(skillSource, entry.name), path.join(skillTarget, entry.name));
      fs.chmodSync(path.join(skillTarget, entry.name), 0o644);
      expected.add(`skills-catalog/${entry.name}`);
      skillFiles += 1;
    }
  }

  // Reinstall reconciliation. The pack owns only the files it wrote last time:
  // the manifest records them, and only a file that was installed before and is
  // no longer shipped is removed. A hand-written doc, tool, catalog entry or
  // native skill is never touched — that is the difference between an update and
  // data loss. The retired `100c` template is removed even on a manifest-less
  // install because it carried a private gateway URL.
  const manifestPath = path.join(RUNTIME_ASSETS_DIR, ".install-assets.json");
  const retired = new Set(["docs/100c-runtime-template.md"]);
  let previous = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (Array.isArray(parsed?.files)) {
      previous = parsed.files.filter((item) => typeof item === "string");
    }
  } catch {
    /* first install, or a manifest from an older run: fall back to retired */
  }
  const pruned = [];
  for (const rel of new Set([...retired, ...previous])) {
    if (expected.has(rel)) continue;
    if (!/^(docs|tools|tls|skills-catalog)\//.test(rel)) continue;
    const file = path.join(RUNTIME_ASSETS_DIR, rel);
    if (!fs.existsSync(file)) continue;
    fs.rmSync(file, { force: true });
    pruned.push(rel);
  }
  const pruneEmpty = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      pruneEmpty(full);
      try {
        fs.rmdirSync(full);
      } catch {
        /* still has files */
      }
    }
  };
  for (const dir of ["docs", "tools", "tls", "skills-catalog"]) {
    const full = path.join(RUNTIME_ASSETS_DIR, dir);
    if (fs.existsSync(full)) pruneEmpty(full);
  }
  writeIfChanged(
    manifestPath,
    `${JSON.stringify({ version: 1, files: [...expected].sort() }, null, 2)}\n`,
  );
  const prunedNote = pruned.length
    ? `, pruned ${pruned.length} retired: ${pruned.sort().join(", ")}`
    : "";
  return `${assets.length + skillFiles} files -> ${path.relative(TARGET, RUNTIME_ASSETS_DIR)}/{docs,tools,tls,model.mjs,skills-catalog}${prunedNote}`;
});

// ---- 2b-2. native skills ------------------------------------------------------
// OpenCode V2 discovers `<config>/skills/<name>/SKILL.md` itself, in every
// working directory. Seed the bundled catalog here so a fresh install has the
// skills without waiting for a project's first setup; `skill_catalog`
// action=install later writes the same folder for a named skill.
await step("seed native skills", async () => {
  const { SKILL_CATALOG, catalogDir, installNativeSkill } = await import(
    pathToFileURL(path.join(PACKAGE_ROOT, "src", "zombie", "skillCatalog.ts")).href
  );
  const { nativeSkillsDir } = await import(
    pathToFileURL(path.join(PACKAGE_ROOT, "src", "zombie", "paths.ts")).href
  );
  const cache = catalogDir(CONFIG_DIR);
  const created = [];
  const present = [];
  const missing = [];
  const failed = [];
  for (const spec of SKILL_CATALOG) {
    const source = path.join(cache, spec.file);
    if (!fs.existsSync(source)) {
      missing.push(spec.id);
      continue;
    }
    const result = installNativeSkill(CONFIG_DIR, spec.id, source);
    if (result.error) failed.push(`${spec.id}: ${result.error}`);
    else if (result.nativeCopied) created.push(spec.id);
    else present.push(spec.id);
  }
  if (failed.length) throw new Error(`native skill write failed: ${failed.join("; ")}`);
  if (created.length + present.length === 0) throw new Error("no native skills seeded");
  return `${created.length} new, ${present.length} existing, ${missing.length} missing source -> ${path.relative(
    TARGET,
    nativeSkillsDir(CONFIG_DIR),
  )}/ (${SKILL_CATALOG.length} catalog)`;
});

// ---- 2c. bundled in-repo MCP servers -----------------------------------------
// These shipped servers are configured by default for clean installs.
// --no-local-mcp is the explicit opt-out.
await step("copy MCP servers", () => {
  if (!WITH_LOCAL_MCP) return "skipped (--no-local-mcp)";
  const source = path.join(PACKAGE_ROOT, "mcp");
  if (!fs.existsSync(source)) return "none (this package has no mcp/ directory)";
  const target = path.join(CONFIG_DIR, "mcp");
  fs.cpSync(source, target, {
    recursive: true,
    force: true,
    filter: (entry) => {
      const parts = entry.split(path.sep);
      return !parts.includes("node_modules") && !parts.includes(".git");
    },
  });
  const servers = listMcpServers(target);
  if (servers.length === 0) return "0 server(s) with server.mjs";
  return `${servers.length} server(s) -> mcp/: ${servers.map((server) => server.name).join(", ")}`;
});

// Do not synchronize generated or legacy MCP files from alternate roots.
// The canonical fresh install owns the MCP surface for this working directory.
if (WITH_LOCAL_MCP) {
  await step("isolate alternate MCP root", syncAlternateMcpCopy);
} else {
  report.steps.push({
    step: "isolate alternate MCP root",
    ok: true,
    detail: "skipped (--no-local-mcp)",
  });
}

// ---- 3. declare the dependency ------------------------------------------------
await step("declare @opencode/plugin dependency", () => {
  const file = path.join(CONFIG_DIR, "package.json");
  const dep = PKG.dependencies?.["@opencode/plugin"] ?? "beta";
  const merged = mergeJson(file, {
    name: "zombiecoder-opencode-runtime",
    version: PKG.version,
    private: true,
    type: "module",
    dependencies: { "@opencode/plugin": dep },
  });
  return `${path.relative(TARGET, file)} -> @opencode/plugin@${merged.dependencies["@opencode/plugin"]}`;
});

// ---- 4. npm install ----------------------------------------------------------
if (DO_INSTALL && !NEEDS_DEPS) {
  report.steps.push({
    step: "npm install",
    ok: true,
    detail: `already satisfied (@opencode/plugin ${INSTALLED_DEPENDENCY}); skipped (--force-install to redo)`,
  });
} else if (DO_INSTALL) {
  await step("npm install", () => {
    // Windows resolves npm through npm.cmd, and spawning a .cmd file needs a
    // shell. Without this, a fresh Windows install fails here.
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const args = ["install", "--no-audit", "--no-fund", "--omit=dev", "--prefer-offline"];
    if (NPM_CACHE) args.push("--cache", NPM_CACHE);
    const result = spawnSync(npm, args, {
      cwd: CONFIG_DIR,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    const installedPlugin = path.join(CONFIG_DIR, "node_modules", "@opencode", "plugin");
    if (result.error || result.status !== 0) {
      // A failed registry call must not destroy an install that already works.
      // Keep the resolvable dependency and report the degradation instead of
      // leaving the user with a half-installed plugin.
      if (fs.existsSync(installedPlugin)) {
        const why = result.error
          ? String(result.error.message ?? result.error)
          : `npm exited ${result.status}`;
        console.log(`FALLBACK_NPM — ${why}; keeping the previously installed @opencode/plugin`);
        return `degraded: ${why}; existing @opencode/plugin kept`;
      }
      if (result.error) {
        throw new Error(`npm failed: ${String(result.error.message ?? result.error)}`);
      }
      throw new Error(`npm exited ${result.status}: ${(result.stderr || "").trim().split("\n").slice(-4).join(" ")}`);
    }
    if (!fs.existsSync(installedPlugin)) {
      throw new Error("@opencode/plugin not present after npm install");
    }
    const tail = (result.stdout || "").trim().split("\n").slice(-1)[0] ?? "";
    return `@opencode/plugin resolved ${tail}`;
  });
} else {
  report.steps.push({ step: "npm install", ok: true, detail: "skipped (--no-install)" });
}

// ---- 4b. LSP toolchain -------------------------------------------------------
// The config is generated below, but a config with no binary is a dead end.
// Install the language servers into <install>/lsp once, then let
// syncLspConfig() point opencode.json at the resolved absolute paths.
if (DO_LSP) {
  await step("install LSP servers", () => {
    const before = resolveLspServers(CONFIG_DIR);
    if (before.missing.length === 0) {
      const total = Object.keys(before.servers).length;
      return `${total}/${total} already resolvable (${Object.keys(before.servers).join(", ")})`;
    }
    if (!DO_INSTALL) {
      return `skipped npm (--no-install); missing ${before.missing.join(", ")}`;
    }
    const dir = path.join(CONFIG_DIR, "lsp");
    ensureDir(dir);
    const manifest = path.join(dir, "package.json");
    if (!fs.existsSync(manifest)) {
      fs.writeFileSync(
        manifest,
        JSON.stringify({ name: "zombiecoder-lsp", private: true, type: "module" }, null, 2) + "\n",
      );
    }
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const result = spawnSync(
      npm,
      ["install", "--no-audit", "--no-fund", "--save-exact", ...lspPackageList()],
      {
        cwd: dir,
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        shell: process.platform === "win32",
        timeout: 300000,
      },
    );
    const after = resolveLspServers(CONFIG_DIR);
    const ready = Object.keys(after.servers).length;
    if (result.error || result.status !== 0) {
      // The config generator already points at whatever resolves. Keep those
      // servers instead of failing the whole install over one download.
      if (ready > 0) {
        const why = result.error
          ? String(result.error.message ?? result.error)
          : `npm exited ${result.status}`;
        console.log(`FALLBACK_LSP — ${why}; keeping ${ready} resolvable server(s)`);
        return `degraded: ${ready}/${ready + after.missing.length} server(s) resolved; missing ${after.missing.join(", ")}`;
      }
      if (result.error) {
        throw new Error(`LSP npm install failed: ${String(result.error.message ?? result.error)}`);
      }
      const tail = (result.stderr || "").trim().split("\n").slice(-4).join(" ");
      throw new Error(`LSP npm exited ${result.status}: ${tail}`);
    }
    if (after.missing.length > 0) {
      if (ready > 0) {
        console.log(`FALLBACK_LSP — ${ready} server(s) resolved from PATH; missing ${after.missing.join(", ")}`);
        return `degraded: ${ready} resolved; missing ${after.missing.join(", ")}`;
      }
      throw new Error(`LSP binaries still missing after npm install: ${after.missing.join(", ")}`);
    }
    return `installed ${lspPackageList().length} package(s); 4/4 resolvable`;
  });
} else {
  report.steps.push({ step: "install LSP servers", ok: true, detail: "skipped (--no-lsp)" });
}

// ---- 5. core config ----------------------------------------------------------
await step("seed zombiecoder config", () => {
  const existing = fs.existsSync(ZOMBIE_CONFIG)
    ? (() => {
        try {
          return JSON.parse(fs.readFileSync(ZOMBIE_CONFIG, "utf8"));
        } catch {
          return null;
        }
      })()
    : {};
  if (existing === null) return "kept existing config (not strict JSON; not modified)";
  const next = {
    ...existing,
    version: PKG.version,
    installMode: SELF_MODE || GLOBAL_MODE ? "global" : HOME_MODE ? "home" : "project",
    customProviderUrl: PROVIDER_URL,
    customProviderID: PROVIDER_ID,
    customProviderApiKey: PROVIDER_KEY,
    mcpUrl: MCP_URL,
    // Environment-owned MCP namespaces. The plugin reads this list and never
    // hardcodes a server name. Preserve owner entries and add bundled servers;
    // --no-local-mcp leaves existing entries untouched.
    mcpAllow: [...new Set([
      ...(Array.isArray(existing.mcpAllow) ? existing.mcpAllow : []),
      ...(WITH_LOCAL_MCP ? listMcpServers(path.join(CONFIG_DIR, "mcp")).map((server) => server.name) : []),
    ])],
    // The plugin protects its source tree from writes made by sessions whose
    // working directory is elsewhere. Record where this install came from.
    sourceRoot: PACKAGE_ROOT,
    originUrl: ORIGIN_URL,
    opencodeApiUrl: existing.opencodeApiUrl ?? DEFAULT_OPENCODE_API_URL,
    ssotRefreshMs: existing.ssotRefreshMs ?? defaults.DEFAULT_SSOT_REFRESH_MS,
    modelStrategy: INSTALL_MODEL_STRATEGY,
    responseGate: existing.responseGate ?? true,
    autoSkills: existing.autoSkills ?? true,
    agentModelPins: existing.agentModelPins ?? true,
    skillRepo: existing.skillRepo ?? DEFAULT_SKILL_REPO,
    createdAt: existing.createdAt ?? new Date().toISOString(),
  };
  writeIfChanged(ZOMBIE_CONFIG, JSON.stringify(next, null, 2) + "\n");
  secureSecretFile(ZOMBIE_CONFIG);
  return path.relative(TARGET, ZOMBIE_CONFIG);
});

// ---- 6. probe MCP ------------------------------------------------------------
await step("probe MCP", async () => {
  if (!MCP_URL) return "skipped (no MCP URL)";
  const { probeMcp } = await import("../src/zombie/mcp.ts");
  mcpProbe = await probeMcp(MCP_URL, { timeoutMs: 6000 });
  writeIfChanged(path.join(ZOMBIE_DIR, "mcp.json"), JSON.stringify(mcpProbe, null, 2) + "\n");
  if (!mcpProbe.ok) throw new Error(`MCP unreachable: ${mcpProbe.error}`);
  const names = mcpProbe.tools.map((tool) => tool.name).join(", ");
  return `${mcpProbe.tools.length} tool(s)${names ? `: ${names}` : ""}`;
});

// ---- 7. probe provider + resolve this install's model plan -------------------
await step("probe provider + assign models", async () => {
  const roster = await import(path.join(PACKAGE_ROOT, "src", "roster.ts"));
  const { assignModels, MAIN_AGENT_ID } = await import(path.join(PACKAGE_ROOT, "src", "zombie", "models.ts"));

  // A re-install over a live location keeps the runtime's resolved plan.
  try {
    const previousPlan = JSON.parse(fs.readFileSync(path.join(ZOMBIE_DIR, "models.json"), "utf8"));
    if (previousPlan?.assignment && typeof previousPlan.assignment === "object") {
      installAssignment = previousPlan.assignment;
    }
  } catch {
    /* no plan yet */
  }

  // Without a configured compatible URL, use the OpenCode free-model plan.
  const effectiveStrategy = INSTALL_MODEL_STRATEGY;
  const freeMode = effectiveStrategy === "free";
  let priorFreeAssignment = {};
  if (freeMode) {
    try {
      const current = JSON.parse(fs.readFileSync(OPENCODE_JSON, "utf8"));
      for (const agent of roster.ROSTER) {
        const ref = current?.agents?.[agent.id]?.model;
        if (typeof ref === "string" && ref.startsWith("opencode/")) {
          priorFreeAssignment[agent.id] = ref;
        }
      }
    } catch {
      /* no current opencode.json; leave the assignment empty */
    }
    installAssignment = priorFreeAssignment;
    candidates = Object.values(priorFreeAssignment);
  }

  if (PROVIDER_URL && !freeMode) {
    providerProbe = await probeProviderModels(PROVIDER_URL, 5000, PROVIDER_KEY);
    // `ok` with an empty list is not a usable provider. Treating it as one was
    // what produced the `provider/undefined` default model.
    providerReachable = Boolean(providerProbe?.ok && providerProbe.models.length > 0);

    if (providerReachable) {
      const primaryModel = providerProbe.models[0];
      chatProbe = await probeChatCompletion(PROVIDER_URL, primaryModel, PROVIDER_KEY, 30000);
      if (PROBE_TOOLS && chatProbe?.ok) {
        toolProbe = await probeToolCall(PROVIDER_URL, primaryModel, PROVIDER_KEY, 45000);
      }
      const tps = chatProbe?.tokensPerSecond;
      providerSlow =
        Boolean(chatProbe?.ok) &&
        typeof tps === "number" &&
        tps > 0 &&
        tps < 20;
      // A live /v1/models list is not enough. The model must answer, and (when
      // probed) it must return a tool call. A slow CPU model is not usable for
      // OpenCode's multi-thousand-token agent prompts; fall back unless the
      // owner explicitly asks to keep it.
      if (!chatProbe?.ok) providerReachable = false;
      else if (providerSlow && !ALLOW_SLOW) providerReachable = false;
      else if (toolProbe && !toolProbe.ok) providerReachable = false;
    }
  }

  // A dead/slow provider must not inherit the previous install's model refs.
  if (!providerReachable && !freeMode) installAssignment = {};

  candidates = providerReachable
    ? providerProbe.models
        .map((id) => modelRef(PROVIDER_ID, id))
        .filter((ref) => typeof ref === "string")
    : [];

  // Reuse a previous assignment only while every model still exists on the
  // provider we just probed. A changed URL/ID must not inherit stale refs.
  if (Object.keys(installAssignment).length > 0 && providerReachable) {
    const allowed = new Set(candidates);
    installAssignment = Object.fromEntries(
      Object.entries(installAssignment).filter(([, ref]) => allowed.has(ref)),
    );
  }
  // The owner's current primary agent is the one that must keep the UI model.
  const requestedDefaultAgent = (() => {
    try {
      const config = JSON.parse(fs.readFileSync(OPENCODE_JSON, "utf8"));
      return typeof config.default_agent === "string" ? config.default_agent : "";
    } catch {
      return "";
    }
  })();
  mainAgentID = roster.ROSTER.some((agent) => agent.id === requestedDefaultAgent)
    ? requestedDefaultAgent
    : MAIN_AGENT_ID;

  if (!freeMode && Object.keys(installAssignment).length === 0) {
    installAssignment = assignModels(
      roster.ROSTER,
      candidates,
      false,
      Math.random,
      modelRef(PROVIDER_ID, providerProbe?.models[0]) ?? "",
      mainAgentID,
    );
  }

  // The main agent follows the model the owner selected in the OpenCode UI. Keep
  // an explicit empty entry: it tells the renderer "unpinned" even when an env
  // baseline would otherwise supply a roster-wide model. A previous plan may
  // still carry a pin for it; overwriting it is what keeps /models authoritative.
  installAssignment[mainAgentID] = "";

  // A dead or slow provider must not be recorded as a deliberate baseline pin.
  // "free-fallback" tells the runtime resolver to spread the OpenCode free
  // catalog across the roster at first setup instead of freezing one model.
  const strategy = freeMode || !providerReachable ? "free-fallback" : "custom-provider";
  const plan = {
    generatedAt: new Date().toISOString(),
    strategy,
    customProviderUrl: PROVIDER_URL,
    customProviderID: PROVIDER_ID,
    probe: providerProbe,
    chatProbe,
    toolProbe,
    providerSlow,
    providerUsable: providerReachable,
    candidates,
    assignment: installAssignment,
  };
  writeIfChanged(path.join(ZOMBIE_DIR, "models.json"), JSON.stringify(plan, null, 2) + "\n");

  // Persist the decision so the runtime resolver does not re-adopt a model the
  // installer just proved unusable. `--model-strategy` always wins.
  const configStrategy =
    MODEL_STRATEGY_FLAG ??
    (freeMode ? "free" : providerReachable ? "auto" : "free");
  try {
    const seeded = JSON.parse(fs.readFileSync(ZOMBIE_CONFIG, "utf8"));
    if (seeded.modelStrategy !== configStrategy) {
      seeded.modelStrategy = configStrategy;
      writeIfChanged(ZOMBIE_CONFIG, JSON.stringify(seeded, null, 2) + "\n");
      secureSecretFile(ZOMBIE_CONFIG);
    }
  } catch {
    /* step 5 already reported a malformed config; do not mask it here */
  }

  const pinnedCount = new Set(Object.values(installAssignment).filter(Boolean)).size;
  const summary = freeMode
    ? `modelStrategy: free — gateway probe skipped; ${pinnedCount} free model(s) kept`
    : !PROVIDER_URL
    ? "custom provider disabled (free/baseline models)"
    : providerReachable
      ? `${providerProbe.models.length} model(s) from ${providerProbe.url}; chat ok${
          chatProbe?.tokensPerSecond ? ` (${chatProbe.tokensPerSecond} tok/s prompt)` : ""
        }; tools ${toolProbe ? (toolProbe.ok ? "ok" : "failed") : "not probed"}`
      : providerSlow
        ? `provider not usable (slow prompt processing${
            chatProbe?.tokensPerSecond ? `: ${chatProbe.tokensPerSecond} tok/s < 20` : ""
          }); free-model mapping resolved at first setup`
        : `provider not usable: ${
            chatProbe?.error ?? toolProbe?.error ?? providerProbe?.error ?? "not probed"
          }; free-model mapping resolved at first setup`;
  return `${summary}; ${pinnedCount} model(s) assigned`;
});

// ---- 8. opencode.json: provider + V2 agents + permissions + MCP --------------
await step("sync opencode.json (providers, agents, permissions, MCP)", async () => {
  if (!DO_PROVIDER_CONFIG) return "skipped (--no-provider-config)";
  if (!fs.existsSync(OPENCODE_JSON) && fs.existsSync(OPENCODE_JSONC)) {
    return "skipped (opencode.jsonc is present; add the provider by hand)";
  }
  let existing = {};
  if (fs.existsSync(OPENCODE_JSON)) {
    try {
      existing = JSON.parse(fs.readFileSync(OPENCODE_JSON, "utf8"));
    } catch {
      return "skipped (opencode.json is not strict JSON; add the provider by hand)";
    }
  }

  const roster = await import(path.join(PACKAGE_ROOT, "src", "roster.ts"));
  const seeded = JSON.parse(fs.readFileSync(ZOMBIE_CONFIG, "utf8"));
  const providerID = seeded.customProviderID || PROVIDER_ID;
  const next = { ...existing };
  if (!next.$schema) next.$schema = "https://opencode.ai/config.json";

  if (PROVIDER_URL) {
    next.providers = { ...(existing.providers ?? {}) };
    const previousProvider = next.providers[providerID] ?? {};
    const liveModels =
      providerProbe?.ok && providerProbe.models.length > 0 ? providerProbe.models : null;
    const models = {};
    if (liveModels) {
      // The live /v1/models answer is the authority. A previous install may
      // still contain a model that the gateway has retired; keeping it is how
      // the config ended up with a stale Qwen entry next to the real Llama.
      const toolsCapability = toolProbe ? Boolean(toolProbe.ok) : true;
      const fresh = providerEntry(PROVIDER_URL, liveModels, PROVIDER_KEY, toolsCapability);
      for (const id of liveModels) {
        models[id] = { ...(previousProvider.models?.[id] ?? {}), ...fresh.models[id] };
      }
    } else {
      Object.assign(models, previousProvider.models ?? {});
    }
    const settings = {
      ...(previousProvider.settings ?? {}),
      baseURL: PROVIDER_URL,
    };
    if (PROVIDER_KEY) settings.apiKey = PROVIDER_KEY;
    next.providers[providerID] = {
      ...providerEntry(PROVIDER_URL, [], PROVIDER_KEY),
      ...previousProvider,
      settings,
      models,
    };
  } else if (next.providers?.[providerID]) {
    // No provider URL configured: keep no dead endpoint behind. Only the
    // installer-generated OpenAI-compatible entry is removed; a catalog provider
    // the owner configured by hand is never touched.
    const entry = next.providers[providerID];
    if (entry?.package === "@opencode/ai/providers/openai-compatible") {
      delete next.providers[providerID];
      if (Object.keys(next.providers).length === 0) delete next.providers;
    }
  }

  // The runtime resolves the free catalog at setup and may already have written a
  // spread of free models into opencode.json. A dead provider probe only yields
  // baseline placeholders, so re-read the file and keep every model ref that does
  // not belong to the dead provider. Without this, every reinstall flattens the
  // whole team back onto one model — the observed bug.
  if (!providerReachable) {
    const kept = { ...installAssignment };
    try {
      const current = JSON.parse(fs.readFileSync(OPENCODE_JSON, "utf8"));
      for (const agent of roster.ROSTER) {
        // A previous pin on the UI owner is the one thing a re-install must not
        // preserve: it would override the model chosen in /models.
        if (agent.id === mainAgentID) continue;
        const ref = current?.agents?.[agent.id]?.model;
        if (typeof ref === "string" && ref.length > 0 && !ref.startsWith(`${providerID}/`)) {
          kept[agent.id] = ref;
        }
      }
    } catch {
      /* no readable opencode.json; keep the placeholder plan */
    }
    installAssignment = kept;
  }

  // V2 agents: description, mode, model, system prompt, ordered permission rules.
  // Existing non-roster agents are preserved; legacy personas are removed.
  const agents = { ...(existing.agents ?? {}) };
  for (const id of Object.keys(agents)) {
    if (
      roster.LEGACY_AGENT_IDS.includes(id) &&
      !roster.ROSTER.some((a) => a.id === id)
    ) {
      delete agents[id];
    }
  }
  // Per-agent model pins are on by default: the main agent stays unpinned so the
  // model chosen in /models governs the session, and every other agent gets its
  // own catalog model. With pins off, no agent entry carries `model`.
  const modelPins = modelPinsEnabled();
  for (const [id, entry] of Object.entries(
    roster.renderAgentsConfig(roster.ROSTER, installAssignment, modelPins),
  )) {
    agents[id] = { ...(agents[id] ?? {}), ...entry };
    if (!modelPins) delete agents[id].model;
    // An older install may have pinned the main agent. A missing model in the
    // rendered entry is the instruction to drop that pin, not to keep it.
    else if (!entry.model) delete agents[id].model;
  }
  next.agents = agents;

  // V2 permissions. Global rules first; the owner's existing rules are appended
  // after ours so their later rules keep the final say.
  const existingPermissions = Array.isArray(existing.permissions) ? existing.permissions : [];
  const knownPermissions = new Set(roster.GLOBAL_PERMISSIONS.map((rule) => JSON.stringify(rule)));
  next.permissions = [
    ...roster.GLOBAL_PERMISSIONS,
    ...existingPermissions.filter((rule) => !knownPermissions.has(JSON.stringify(rule))),
  ];

  // Default agent + default model. The model is provider/model in V2. A model is
  // only selected from the gateway when the installer proved it usable; a slow
  // or tool-less provider falls back to the baseline free model.
  const requestedDefault = typeof existing.default_agent === "string" ? existing.default_agent : "";
  const requestedDefaultConfig = agents[requestedDefault];
  const selectedDefaultIsUsable = Boolean(
    requestedDefault &&
    (roster.ROSTER.some((agent) => agent.id === requestedDefault) || requestedDefaultConfig) &&
    requestedDefaultConfig?.mode !== "subagent",
  );
  next.default_agent = selectedDefaultIsUsable ? requestedDefault : "zombiecoder";
  const firstCandidate = providerReachable
    ? modelRef(providerID, providerProbe.models[0])
    : null;
  const existingModel = typeof existing.model === "string" ? existing.model : null;
  const effectiveStrategy = INSTALL_MODEL_STRATEGY;
  if (!modelPins) {
    // No per-agent pin: the root `model` is the single default. A session that
    // picks another model in /models still wins, and subagents inherit it.
    const selected = providerReachable ? firstCandidate ?? BASELINE_MODEL : BASELINE_MODEL;
    if (selected) next.model = selected;
    else delete next.model;
  } else if (effectiveStrategy === "free") {
    // Pins on: per-agent models are authoritative, so a global `model` would
    // defeat the agent -> model mapping.
    delete next.model;
  } else if (providerReachable) {
    const selected =
      existingModel && candidates.includes(existingModel)
        ? existingModel
        : firstCandidate ?? BASELINE_MODEL;
    if (selected) next.model = selected;
    else delete next.model;
  } else {
    if (BASELINE_MODEL) next.model = BASELINE_MODEL;
    else delete next.model;
  }

  // Bundled stdio servers are registered by default and need no network. The
  // remote MCP is registered only when the probe actually reached it — a dead
  // default URL in opencode.json slows every boot and teaches the user to ignore errors.
  //
  // V2 shape first: direct `mcp.<name>` entries are moved under `mcp.servers`
  // and `enabled:false` becomes `disabled:true`. A V1-shaped entry is ignored by
  // V2, which looks exactly like "the tools disappeared".
  const mcpRoot = path.join(CONFIG_DIR, "mcp");
  const localMcp = WITH_LOCAL_MCP ? listMcpServers(mcpRoot) : [];
  const migratedMcp = migrateMcpConfig(existing.mcp);
  const mcpServers = migratedMcp.mcp.servers;
  // Opt-in means "do not add by default", not "delete what the owner already
  // has". A bundled server registered by an earlier install (for example the
  // cdp server) survives an install without the flag; the owner may still be
  // running it.
  if (mcpProbe?.ok) {
    mcpServers.zombiecoder = {
      ...(mcpServers.zombiecoder ?? {}),
      type: "remote",
      url: MCP_URL,
    };
  }
  for (const server of localMcp) {
    mcpServers[server.name] = {
      ...(mcpServers[server.name] ?? {}),
      type: "local",
      command: ["node", server.entry],
    };
  }
  if (Object.keys(mcpServers).length > 0) next.mcp = migratedMcp.mcp;
  else delete next.mcp;

  // Register this plugin's directory under the documented `plugins` key so it
  // loads from every working directory (the global config is read everywhere,
  // while the project-local ~/.opencode root is only discovered under $HOME).
  // The entrypoint is nested (`plugins/zombiecoder/entry.ts`) so OpenCode's
  // native top-level plugins/ scan cannot see it and register it a second time.
  // The absolute path also holds when opencode.json is symlinked into the
  // global config root. Owner entries stay; duplicate own entries collapse to one.
  if (existing.plugins !== undefined && !Array.isArray(existing.plugins)) {
    throw new Error("opencode.json plugins must be an array");
  }
  const pluginDir = path.resolve(PLUGINS_DIR);
  const pluginEntry = path.resolve(ENTRY);
  const legacyEntry = path.resolve(LEGACY_ENTRY);
  const isOwnPluginEntry = (entry) => {
    const value =
      typeof entry === "string"
        ? entry
        : entry && typeof entry === "object" && typeof entry.package === "string"
          ? entry.package
          : null;
    if (value === null) return false;
    let raw = value;
    if (raw.startsWith("file://")) {
      try {
        raw = fileURLToPath(raw);
      } catch {
        return false;
      }
    } else if (!raw.startsWith(".") && !path.isAbsolute(raw)) {
      return false;
    }
    const resolved = path.resolve(path.dirname(OPENCODE_JSON), raw);
    return resolved === pluginDir || resolved === pluginEntry || resolved === legacyEntry;
  };
  const ownerPlugins = Array.isArray(existing.plugins)
    ? existing.plugins.filter((entry) => !isOwnPluginEntry(entry))
    : [];
  next.plugins = [...ownerPlugins, pluginDir];

  writeIfChanged(OPENCODE_JSON, JSON.stringify(next, null, 2) + "\n");
  secureSecretFile(OPENCODE_JSON);
  const providerSummary = !PROVIDER_URL
    ? "custom provider disabled (free/baseline models)"
    : providerReachable
      ? `provider ${providerID} with ${providerProbe.models.length} live model(s); chat ok; tools ${
          toolProbe ? (toolProbe.ok ? "ok" : "failed") : "not probed"
        }`
      : providerSlow
        ? `provider ${providerID} saved but not selected (slow${
            chatProbe?.tokensPerSecond ? `: ${chatProbe.tokensPerSecond} tok/s < 20` : ""
          })`
        : `provider ${providerID} saved but not selected: ${
            chatProbe?.error ?? toolProbe?.error ?? providerProbe?.error ?? "not probed"
          }`;
  const mcpSummary = [
    localMcp.length ? `local MCP: ${localMcp.map((server) => server.name).join(", ")}` : null,
    mcpProbe?.ok ? `remote MCP zombiecoder (${mcpProbe.tools.length} tools)` : null,
    migratedMcp.moved.length ? `moved ${migratedMcp.moved.join(", ")} under mcp.servers` : null,
    migratedMcp.enabledRemoved.length
      ? `removed enabled from ${migratedMcp.enabledRemoved.join(", ")}`
      : null,
    migratedMcp.invalid.length
      ? `invalid ${migratedMcp.invalid.map((item) => `${item.name} (${item.reason})`).join(", ")}`
      : null,
  ]
    .filter(Boolean)
    .join("; ");
  return `${providerSummary}; ${roster.ROSTER.length} agents + ${next.permissions.length} permission rules; ${mcpSummary || "MCP not registered"}`;
});

// ---- 8a. MCP tools/list ------------------------------------------------------
// Reading opencode.json proves the file, not the server. Speak one real
// initialize + tools/list handshake over stdio for every bundled server.
if (DO_PROVIDER_CONFIG && DO_MCP_CHECK && WITH_LOCAL_MCP) {
  await step("verify MCP tools (stdio)", async () => {
    const servers = listMcpServers(path.join(CONFIG_DIR, "mcp"));
    if (servers.length === 0) return "skipped (no local MCP servers)";
    const { startServer } = await import(
      pathToFileURL(path.join(PACKAGE_ROOT, "mcp", "shared", "client.mjs")).href
    );
    const parts = [];
    const failures = [];
    for (const server of servers) {
      let client;
      try {
        client = await startServer(server.entry, {
          timeoutMs: 20000,
          cwd: path.dirname(server.entry),
        });
        await client.request("initialize", {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "zombiecoder-installer", version: PKG.version },
        });
        const listed = await client.request("tools/list", {});
        const names = Array.isArray(listed?.tools)
          ? listed.tools.map((tool) => tool?.name).filter((name) => typeof name === "string")
          : [];
        if (names.length === 0) throw new Error(`${server.name}: tools/list returned 0 tools`);
        if (server.name === "image-brand" && !names.includes("web_decorate")) {
          throw new Error("image-brand: web_decorate missing from tools/list");
        }
        if (server.name === "pdf-reader" && !names.includes("pdf_read")) {
          throw new Error("pdf-reader: pdf_read missing from tools/list");
        }
        if (server.name === "video-forge" && !names.includes("video_from_html")) {
          throw new Error("video-forge: video_from_html missing from tools/list");
        }
        if (server.name === "cdp" && !names.includes("markers")) {
          throw new Error("cdp: cdp_markers missing from tools/list");
        }
        if (server.name === "code-intel" && !names.includes("where")) {
          throw new Error("code-intel: where missing from tools/list");
        }
        if (server.name === "code-intel" && !names.includes("impact")) {
          throw new Error("code-intel: impact missing from tools/list");
        }
        if (server.name === "code-intel" && !names.includes("map")) {
          throw new Error("code-intel: map missing from tools/list");
        }
        if (server.name === "code-intel" && !names.includes("flow")) {
          throw new Error("code-intel: flow missing from tools/list");
        }
        if (server.name === "code-intel" && !names.includes("callgraph")) {
          throw new Error("code-intel: callgraph missing from tools/list");
        }
        parts.push(`${server.name}=${names.length}`);
      } catch (error) {
        failures.push(`${server.name}: ${String(error?.message ?? error)}`);
      } finally {
        if (client) {
          try {
            await client.close();
          } catch {
            /* the server may already be gone */
          }
        }
      }
    }
    if (failures.length > 0) {
      // One dead server is a degraded surface, not a dead install. Fail only
      // when no server answered at all; the config still lists what works.
      if (parts.length > 0) {
        console.log(`FALLBACK_MCP — ${parts.join(", ")}; unavailable: ${failures.join("; ")}`);
        return `${parts.join(", ")} (degraded; ${failures.length} unavailable)`;
      }
      throw new Error(`no MCP server answered tools/list: ${failures.join("; ")}`);
    }
    return parts.join(", ");
  });
} else {
  report.steps.push({
    step: "verify MCP tools (stdio)",
    ok: true,
    detail: !WITH_LOCAL_MCP
      ? "skipped (--no-local-mcp)"
      : DO_MCP_CHECK
        ? "skipped (--no-provider-config)"
        : "skipped (--no-mcp-check)",
  });
}

// ---- 8b. LSP config ----------------------------------------------------------
// Generate the `lsp` section from binaries that actually resolve. Existing
// entries and the owner's other keys are preserved.
if (DO_LSP) {
  await step("sync LSP config", () => {
    const sync = syncLspConfig(OPENCODE_JSON, CONFIG_DIR);
    if (sync.skipped) return `skipped (${sync.skipped})`;
    const configured = sync.servers.length;
    if (configured === 0) {
      return `0 configured; missing ${sync.missing.join(", ")} (run without --no-lsp)`;
    }
    return `${configured}/${configured + sync.missing.length} configured${
      sync.updated ? " (written)" : " (unchanged)"
    }${sync.missing.length ? `; missing ${sync.missing.join(", ")}` : ""}`;
  });
} else {
  report.steps.push({ step: "sync LSP config", ok: true, detail: "skipped (--no-lsp)" });
}

// ---- 9. agent markdown --------------------------------------------------------
await step("write agent markdown", async () => {
  const mod = await import(path.join(PACKAGE_ROOT, "src", "roster.ts"));
  let written = 0;
  for (const agent of mod.ROSTER) {
    const file = path.join(AGENTS_DIR, agent.id + ".md");
    if (writeIfChanged(file, mod.agentMarkdown(agent, installAssignment[agent.id], modelPinsEnabled()))) written += 1;
  }
  // Remove legacy persona files after a rename so two personas cannot coexist.
  let pruned = 0;
  for (const id of mod.LEGACY_AGENT_IDS) {
    if (mod.ROSTER.some((agent) => agent.id === id)) continue;
    const stale = path.join(AGENTS_DIR, id + ".md");
    if (fs.existsSync(stale)) {
      fs.rmSync(stale, { force: true });
      pruned += 1;
    }
  }
  const resolved = Object.values(installAssignment).some(Boolean) ? "resolved" : "baseline";
  return `${mod.ROSTER.length} agents (${written} changed, ${pruned} stale pruned, ${resolved} models)`;
});

// ---- 10. seed .zombiecoder (project installs only) ---------------------------
await step("seed .zombiecoder SSOT + syllabus + memory", async () => {
  if (SELF_MODE || GLOBAL_MODE) {
    return "skipped (global install: .zombiecoder is created per working directory on first boot)";
  }
  const { bootstrapDirs } = await import(path.join(PACKAGE_ROOT, "src", "zombie", "paths.ts"));
  const { scanProject } = await import(path.join(PACKAGE_ROOT, "src", "zombie", "scan.ts"));
  const { writeSsot } = await import(path.join(PACKAGE_ROOT, "src", "zombie", "ssot.ts"));
  const { ensureSyllabus } = await import(path.join(PACKAGE_ROOT, "src", "zombie", "syllabus.ts"));
  const roster = await import(path.join(PACKAGE_ROOT, "src", "roster.ts"));

  for (const dir of bootstrapDirs(TARGET)) ensureDir(dir);

  const fp = scanProject(TARGET);
  const agentIds = roster.ROSTER.map((a) => a.id);
  // writeSsot() takes exactly (projectRoot, fingerprint); the old third argument
  // was silently ignored. Keep the SSOT free of installer-only metadata.
  const ssot = writeSsot(TARGET, fp);
  const syllabus = ensureSyllabus(TARGET, fp, agentIds);
  return `SSOT ${ssot.bytes}B, syllabus ${syllabus.created ? "seeded" : "kept"}, memory dir ready`;
});

// ---- 11. entrypoint LAST ------------------------------------------------------
// Writing the entrypoint only after deps, config, provider/MCP, and agent
// markdown are ready prevents a mid-install plugin boot that sees half an install.
await step("write entrypoint", () => {
  const body = [
    "// GENERATED by zombiecoder-opencode — do not hand edit.",
    "// Loaded once through opencode.json's `plugins` key pointing at the",
    "// plugins/ directory; this file is nested under zombiecoder/ so OpenCode's",
    "// native top-level plugins/ scan does not pick it up a second time.",
    "// package.json exports this file as the server part, and it follows the",
    "// plugin graph in this folder (source of truth: src/ in the repo).",
    'export { default } from "./plugin.ts";',
    'export { setup, PLUGIN_ID } from "./plugin.ts";',
    "",
  ].join("\n");
  // The "-next" suffix busts a stale Bun self-reference resolve cached in a
  // long-lived OpenCode service after the entrypoint moved under zombiecoder/.
  const manifest = {
    name: "zombiecoder-local-plugin-next",
    version: PKG.version,
    type: "module",
    exports: { ".": "./zombiecoder/entry.ts" },
  };
  const entryWritten = writeIfChanged(ENTRY, body);
  const manifestWritten = writeIfChanged(PLUGIN_MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
  if (!entryWritten && !manifestWritten) return "unchanged";
  return `${entryWritten ? "entrypoint written" : "entrypoint unchanged"}; ${
    manifestWritten ? "package manifest written" : "package manifest unchanged"
  }`;
});

// ---- 11b. one loader only -----------------------------------------------------
// Retire a duplicate generated loader in the other config root first (backing up
// its legacy top-level entry), then drop any generated top-level
// plugins/zombiecoder.ts left in this root by an earlier installer. Both would
// be seen by OpenCode's native plugins/ scan next to the configured nested entry.
await step("retire legacy duplicate plugin entry", retireLegacyDuplicateEntry);
await step("retire legacy top-level plugin entry", retireLegacyTopLevelEntry);

// ---- 11c. stale source files -------------------------------------------------
// Copy with force overwrites files that still exist in the source, but a file
// deleted from the source would survive forever. Remove those after the legacy
// legacy retirement step so stale source graphs cannot survive a clean install.
await step("prune stale plugin graph", () => {
  // The entrypoint imports ./agents/*.ts as well as ./zombie/*.ts, so both
  // directories are part of the copied graph. The generated entry.ts sits in
  // this folder too and must survive the prune.
  const expected = new Set(["entry.ts", "plugin.ts", "roster.ts"]);
  for (const dir of ["agents", "zombie"]) {
    for (const file of listFiles(path.join(PACKAGE_ROOT, "src", dir))) {
      expected.add(`${dir}/${file}`);
    }
  }
  const removed = [];
  for (const file of listFiles(pluginFolder)) {
    if (expected.has(file)) continue;
    fs.rmSync(path.join(pluginFolder, file), { force: true });
    removed.push(file);
  }
  const pruneEmpty = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      pruneEmpty(full);
      try {
        fs.rmdirSync(full);
      } catch {
        /* still has files */
      }
    }
  };
  pruneEmpty(pluginFolder);
  return removed.length ? `${removed.length} stale: ${removed.sort().join(", ")}` : "none";
});

// ---- 12. one self-contained root for the global loader -----------------------
await step("link self-contained root to global loader", linkSelfContainedGlobal);

// ---- 13. self-check ----------------------------------------------------------
// The installer used to report step OKs and exit; nothing re-read the result.
// Run the same structural audit a user can run after the install, so "done"
// means the config, agents, entrypoint, LSP and MCP were observed together.
if (DO_INSTALL && DO_PROVIDER_CONFIG && DO_LSP) {
  await step("self-check", () => {
    const audit = path.join(PACKAGE_ROOT, "scripts", "audit-install.mjs");
    if (!fs.existsSync(audit)) return "skipped (scripts/audit-install.mjs missing)";
    // Global/self-contained: one directory holds config and install. --dir and
    // --home keep opencode.json at the project/home root and the plugin graph in
    // .opencode, so the audit needs both paths.
    const auditArgs =
      path.resolve(CONFIG_DIR) === path.resolve(TARGET)
        ? [audit, "--config", CONFIG_DIR]
        : [audit, "--config", TARGET, "--install", CONFIG_DIR];
    const result = spawnSync(process.execPath, auditArgs, {
      encoding: "utf8",
      env: { ...process.env, HOME: os.homedir() },
    });
    if (result.status !== 0) {
      const detail = String(result.stdout || result.stderr || "").trim().split("\n").slice(-4).join(" ");
      throw new Error(`install audit failed (exit ${result.status}): ${detail}`);
    }
    return String(result.stdout || "").trim().split("\n").slice(-1)[0] || "PASS";
  });
} else {
  report.steps.push({
    step: "self-check",
    ok: true,
    detail: "skipped (--no-install, --no-provider-config or --no-lsp)",
  });
}

// ---- report ------------------------------------------------------------------
const failed = report.steps.filter((s) => !s.ok);
console.log("");
for (const s of report.steps) {
  console.log(`  ${s.ok ? "OK  " : "FAIL"}  ${s.step}${s.detail ? ` — ${s.detail}` : ""}`);
}
console.log("");
if (!fs.existsSync(path.join(pluginFolder, "plugin.ts"))) {
  console.log("  WARN  plugin.ts is missing from the copied graph");
}
console.log("-".repeat(72));
console.log(`installed: ${report.steps.length - failed.length}/${report.steps.length} steps ok`);
if (opencodeInfo) console.log(`opencode: ${opencodeInfo.version} at ${opencodeInfo.path}`);
if (SELF_MODE || GLOBAL_MODE) {
  console.log(`global: ${TARGET}/{opencode.json,agents,plugins,zombiecoder}`);
  console.log("per-directory: each working directory gets only .zombiecoder");
  console.log("  (SSOT, syllabus, memory, .state); no .opencode is created there.");
  console.log("  no per-project config.json/models.json/fingerprint.json/footprint.jsonl/mcp.json.");
  console.log("skills: native at <install>/skills/<name>/SKILL.md (OpenCode discovers it globally);");
  console.log("        legacy store <install>/zombiecoder/skills; `skill_catalog` fetches a named skill on demand.");
  console.log("lsp: opencode.json `lsp` generated from installed server binaries;");
  console.log("     verify with `npm run lsp:probe`.");
} else {
  console.log(`project: ${TARGET}/.opencode/{agents,plugins} + ${TARGET}/.zombiecoder`);
  console.log("per-directory: nested working directories still get their own .zombiecoder.");
}
console.log("next: open any working directory so the plugin's setup() runs.");
console.log("-".repeat(72));
process.exit(failed.length ? 1 : 0);
