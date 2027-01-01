// Pure planning helpers for bin/update-install.mjs.
// Dependency-free so the updater and its tests can import it without a build.

import path from "node:path";

export const DEFAULT_REPO = "https://github.com/azurebluezone/adapter.git";
export const DEFAULT_BRANCH = "main";
export const BUNDLED_MCP = [
  "cdp",
  "code-intel",
  "image-brand",
  "pdf-reader",
  "public-api",
  "video-forge",
];
export const PERSONA_MARKER = "## ZombieCoder Shared Rules";
// Roster IDs are plugin-owned even when an old install omitted the marker.
// Keep this list in sync with src/roster.ts; user-defined IDs are preserved.
export const MANAGED_AGENT_IDS = [
  "manu",
  "jarin",
  "brishti",
  "rashed",
  "halim",
  "majnu",
  "nila",
  "tuhin",
  "zombiecoder",
  "build",
  "regex-mad",
  "kobir",
];

const BOOLEAN_FLAGS = new Map([
  ["--yes", "yes"],
  ["--defaults", "yes"],
  ["--dry-run", "dryRun"],
  ["--offline", "offline"],
  ["--keep-config", "keepConfig"],
  ["--no-mcp", "noMcp"],
  ["--no-opencode", "noOpencode"],
  ["--no-lsp", "noLsp"],
  ["--no-verify", "noVerify"],
  ["--force", "force"],
  ["--fast", "fast"],
  ["--strict", "strict"],
  ["--retire-other", "retireOther"],
  ["--no-install", "noInstall"],
  ["--help", "help"],
  ["-h", "help"],
]);

const VALUE_FLAGS = new Map([
  ["--dir", "dir"],
  ["--source", "source"],
  ["--config-dir", "configDir"],
  ["--repo", "repo"],
  ["--branch", "branch"],
  ["--ref", "ref"],
  ["--provider-url", "providerUrl"],
  ["--provider-id", "providerId"],
  ["--provider-key", "providerKey"],
  ["--opencode", "opencode"],
]);

export function parseArgs(argv) {
  const opts = {
    dir: null,
    source: null,
    configDir: null,
    repo: DEFAULT_REPO,
    branch: DEFAULT_BRANCH,
    ref: null,
    providerUrl: null,
    providerId: null,
    providerKey: null,
    opencode: "auto",
    yes: false,
    dryRun: false,
    offline: false,
    keepConfig: false,
    noMcp: false,
    noOpencode: false,
    noLsp: false,
    noVerify: false,
    force: false,
    fast: false,
    strict: false,
    retireOther: false,
    noInstall: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    let token = argv[index];
    let inline = null;
    if (token.startsWith("--") && token.includes("=")) {
      const at = token.indexOf("=");
      inline = token.slice(at + 1);
      token = token.slice(0, at);
    }
    if (BOOLEAN_FLAGS.has(token)) {
      opts[BOOLEAN_FLAGS.get(token)] = true;
      continue;
    }
    const key = VALUE_FLAGS.get(token);
    if (!key) throw new Error(`unknown option ${token}`);
    const value = inline ?? argv[index + 1];
    if (!value || (inline === null && value.startsWith("--"))) throw new Error(`${token} needs a value`);
    if (inline === null) index += 1;
    if (key === "branch" && !/^[A-Za-z0-9._/-]+$/.test(value)) throw new Error(`invalid branch ${value}`);
    if (key === "ref" && !/^[A-Za-z0-9._/-]+$/.test(value)) throw new Error(`invalid ref ${value}`);
    opts[key] = value;
  }
  if (!["auto", "install", "none"].includes(opts.opencode)) {
    throw new Error(`--opencode must be auto, install or none (got ${opts.opencode})`);
  }
  return opts;
}

// Decide whether the checkout can be updated in place. Dirty or diverged
// trees are never stashed or reset: the installer uses a clean archive instead.
export function planGitUpdate(input = {}) {
  const { dirty = false, head = "", remote = "", base = "" } = input;
  if (!head || !remote) return { action: "fresh-clone", reason: "checkout has no usable git ref" };
  if (dirty) return { action: "clean-source", reason: "working tree has local changes; leave it untouched" };
  if (head === remote) return { action: "current", reason: "HEAD already matches origin" };
  if (base === head) return { action: "fast-forward", reason: "local branch is behind origin" };
  if (base === remote) return { action: "ahead", reason: "local branch already contains origin" };
  return { action: "merge", reason: "branches diverged; merge origin into local" };
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Remove only what the pack owns. User agents, user MCP servers and user
// permissions survive; the installer then writes the current main config.
export function resetPluginConfig(config, options = {}) {
  const next = JSON.parse(JSON.stringify(config ?? {}));
  const bundledMcp = Array.isArray(options.bundledMcp) ? options.bundledMcp : BUNDLED_MCP;
  const managedAgents = Array.isArray(options.agentIds) ? options.agentIds : MANAGED_AGENT_IDS;
  const providerId = typeof options.providerId === "string" ? options.providerId : "";
  const removed = { agents: [], mcp: [], providers: [], defaultAgent: null, model: null };

  if (isObject(next.agents)) {
    for (const [id, entry] of Object.entries(next.agents)) {
      const system = isObject(entry) && typeof entry.system === "string" ? entry.system : "";
      if (managedAgents.includes(id) || system.includes(PERSONA_MARKER)) {
        delete next.agents[id];
        removed.agents.push(id);
      }
    }
    removed.agents.sort();
  }

  if (isObject(next.mcp)) {
    const servers = isObject(next.mcp.servers) ? { ...next.mcp.servers } : {};
    for (const [name, entry] of Object.entries(next.mcp)) {
      if (name === "servers") continue;
      // V1 stored each server directly under mcp. Migrate only server-shaped
      // entries; a global setting such as `timeout` is not a server.
      const serverShaped = isObject(entry) && ["type", "command", "url", "enabled", "disabled"].some((key) => key in entry);
      if (!serverShaped) continue;
      if (!(name in servers)) servers[name] = entry;
      delete next.mcp[name];
    }
    for (const name of bundledMcp) {
      if (name in servers) {
        delete servers[name];
        removed.mcp.push(name);
      }
    }
    if (isObject(servers.zombiecoder) && servers.zombiecoder.type === "remote") {
      delete servers.zombiecoder;
      removed.mcp.push("zombiecoder");
    }
    if (Object.keys(servers).length > 0) next.mcp.servers = servers;
    else delete next.mcp.servers;
    if (Object.keys(next.mcp).length === 0) delete next.mcp;
  }

  if (providerId) {
    if (isObject(next.providers) && providerId in next.providers) {
      delete next.providers[providerId];
      removed.providers.push(providerId);
    }
    // Remove stale model refs even when the provider entry is already gone.
    for (const key of ["model", "small_model"]) {
      if (typeof next[key] === "string" && next[key].startsWith(`${providerId}/`)) {
        const previous = next[key];
        delete next[key];
        if (key === "model") removed.model = previous;
      }
    }
  }
  if (typeof next.default_agent === "string" && (removed.agents.includes(next.default_agent) || next.default_agent === "kobir")) {
    removed.defaultAgent = next.default_agent;
    delete next.default_agent;
  }
  return { config: next, removed };
}

export function extractCredentials(config, zombieConfig) {
  const zombie = isObject(zombieConfig) ? zombieConfig : {};
  const providerId = typeof zombie.customProviderID === "string" ? zombie.customProviderID : "";
  const provider = providerId && isObject(config?.providers) ? config.providers[providerId] : null;
  const settings = isObject(provider?.settings) ? provider.settings : {};
  const providerUrl = typeof zombie.customProviderUrl === "string"
    ? zombie.customProviderUrl
    : typeof settings.baseURL === "string" ? settings.baseURL : "";
  const providerKey = typeof zombie.customProviderApiKey === "string"
    ? zombie.customProviderApiKey
    : typeof settings.apiKey === "string" ? settings.apiKey : "";
  return { providerId, providerUrl, providerKey };
}

export function verifyInstallShape(input = {}) {
  const config = isObject(input.config) ? input.config : {};
  const zombie = isObject(input.zombieConfig) ? input.zombieConfig : {};
  const expectedMcp = Array.isArray(input.expectedMcp) ? input.expectedMcp : BUNDLED_MCP;
  const problems = [];
  const checks = [];

  const agentIds = Object.keys(config.agents ?? {});
  const agentsOk = agentIds.length >= 10;
  checks.push({ name: "agents", ok: agentsOk, detail: `${agentIds.length} config entries` });
  if (!agentsOk) problems.push(`agents=${agentIds.length}; expected at least 10`);

  const servers = isObject(config.mcp?.servers) ? config.mcp.servers : {};
  for (const name of expectedMcp) {
    const entry = servers[name];
    const ok = isObject(entry) && entry.type === "local" && Array.isArray(entry.command) && entry.command.length >= 2;
    checks.push({ name: `mcp.${name}`, ok, detail: ok ? entry.command.join(" ") : "missing local command" });
    if (!ok) problems.push(`mcp.${name} is not a local command`);
  }
  const allow = Array.isArray(zombie.mcpAllow) ? zombie.mcpAllow : [];
  for (const name of expectedMcp) {
    const ok = allow.includes(name);
    checks.push({ name: `mcpAllow.${name}`, ok, detail: ok ? "allowed" : "missing" });
    if (!ok) problems.push(`mcpAllow is missing ${name}`);
  }

  const permissions = Array.isArray(config.permissions) ? config.permissions : [];
  for (const action of ["goal_contract.open", "goal_contract.close"]) {
    const ok = permissions.some((rule) => rule?.action === action && rule?.effect === "ask");
    checks.push({ name: `permission.${action}`, ok });
    if (!ok) problems.push(`${action} must be ask`);
  }
  return { ok: problems.length === 0, problems, checks };
}

export function chooseTarget(input = {}) {
  const explicit = input.explicit;
  const home = input.home;
  const exists = typeof input.exists === "function" ? input.exists : () => false;
  if (explicit) return path.resolve(explicit);
  const legacy = path.join(home, ".opencode");
  const canonical = path.join(input.xdgConfig || path.join(home, ".config"), "opencode");
  const marker = (root) => exists(path.join(root, "opencode.json")) || exists(path.join(root, "zombiecoder", "config.json"));
  // OpenCode 2.x resolves the global config from the canonical root even when
  // the binary lives under the legacy ~/.opencode tree. The legacy root is a
  // compatibility fallback only when no canonical install exists.
  if (marker(canonical)) {
    // A canonical opencode.json that is a symlink into the legacy root is a
    // shared-install view (agents/skills/plugins live under ~/.opencode), not a
    // separate install. Writing a new root at the view would fork the config
    // into two drifting trees, so keep the real legacy root as the target.
    const canonicalConfig = path.join(canonical, "opencode.json");
    const real = typeof input.realpath === "function" ? input.realpath(canonicalConfig) : null;
    const legacyRoot = path.resolve(legacy);
    if (real && (real === path.join(legacyRoot, "opencode.json") || real.startsWith(`${legacyRoot}${path.sep}`))) {
      return legacy;
    }
    return canonical;
  }
  if (marker(legacy)) return legacy;
  return canonical;
}

export function parseOpencodeVersion(text) {
  const match = /\bv?(\d+)\.(\d+)\.(\d+)\b/.exec(String(text ?? ""));
  if (!match) return null;
  return { major: Number(match[1]), version: match[0].replace(/^v/i, "") };
}

export function buildInstallArgs(input = {}) {
  const source = input.source;
  const target = input.target;
  const opts = input.opts ?? {};
  const attempt = Number(input.attempt ?? 0);
  const opencodeMode = input.opencodeMode ?? "auto";
  const args = [
    "--experimental-strip-types",
    path.join(source, "bin", "install.mjs"),
    "--config-dir",
    target,
    "--yes",
    "--opencode",
    opencodeMode,
  ];
  if (opts.noMcp) args.push("--no-local-mcp");
  if (opts.noLsp || attempt >= 2) args.push("--no-lsp");
  if (opts.fast) args.push("--fast");
  if (opts.force) args.push("--force-install");
  if (opts.noInstall) args.push("--no-install");
  if (typeof opts.providerUrl === "string" && opts.providerUrl.length > 0) {
    args.push("--provider-url", opts.providerUrl);
  }
  if (typeof opts.providerId === "string" && opts.providerId.length > 0) {
    args.push("--provider-id", opts.providerId);
  }
  if (attempt >= 1) args.push("--no-probe-tools");
  if (attempt >= 2 && !opts.noMcp) args.push("--no-mcp-check");
  return args;
}
