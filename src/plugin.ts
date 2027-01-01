// ZombieCoder plugin — the adapter half of the pack.
//
// Design rule from the owner, applied literally:
//   "নিয়ম তাদেরটাই মানবো, শুধু আমাদের স্বাদটুকু এখানে যুক্ত করে দিচ্ছি।"
//
// So: every mechanism below is an OpenCode door (agent / session / tool / skill /
// catalog / rpc / storage / location). Our own content — SSOT, syllabus, memory,
// footprint, personas, model plan — is the only thing we bring.
//
// Setup NEVER throws. If a door is missing on some build, that step is recorded as
// failed in .zombiecoder/setup-report.json and the rest still runs. A plugin that
// breaks the editor is worse than a plugin that degrades.

import { Plugin } from "@opencode/plugin";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ROSTER,
  GLOBAL_PERMISSIONS,
  LEGACY_AGENT_IDS,
  BASELINE_MODEL,
  PERSONA_MARKER,
  MAX_PARALLEL_SPECIALISTS,
  canDelegate,
  allowedSpecialistTargets,
  isInternalAgent,
  isRosterAgent,
  mergeAgentPersona,
  agentMarkdown,
  renderAgentsConfig,
  type AgentDef,
} from "./roster.ts";
import { analyzeShell, ledgerTarget, likelyMutatesShell } from "./zombie/shellGuard.ts";
import { bootstrapDirs, configFile, setupReportFile } from "./zombie/paths.ts";
import {
  ensureDir,
  readEnvironmentFile,
  readJson,
  writeJson,
  writeAtomic,
  redact,
  PLUGIN_VERSION,
} from "./zombie/io.ts";
import { scanProject } from "./zombie/scan.ts";
import { recordCompactTask, startProjectWatchdog, watchProject } from "./zombie/watchdog.ts";
import { sanitizeUserMessages } from "./zombie/sanitize.ts";
import { writeSsot } from "./zombie/ssot.ts";
import { ensureSyllabus, readSyllabus, recordProjectFootprint } from "./zombie/syllabus.ts";
import { ensureOnboarding } from "./zombie/onboarding.ts";
import { ensureTemplateOrigin, markTemplateOrigin } from "./zombie/originFlag.ts";
import { roadmapFile } from "./zombie/roadmap.ts";
import {
  archiveSessionSnapshot,
  keepRecent,
  readIndex,
  readArchive,
  readRecent,
  touchIndex,
  writeIndex,
} from "./zombie/memory.ts";
import {
  resolveModels,
  normalizeModelRef,
  MAIN_AGENT_ID,
  type CatalogDoors,
  type ModelStrategy,
} from "./zombie/models.ts";
import {
  DEFAULT_CUSTOM_PROVIDER_ID,
  DEFAULT_CUSTOM_PROVIDER_KEY,
  DEFAULT_CUSTOM_PROVIDER_URL,
  DEFAULT_MCP_URL,
  DEFAULT_OPENCODE_API_URL,
  DEFAULT_ORIGIN_URL,
  DEFAULT_SSOT_REFRESH_MS,
} from "./zombie/defaults.ts";
import { fetchOriginHandshake } from "./zombie/origin.ts";
import { applyModeOverrides } from "./zombie/modes.ts";
import { validateEnvelopePrompt } from "./zombie/subagentEnvelope.ts";
import { archiveToolResult, extractToolOutput } from "./zombie/toolArchive.ts";
import { probeMcp } from "./zombie/mcp.ts";
import { registerSkills } from "./zombie/skills.ts";
import { ensureSharedSkills, DEFAULT_SKILL_REPO } from "./zombie/skillCatalog.ts";
import { buildContextPack, resolveAllowedPath } from "./zombie/context.ts";
import { coreIntelBlock, discoverMcpServers, readToolSurface } from "./zombie/agentBinding.ts";
import { resolveAgentController, subagentGuard } from "./agents/index.ts";
import { agentProfileMarker, canonicalTool } from "./agents/base.ts";
import {
  MCP_PHASES,
  canonicalToolId,
  isMutatingToolCall,
  mcpAllowPatterns,
  mcpToolAllowed,
  mcpToolAllowedInPhase,
  normalizeMcpServer,
} from "./agents/defaults.ts";
import { protectedRoots, protectedWriteTarget } from "./zombie/protectedRoots.ts";
import {
  applyToolEvent,
  beginTurn,
  loadRun,
  routeForResponse,
  saveRun,
} from "./agents/runtime.ts";
import { hashMessage, legalNext } from "./agents/route.ts";
import {
  isSyntheticText,
  readSyntheticHashes,
  rememberSynthetic,
  resolveUserTurn,
  withoutSyntheticMessages,
} from "./agents/turn.ts";
import type { AgentRun, ReleaseCheck, RoutePhase } from "./agents/types.ts";
import type { GateOptions } from "./zombie/responseGate.ts";
import { buildRunnerIdentity } from "./zombie/runnerIdentity.ts";
import { openContracts, parseContract } from "./zombie/goalContract.ts";
import { applyResponseGate } from "./zombie/responseGate.ts";
import { parseIntentChecklist } from "./zombie/intentChecklist.ts";
import { verifyOpenIntentStep } from "./zombie/intentChecklistRuntime.ts";
import {
  contractJudgeDue,
  judgeDue,
  judgeGate,
  judgeVerdictFromClose,
  mutationInScope,
  type JudgeRuntimeState,
  type JudgeVerdict,
} from "./zombie/intentJudge.ts";
import { deniedToolGuidance } from "./zombie/phaseGuidance.ts";
import { uiCard } from "./zombie/uiCard.ts";
import { journeyIntakeText } from "./zombie/journey.ts";
import {
  addEvidence,
  MAX_EVIDENCE_OUTPUT,
  type ToolEvidence,
  type TurnEvidence,
} from "./zombie/claimEvidence.ts";
import {
  BREAKER_LIMIT,
  breakerContext,
  breakerStoppedFor,
  decideBreaker,
  retryPrompt,
  readBreakerState,
  statusMessage,
  unresolvedMessage,
  type BreakerFailure,
} from "./zombie/circuitBreaker.ts";
import { registerRpc, registerTools, audit } from "./zombie/server.ts";

export const PLUGIN_ID = "zombiecoder";
export { DEFAULT_SSOT_REFRESH_MS }; // spec §3.3 — every 5 minutes; one definition in defaults.ts
// OpenCode applies a transform AFTER setup() returns. Waiting inside setup blocks
// the very apply we are waiting for, so registration is reported as "pending" and
// the report is updated when the deferred callback actually fires.
export const TRANSFORM_APPLY_TIMEOUT_MS = 15000;

// Tools that change the project are classified by the shared call predicate:
// read-only investigation stays dry-run, while `design_sketch` and an applying
// `patch_preview` cannot slip past by tool name or missing target.

// The host starts a batch of children from one call; cap the batch so "a few
// specialists" cannot become a tree. Cross-turn counting is not claimed.
function requestedChildren(input: Record<string, unknown>): number {
  const batches = [input.tasks, input.agents, input.subagents];
  for (const batch of batches) {
    if (Array.isArray(batch) && batch.length > 0) return batch.length;
  }
  return 1;
}

// `patch` carries its file list inside patchText, not in filePath. The ledger
// guard must see every target or a multi-file patch becomes a way around it.
function patchTargets(input: Record<string, unknown>): string[] {
  const patchText = typeof input.patchText === "string" ? input.patchText : "";
  if (!patchText) return [];
  const out: string[] = [];
  for (const match of patchText.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) {
    out.push(match[1].trim());
  }
  for (const match of patchText.matchAll(/^\*\*\* Move to: (.+)$/gm)) {
    out.push(match[1].trim());
  }
  return out;
}

type ContractOutcome = {
  status: "PASS" | "FAIL" | "BLOCKED";
  id?: string;
  reason?: string;
  check?: string;
  expected?: string;
  exitCode?: number;
  observed?: string;
};

/**
 * Read the goal_contract result from the tool hook. The tool transform wraps
 * the spec result as `{ output }`, but the host has shipped both shapes, so
 * accept `result.output`, `result`, and `output` without guessing.
 */
function contractOutcome(event: any): ContractOutcome | null {
  const raw = [event?.result?.output, event?.result, event?.output];
  for (const item of raw) {
    let value: any = item;
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        continue;
      }
    }
    if (!value || typeof value !== "object") continue;
    const status = String(value.status ?? "").toUpperCase();
    if (status !== "PASS" && status !== "FAIL" && status !== "BLOCKED") continue;
    return {
      status,
      id: typeof value.id === "string" ? value.id : undefined,
      reason: typeof value.reason === "string" ? value.reason : undefined,
      check: typeof value.check === "string" ? value.check : undefined,
      expected: typeof value.expected === "string" ? value.expected : undefined,
      exitCode: typeof value.exitCode === "number" ? value.exitCode : undefined,
      observed: typeof value.observed === "string" ? value.observed : undefined,
    };
  }
  return null;
}

export type ZombieConfig = {
  customProviderUrl: string;
  customProviderID: string;
  customProviderApiKey: string;
  baselineModel: string;
  mcpUrl: string;
  // Environment-owned MCP namespaces the plugin may gate into read/work/verify.
  // Empty by default: the plugin never assumes a server exists.
  mcpAllow: string[];
  // Plugin source root recorded by the installer. The plugin protects it (and
  // its own install root) from writes made by sessions working elsewhere.
  sourceRoot: string;
  opencodeApiUrl: string;
  originUrl: string;
  ssotRefreshMs: number;
  modelStrategy: ModelStrategy;
  // Hard response gate: an unproven claim is replaced by an explicit UNVERIFIED
  // message before the user sees it. Set false only for diagnosis.
  responseGate: boolean;
  // Register the shared skill store at setup. Skills are never copied into the
  // working directory; a new skill arrives through `skill_catalog`.
  autoSkills: boolean;
  // Route gate: a substantive answer must come from a run whose goal_contract
  // PASSed. false is the explicit opt-out for diagnosis.
  strictAgentWorkflow: boolean;
  // Git source for the runtime skill catalog.
  skillRepo: string;
  // Owner-requested OpenCode agent modes: { "<agentID>": "primary" | "subagent" | "all" }.
  // Validated by modes.ts; a typo is rejected in the setup report, never guessed.
  agentModes: Record<string, string>;
  // Per-agent model pins. true (default) leaves the main agent unpinned so the
  // model selected in /models governs the session, and syncs one distinct
  // catalog model to every other agent (the subagent children). false removes
  // every pin and lets the session model govern all agents.
  agentModelPins: boolean;
};

export const DEFAULT_CONFIG: ZombieConfig = {
  customProviderUrl: DEFAULT_CUSTOM_PROVIDER_URL,
  customProviderID: DEFAULT_CUSTOM_PROVIDER_ID,
  customProviderApiKey: DEFAULT_CUSTOM_PROVIDER_KEY,
  baselineModel: BASELINE_MODEL,
  mcpUrl: DEFAULT_MCP_URL,
  mcpAllow: [],
  sourceRoot: "",
  opencodeApiUrl: DEFAULT_OPENCODE_API_URL,
  originUrl: DEFAULT_ORIGIN_URL,
  ssotRefreshMs: DEFAULT_SSOT_REFRESH_MS,
  modelStrategy: "auto",
  responseGate: true,
  autoSkills: true,
  strictAgentWorkflow: true,
  skillRepo: DEFAULT_SKILL_REPO,
  agentModes: {},
  agentModelPins: true,
};

// Where the plugin itself lives decides where OpenCode-owned files belong.
//   global : ~/.config/opencode/plugins/zombiecoder/plugin.ts -> ~/.config/opencode
//   project: <project>/.opencode/plugins/zombiecoder/plugin.ts -> <project>/.opencode
//   self-contained (--config-dir): <root>/plugins/zombiecoder/plugin.ts -> <root>
//     e.g. ~/.opencode/plugins/zombiecoder/plugin.ts -> ~/.opencode
// The working directory is never assumed to be the install root.
const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_PARENT = path.resolve(PLUGIN_DIR, "../..");

type JudgeStorage = { get: (key: string) => Promise<unknown> };

/**
 * The context pack must show the judge state without making the model ask for
 * it. Read the plugin-owned storage; a missing or rejected key is "no judge".
 */
async function readJudgeRuntimeState(storage: JudgeStorage, sessionID: string): Promise<JudgeRuntimeState> {
  const empty: JudgeRuntimeState = { due: false, contractID: "", verdict: null };
  if (!sessionID || sessionID === "unknown") return empty;
  try {
    const pending = (await storage.get(`judge/pending/${sessionID}`)) as
      | { contractID?: string; openedAt?: string }
      | null
      | undefined;
    const contractID = String(pending?.contractID ?? "");
    if (!contractID) return empty;
    const clock = (await storage.get(`judge/contract/${contractID}`)) as
      | { openedAt?: string }
      | null
      | undefined;
    const verdict = (await storage.get(`judge/verdict/${contractID}`)) as JudgeVerdict | null | undefined;
    return {
      // A recorded verdict means the contract already closed; its old openedAt
      // clock must not keep later answers blocked.
      due: !verdict && judgeDue(clock?.openedAt ?? pending?.openedAt),
      contractID,
      verdict: verdict?.status ?? null,
    };
  } catch {
    return empty;
  }
}
export const GLOBAL_CONFIG_DIR = path.join(
  process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"),
  "opencode",
);
export const GLOBAL_ZOMBIE_CONFIG = path.join(GLOBAL_CONFIG_DIR, "zombiecoder", "config.json");
// A self-contained install (--config-dir) stores its config beside the plugin
// graph. Read it as a fallback so /home/<user>/.opencode works without
// duplicating the file into ~/.config/opencode.
const INSTALL_ZOMBIE_CONFIG = path.join(PLUGIN_PARENT, "zombiecoder", "config.json");

export type InstallLayout = {
  dir: string;
  global: boolean;
  configFile: string;
};

export function detectInstallLayout(locationRoot: string): InstallLayout {
  const forced = process.env.ZOMBIECODER_INSTALL_PARENT;
  const candidate = forced ? path.resolve(forced) : PLUGIN_PARENT;
  const entry = path.join(candidate, "plugins", "zombiecoder.ts");
  // The current single-entry layout keeps the generated loader at
  // plugins/zombiecoder/entry.ts, so a self-contained root such as
  // ~/.config/opencode has no legacy top-level loader to detect.
  const nestedEntry = path.join(candidate, "plugins", "zombiecoder", "entry.ts");
  const looksLikeInstall =
    Boolean(forced) ||
    fs.existsSync(entry) ||
    fs.existsSync(nestedEntry) ||
    (path.basename(candidate) === ".opencode" && fs.existsSync(path.join(candidate, "plugins")));
  if (looksLikeInstall) {
    // Self-contained install (--config-dir): the config lives inside the same
    // directory as agents/ and plugins/, even when that directory is named
    // .opencode. The old project shape keeps opencode.json at the project root.
    const selfContained =
      fs.existsSync(path.join(candidate, "opencode.json")) ||
      fs.existsSync(path.join(candidate, "zombiecoder", "config.json"));
    const global = selfContained || path.basename(candidate) !== ".opencode";
    return {
      dir: candidate,
      global,
      configFile: global
        ? path.join(candidate, "opencode.json")
        : path.join(path.dirname(candidate), "opencode.json"),
    };
  }
  // Source layout (tests, direct loading): behave like a project install rooted
  // at the location, but never write outside the location.
  const dir = path.join(locationRoot, ".opencode");
  return { dir, global: false, configFile: path.join(locationRoot, "opencode.json") };
}

// A global install is installer-owned. A project's free-fallback plan must never
// rewrite the global agents to free models — otherwise the last project opened
// silently changes the model for every other project.
export function globalAgentAssignment(
  configFile: string,
  roster: AgentDef[],
): Record<string, string> {
  const config = readJson<Record<string, any>>(configFile) ?? {};
  const out: Record<string, string> = {};
  for (const a of roster) {
    const model = config.agents?.[a.id]?.model;
    if (typeof model === "string" && model.length > 0) out[a.id] = model;
  }
  return out;
}

// The UI's current primary agent owns the model the owner picked. Read it from
// the host config when the installer/owner changed it, otherwise use the pack's
// default. This agent is the one that must stay unpinned.
export function mainAgentOnDisk(configFile: string, roster: AgentDef[]): string {
  const config = readJson<Record<string, any>>(configFile) ?? {};
  const id = typeof config.default_agent === "string" ? config.default_agent.trim() : "";
  const agent = roster.find((entry) => entry.id === id);
  return agent && agent.mode !== "subagent" ? agent.id : MAIN_AGENT_ID;
}

type Ctx = {
  location?: { directory?: string };
  agent?: {
    reload?: () => Promise<void>;
    transform?: (cb: (editor: any) => void) => Promise<{ dispose: () => Promise<void> }>;
  };
  session?: {
    context?: (input: { sessionID: string }) => Promise<any[]>;
    switchAgent?: (input: { sessionID: string; agent: string }) => Promise<void>;
    // V2 exposes a session model switch ("Switch the model used by subsequent
    // provider turns"). Switching an agent alone never changes the model.
    // Wire shape is Model.Ref: { id, providerID, variant? } — verified against
    // @opencode/plugin/dist/promise/session.d.ts:143 and @opencode/schema
    // model.d.ts (Ref). `model` is NOT the model-id field; sending it returns
    // InvalidRequestError.
    switchModel?: (input: {
      sessionID: string;
      model: { id: string; providerID: string; variant?: string };
    }) => Promise<void>;
    hook?: (name: string, cb: (event: any) => any) => Promise<{ dispose: () => Promise<void> }>;
  };
  tool?: {
    hook?: (name: string, cb: (event: any) => any) => Promise<{ dispose: () => Promise<void> }>;
    transform?: (cb: (editor: any) => void) => Promise<{ dispose: () => Promise<void> }>;
    reload?: () => Promise<void>;
  };
  skill?: {
    transform: (cb: (editor: any) => void) => Promise<{ dispose: () => Promise<void> }>;
    reload?: () => Promise<void>;
  };
  catalog?: CatalogDoors;
  // OpenCode 2.x exposes provider/model as sibling domains. Older betas exposed
  // a single `catalog`; both are read below so the pack survives either surface.
  provider?: { list?: (input?: any) => Promise<any>; reload?: () => Promise<void> };
  model?: {
    list?: (input?: any) => Promise<any>;
    default?: (input?: any) => Promise<any>;
    reload?: () => Promise<void>;
  };
  rpc?: { register: (definition: any, handlers: any) => Promise<any> };
  permission?: {
    assert?: (input: {
      sessionID: string;
      action: string;
      resources: string[];
      save?: string[];
      metadata?: Record<string, unknown>;
    }) => Promise<void>;
  };
  storage: { get: (key: string) => Promise<unknown>; set: (key: string, value: any) => Promise<void> };
  event?: { subscribe?: (options?: { signal?: AbortSignal }) => AsyncIterable<any> };
};

type Report = {
  plugin: string;
  version: string;
  startedAt: string;
  finishedAt: string;
  root: string;
  steps: { step: string; ok: boolean; detail?: string; error?: string }[];
  outputs: Record<string, unknown>;
};

// Evidence that the installer already exposed this provider to OpenCode. The
// catalog can lag behind setup; this file cannot.
//
// OpenCode merges configuration from the current directory up to the filesystem
// root, plus the user global config and the system config. A working directory
// under an installed root (e.g. /home/<user>) inherits the provider from an
// ancestor `opencode.json`, so checking only the location root would wrongly
// fall back to free models. We mirror OpenCode's search order here.
export function providerConfigCandidates(projectRoot: string): string[] {
  const dirs: string[] = [];
  let dir = path.resolve(projectRoot);
  for (;;) {
    dirs.push(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const home = process.env.HOME || process.env.USERPROFILE;
  if (home) {
    dirs.push(path.join(home, ".config", "opencode"));
    dirs.push(path.join(home, ".opencode"));
  }
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg) dirs.push(path.join(xdg, "opencode"));
  if (process.platform === "win32") {
    if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, "opencode"));
    if (process.env.ProgramData) dirs.push(path.join(process.env.ProgramData, "opencode"));
  } else {
    dirs.push("/etc/opencode");
  }
  return dirs;
}

export function providerConfiguredOnDisk(projectRoot: string, providerID: string): boolean {
  // jsonc is only checked for the provider key; comments are not parsed here.
  const matched = new RegExp(`"${providerID.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s*:`);
  for (const dir of providerConfigCandidates(projectRoot)) {
    for (const name of ["opencode.json", "opencode.jsonc"]) {
      try {
        if (matched.test(fs.readFileSync(path.join(dir, name), "utf8"))) return true;
      } catch {
        /* file absent or unreadable */
      }
    }
  }
  return false;
}

function envOverride(name: string): string | undefined {
  const value = process.env[name];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function originEnvOverride(): string | undefined {
  const value = envOverride("ZOMBIECODER_ORIGIN_URL");
  if (value === undefined) return undefined;
  // `off`/`none` lets a caller disable an originUrl that came from a global
  // config file, without editing that file.
  if (/^(off|none|false|no|0)$/i.test(value)) return "";
  return value;
}

function loadConfig(projectRoot: string): ZombieConfig {
  // Merge order mirrors OpenCode: shipped default < global ZombieCoder config
  // < optional manual .zombiecoder/config.json. We never auto-create the project
  // file: global config is the source, and the project stays clean. Deployment
  // environment variables win over every file, so a key never has to be written
  // into a checked-in config.
  const global =
    readJson<Partial<ZombieConfig>>(INSTALL_ZOMBIE_CONFIG) ??
    readJson<Partial<ZombieConfig>>(GLOBAL_ZOMBIE_CONFIG) ??
    {};
  const existing = readJson<Partial<ZombieConfig>>(configFile(projectRoot));
  const merged = { ...DEFAULT_CONFIG, ...global, ...(existing ?? {}) };
  const projectEnvironment = readEnvironmentFile(path.join(projectRoot, ".environment"));
  const externalUrlPresent =
    Object.prototype.hasOwnProperty.call(process.env, "EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL") ||
    Object.prototype.hasOwnProperty.call(projectEnvironment, "EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL");
  const externalUrl = Object.prototype.hasOwnProperty.call(
    process.env,
    "EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL",
  )
    ? String(process.env.EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL ?? "").trim()
    : String(projectEnvironment.EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL ?? "").trim();
  const externalApiKey =
    envOverride("EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_API_KEY") ??
    envOverride("ZOMBIECODER_PROVIDER_KEY") ??
    envOverride("ZOMBIECODER_API_KEY") ??
    projectEnvironment.EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_API_KEY;
  const externalMcpUrl =
    envOverride("EXTERNAL_MCP_URL") ??
    envOverride("ZOMBIECODER_MCP_URL") ??
    projectEnvironment.EXTERNAL_MCP_URL;
  const env: Record<string, string | undefined> = {
    customProviderUrl: envOverride("ZOMBIECODER_PROVIDER_URL"),
    customProviderID: envOverride("ZOMBIECODER_PROVIDER_ID"),
    customProviderApiKey: externalApiKey,
    baselineModel: envOverride("ZOMBIECODER_BASELINE_MODEL"),
    mcpUrl: externalMcpUrl,
    originUrl: originEnvOverride(),
    opencodeApiUrl: envOverride("OPENCODE_API_URL") ?? envOverride("OPENCODE_BASE"),
    modelStrategy: envOverride("ZOMBIECODER_MODEL_STRATEGY") as ModelStrategy | undefined,
  };
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) (merged as Record<string, unknown>)[key] = value;
  }
  // MCP is environment-owned: the allowlist comes from the install config or
  // ZOMBIECODER_MCP_ALLOW, never from a server name baked into this module.
  const mcpAllowEnv = envOverride("ZOMBIECODER_MCP_ALLOW");
  const configuredAllow = mcpAllowEnv !== undefined
    ? mcpAllowEnv.split(/[,;\s]+/)
    : Array.isArray(merged.mcpAllow) ? merged.mcpAllow : [];
  merged.mcpAllow = [...new Set(configuredAllow.map(normalizeMcpServer).filter(Boolean))];
  if (externalUrlPresent) {
    merged.customProviderUrl = externalUrl;
    if (!env.modelStrategy) merged.modelStrategy = externalUrl ? "auto" : "free";
  }
  // No shipped provider URL exists anymore, so there is no legacy default to
  // neutralize here. An empty URL with strategy "auto" is already handled as a
  // free fallback by resolveModels; forcing the strategy to "free" here made a
  // project auto-plan look like an explicit owner choice and overwrite the
  // installer-owned global agent models.
  return merged;
}

// The install config is environment-owned: the installer or the owner can
// change `mcpAllow` while the editor stays open. The setup snapshot used to
// keep a newly allowlisted namespace denied until a full restart, so every
// gated call and every rendered allowlist reads the live config instead.
function liveMcpAllow(projectRoot: string): string[] {
  return loadConfig(projectRoot).mcpAllow;
}

// A denied MCP call must name its real cause. The generic route hint made a
// missing allowlist entry look like a phase problem: "Allowed next route
// phase(s): propose" when the phase was investigate.
function mcpDeniedHint(tool: string, phase: RoutePhase, allow: readonly string[]): string {
  if (mcpToolAllowed(tool, allow)) {
    return ` MCP tools are allowed only in ${MCP_PHASES.join(", ")}; this call is in ${phase}.`;
  }
  // A host MCP tool is mounted as `<server>_<tool>`. This pack's own tools and
  // the host built-ins never contain a hyphen, so a hyphenated prefix is a
  // server namespace. Naming it points at mcpAllow instead of the route table.
  if (MCP_PHASES.includes(phase) && /^[a-z0-9]+(?:-[a-z0-9]+)+_/.test(tool)) {
    return (
      ` If this is an MCP tool, add its server namespace to mcpAllow in zombiecoder/config.json` +
      ` (current: ${allow.join(", ") || "none"}); a config change applies on the next call without a restart.`
    );
  }
  return "";
}

// Spec §3.1 — create the layout only when it is not already there.
export function ensureZombieDirs(projectRoot: string): string[] {
  const created: string[] = [];
  for (const dir of bootstrapDirs(projectRoot)) {
    const existed = fs.existsSync(dir);
    ensureDir(dir);
    if (!existed) created.push(dir);
  }
  markTemplateOrigin(projectRoot, created);
  return created;
}

// Spec §1 — OpenCode reads <project>/.opencode/agents/*.md. The editor has no `add`,
// so the file is the only door. Frontmatter delimiters are mandatory; without them the
// whole file (frontmatter included) leaks into the agent's system prompt.
export function ensureAgentFolderAt(
  dir: string,
  roster: AgentDef[],
  assignment: Record<string, string> = {},
  pins = true,
): { dir: string; written: string[]; unchanged: string[] } {
  ensureDir(dir);
  const written: string[] = [];
  const unchanged: string[] = [];
  for (const a of roster) {
    const file = path.join(dir, a.id + ".md");
    const content = agentMarkdown(a, assignment[a.id], pins);
    const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (current === content) {
      unchanged.push(file);
      continue;
    }
    writeAtomic(file, content);
    written.push(file);
  }
  return { dir, written, unchanged };
}

// Backward-compatible wrapper for callers that still think in project roots.
export function ensureAgentFolder(
  projectRoot: string,
  roster: AgentDef[],
  assignment: Record<string, string> = {},
): { dir: string; written: string[]; unchanged: string[] } {
  return ensureAgentFolderAt(path.join(projectRoot, ".opencode", "agents"), roster, assignment);
}

// The markdown file is one documented door. Verify the files we wrote instead
// of trusting the deferred editor, which does not expose these IDs at setup time.
export function verifyAgentMarkdownAt(
  dir: string,
  roster: AgentDef[],
  assignment: Record<string, string> = {},
  pins = true,
): string[] {
  const missing: string[] = [];
  for (const a of roster) {
    const file = path.join(dir, a.id + ".md");
    const raw = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (pins) {
      const expected = assignment[a.id] ?? a.model;
      if (expected && !raw.includes(`model: ${expected}`)) missing.push(`${a.id}=${expected}`);
      // Explicit empty assignment = unpinned (the UI session owner). A stale
      // model line from an older install must be reported, not ignored.
      else if (!expected && /^model:/m.test(raw)) missing.push(`${a.id}=pinned-model`);
    } else if (/^model:/m.test(raw)) {
      missing.push(`${a.id}=pinned-model`);
    }
    if (!raw.includes("ZombieCoder Shared Rules")) missing.push(`${a.id}=rules`);
  }
  return missing;
}

export function verifyAgentMarkdown(
  projectRoot: string,
  roster: AgentDef[],
  assignment: Record<string, string> = {},
  pins = true,
): string[] {
  return verifyAgentMarkdownAt(path.join(projectRoot, ".opencode", "agents"), roster, assignment, pins);
}

// V2 config agents are the second door. The installer seeds them; the runtime
// refreshes the model after a live probe so the config never points at a dead
// provider. Everything outside `agents` is preserved.
export function syncAgentConfig(
  file: string,
  roster: AgentDef[],
  assignment: Record<string, string> = {},
  pins = true,
  defaultModel?: string,
): { file: string; updated: string[]; skipped?: string } {
  const jsonc = file.replace(/\.json$/, ".jsonc");
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (!current && fs.existsSync(jsonc)) {
    return { file: jsonc, updated: [], skipped: "opencode.jsonc is present; agent config not written" };
  }
  const existing = readJson<Record<string, any>>(file);
  if (existing === undefined && current.trim().length > 0) {
    return { file, updated: [], skipped: "opencode.json is not strict JSON; agent config not written" };
  }
  const config: Record<string, any> = existing ?? { $schema: "https://opencode.ai/config.json" };
  if (!config.$schema) config.$schema = "https://opencode.ai/config.json";

  // V2 permissions. Our defaults come first; rules already in the user's file
  // stay after them so the owner's later rule still wins.
  const existingPermissions = Array.isArray(config.permissions) ? config.permissions : [];
  const known = new Set(GLOBAL_PERMISSIONS.map((rule) => JSON.stringify(rule)));
  config.permissions = [
    ...GLOBAL_PERMISSIONS,
    ...existingPermissions.filter((rule: any) => !known.has(JSON.stringify(rule))),
  ];

  const agents: Record<string, any> = { ...(config.agents ?? {}) };
  const wanted = renderAgentsConfig(roster, assignment, pins);
  const updated: string[] = [];

  // Renamed agent: never leave the old persona behind to compete with the new one.
  for (const id of Object.keys(agents)) {
    if ((LEGACY_AGENT_IDS as readonly string[]).includes(id) && !wanted[id]) delete agents[id];
  }
  for (const [id, entry] of Object.entries(wanted)) {
    const before = JSON.stringify(agents[id] ?? null);
    agents[id] = { ...(agents[id] ?? {}), ...entry };
    // Pins off: an older install may still carry `model` on the agent. Leaving it
    // would silently override the owner's /models choice, so drop it here.
    // Pins on: a rendered entry without `model` means "unpinned" (the main
    // agent), so an older pin for it must be dropped too.
    if (!pins || entry.model === undefined) delete agents[id].model;
    if (JSON.stringify(agents[id]) !== before) updated.push(id);
  }

  const next: Record<string, any> = { ...config, agents };
  // With no pins, the root `model` is the only default. A session that picked a
  // model still wins (OpenCode docs), and subagents inherit the session model.
  if (!pins && defaultModel) next.model = defaultModel;
  const serialized = JSON.stringify(next, null, 2) + "\n";
  if (serialized !== current) writeAtomic(file, serialized);
  return { file, updated };
}

export function verifyAgentConfig(
  file: string,
  roster: AgentDef[],
  assignment: Record<string, string> = {},
  pins = true,
): string[] {
  const config = readJson<Record<string, any>>(file);
  if (!config || !config.agents) return ["opencode.json=agents"];
  const missing: string[] = [];
  for (const a of roster) {
    const expected = assignment[a.id] ?? a.model;
    const entry = config.agents[a.id];
    if (!entry) missing.push(`${a.id}=missing`);
    else if (pins && expected && entry.model !== expected) missing.push(`${a.id}=model`);
    else if (pins && !expected && entry.model !== undefined) missing.push(`${a.id}=pinned-model`);
    else if (!pins && entry.model !== undefined) missing.push(`${a.id}=pinned-model`);
    else if (!Array.isArray(entry.permissions) || entry.permissions.length === 0) missing.push(`${a.id}=permissions`);
  }
  for (const id of LEGACY_AGENT_IDS) {
    if (config.agents[id]) missing.push(`stale=${id}`);
  }
  return missing;
}

// URL-only origin handshake writes exactly one value: the provider base URL.
// The API key stays wherever the owner put it and is never read or sent here.
export function persistProviderUrl(
  url: string,
  candidates: string[] = [INSTALL_ZOMBIE_CONFIG, GLOBAL_ZOMBIE_CONFIG],
): { file: string; updated: boolean; skipped?: string } {
  for (const file of candidates) {
    const current = readJson<Record<string, any>>(file);
    if (current === undefined) continue;
    if (current.customProviderUrl === url) return { file, updated: false };
    current.customProviderUrl = url;
    writeAtomic(file, JSON.stringify(current, null, 2) + "\n");
    return { file, updated: true };
  }
  return { file: "", updated: false, skipped: "no zombie config file found" };
}

// Keep OpenCode's own provider entry in step with the origin URL. Models and
// permissions are preserved; only settings.baseURL is touched.
export function syncProviderBaseUrl(
  file: string,
  providerID: string,
  baseURL: string,
): { file: string; updated: boolean; skipped?: string } {
  const jsonc = file.replace(/\.json$/, ".jsonc");
  if (!fs.existsSync(file) && fs.existsSync(jsonc)) {
    return { file: jsonc, updated: false, skipped: "opencode.jsonc is present; provider URL not written" };
  }
  const config = readJson<Record<string, any>>(file);
  if (!config) return { file, updated: false, skipped: "opencode.json is missing or not strict JSON" };
  const provider = config.providers?.[providerID];
  if (!provider) return { file, updated: false, skipped: `provider ${providerID} not present` };
  provider.settings = provider.settings ?? {};
  if (provider.settings.baseURL === baseURL) return { file, updated: false };
  provider.settings.baseURL = baseURL;
  writeAtomic(file, JSON.stringify(config, null, 2) + "\n");
  return { file, updated: true };
}

export async function setup(rawCtx: unknown): Promise<() => Promise<void>> {
  const ctx = rawCtx as Ctx;
  const startedAt = new Date().toISOString();
  let root = ctx?.location?.directory;
  if (!root || typeof root !== "string") root = process.cwd();
  root = path.resolve(root);
  const layout = detectInstallLayout(root);

  // A global plugin instance is loaded once, but sessions can live in other
  // project directories. Setup-time `ctx.location` is therefore only the
  // fallback: the real root is resolved from the session on every lookup, so a
  // session that moves to another project directory is followed instead of
  // being pinned to the first root it ever saw.
  const resolvedSessionRoots = new Map<string, string>();
  const sessionRootFailures = new Map<string, string>();
  // What the tools actually did in this turn. Both the session-hook block (the
  // response gate) and the tool-hook block (the ledger writer) need it, and a
  // session root change clears it, so it lives at setup scope above the root
  // resolver.
  const turnEvidence = new Map<string, TurnEvidence>();
  const scaffoldedRoots = new Set<string>();
  const projectRoots = new Set<string>([root]);
  const projectWatchers = new Map<string, { close: () => void; supported: boolean }>();

  const normalizeProjectRoot = (value: string): string => path.resolve(String(value));

  const startProjectWatch = (projectRoot: string): void => {
    const normalized = normalizeProjectRoot(projectRoot);
    if (projectWatchers.has(normalized)) return;
    const watcher = startProjectWatchdog(
      normalized,
      ROSTER.map((agent) => agent.id),
      layout.dir,
      (snapshot) => audit(normalized, "plugin", { kind: "watchdog.change", ...snapshot }),
    );
    projectWatchers.set(normalized, watcher);
    audit(normalized, "plugin", { kind: "watchdog.watch", supported: watcher.supported });
  };

  const scaffoldProject = (projectRoot: string): string => {
    const normalized = normalizeProjectRoot(projectRoot);
    if (scaffoldedRoots.has(normalized)) return normalized;
    const watchdog = watchProject(normalized, ROSTER.map((agent) => agent.id), layout.dir);
    audit(normalized, "plugin", { kind: "watchdog", ...watchdog });
    scaffoldedRoots.add(normalized);
    projectRoots.add(normalized);
    startProjectWatch(normalized);
    return normalized;
  };

  const lookupSessionRoot = async (
    id: string,
  ): Promise<{ directory: string | null; error: string | null }> => {
    try {
      const info = await (ctx.session as any)?.get?.({ sessionID: id });
      const directory = info?.location?.directory;
      if (typeof directory === "string" && directory.trim().length > 0) {
        return { directory: normalizeProjectRoot(directory), error: null };
      }
      return { directory: null, error: "session lookup returned no working directory" };
    } catch (error: any) {
      return { directory: null, error: String(error?.message ?? error) };
    }
  };

  const resolveSessionRoot = async (sessionID: string): Promise<string> => {
    const id = String(sessionID ?? "").trim();
    if (!id || id === "unknown") return root!;
    const cached = resolvedSessionRoots.get(id);
    // Re-ask the session on every lookup: a directory change must win over the
    // cache, and a lookup failure must never be cached as if it were an answer.
    const lookup = await lookupSessionRoot(id);
    if (lookup.directory) {
      if (cached && cached !== lookup.directory) {
        // The session moved to another project directory: evidence collected
        // against the old root cannot validate claims about the new one.
        turnEvidence.delete(id);
        audit(lookup.directory, "plugin", {
          kind: "session.root.changed",
          sessionID: id,
          from: cached,
          to: lookup.directory,
        });
      }
      if (cached !== lookup.directory) {
        resolvedSessionRoots.set(id, lookup.directory);
        projectRoots.add(lookup.directory);
        startProjectWatch(lookup.directory);
      }
      sessionRootFailures.delete(id);
      return lookup.directory;
    }
    // Lookup failed. A session we already located keeps its last known root;
    // it never snaps back to the setup root in the middle of its work.
    const reason = lookup.error ?? "session root unavailable";
    if (cached) {
      if (sessionRootFailures.get(id) !== reason) {
        sessionRootFailures.set(id, reason);
        console.error(`[zombiecoder] session root lookup failed for ${id}: ${reason}`);
        audit(cached, "plugin", {
          kind: "session.root.fallback",
          sessionID: id,
          root: cached,
          sticky: true,
          reason,
        });
      }
      return cached;
    }
    // No known root yet: fall back to the setup root, audited, and leave the
    // cache empty so a later call can still resolve the real directory.
    if (sessionRootFailures.get(id) !== reason) {
      sessionRootFailures.set(id, reason);
      console.error(`[zombiecoder] session root lookup failed for ${id}: ${reason}`);
      audit(root!, "plugin", {
        kind: "session.root.fallback",
        sessionID: id,
        root: root!,
        sticky: false,
        reason,
      });
    }
    return root!;
  };

  const report: Report = {
    plugin: PLUGIN_ID,
    version: PLUGIN_VERSION,
    startedAt,
    finishedAt: startedAt,
    root,
    steps: [],
    outputs: { install: layout },
  };
  const cleanups: (() => Promise<void> | void)[] = [];

  const step = (name: string, fn: () => any): any => {
    try {
      const value = fn();
      report.steps.push({ step: name, ok: true, detail: typeof value === "string" ? value : undefined });
      return value;
    } catch (error: any) {
      const message = redact(String(error?.message ?? error));
      report.steps.push({ step: name, ok: false, error: message });
      // Loud, never silent: the console is the fallback when disk write fails.
      console.error(`[zombiecoder] step failed: ${name}: ${message}`);
      return undefined;
    }
  };

  const stepAsync = async (name: string, fn: () => Promise<any>): Promise<any> => {
    try {
      const value = await fn();
      report.steps.push({ step: name, ok: true, detail: typeof value === "string" ? value : undefined });
      return value;
    } catch (error: any) {
      const message = redact(String(error?.message ?? error));
      report.steps.push({ step: name, ok: false, error: message });
      console.error(`[zombiecoder] step failed: ${name}: ${message}`);
      return undefined;
    }
  };

  // A deferred transform is not a setup failure. It is a two-phase write:
  // register now, apply after setup returns, then update the durable report.
  const persistReport = (): void => {
    report.finishedAt = new Date().toISOString();
    try {
      writeJson(setupReportFile(root!), report);
    } catch (error: any) {
      console.error(`[zombiecoder] report write failed: ${String(error?.message ?? error)}`);
    }
  };

  const updateStep = (name: string, patch: { ok?: boolean; detail?: string; error?: string }): void => {
    const item = report.steps.find((entry) => entry.step === name);
    if (item) Object.assign(item, patch);
    else report.steps.push({ step: name, ok: patch.ok ?? true, detail: patch.detail, error: patch.error });
    persistReport();
  };

  const watchTransform = <T,>(
    name: string,
    promise: Promise<T | null>,
    onValue: (value: T) => void,
    failure: () => string,
  ): void => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      updateStep(name, { ok: false, error: `transform did not apply within ${TRANSFORM_APPLY_TIMEOUT_MS}ms` });
    }, TRANSFORM_APPLY_TIMEOUT_MS);
    if (typeof (timer as any).unref === "function") (timer as any).unref();
    cleanups.push(() => clearTimeout(timer));
    promise
      .then((value) => {
        settled = true;
        clearTimeout(timer);
        if (value === null) updateStep(name, { ok: false, error: failure() });
        else onValue(value);
      })
      .catch((error: any) => {
        settled = true;
        clearTimeout(timer);
        updateStep(name, { ok: false, error: String(error?.message ?? error) });
      });
  };

  // ---- §3.1 layout ----------------------------------------------------------
  const created = step("bootstrap-dirs", () => ensureZombieDirs(root!));
  report.outputs.createdDirs = created ?? [];
  step("memory-index", () => {
    writeIndex(root!, readIndex(root!));
    return "memory/index.json ready";
  });

  const config = step("load-config", () => loadConfig(root!)) ?? DEFAULT_CONFIG;

  // ---- §0 URL-only origin handshake ----------------------------------------
  // Optional. When config.originUrl / ZOMBIECODER_ORIGIN_URL is set, read the
  // public /gateway_url.json document and, only if it advertises a different
  // base URL, update that URL here. No key, cookie or browser session is read
  // or sent. Failure is recorded and the configured URL continues to be used.
  const origin = await stepAsync("origin-handshake", async () => {
    if (!config.originUrl) return "skipped (no origin URL)";
    const handshake = await fetchOriginHandshake(config.originUrl);
    if (!handshake.ok || !handshake.baseUrl) throw new Error(handshake.error ?? "origin handshake failed");
    const changed = handshake.baseUrl !== config.customProviderUrl;
    if (changed) {
      config.customProviderUrl = handshake.baseUrl;
      report.outputs.originPersisted = persistProviderUrl(handshake.baseUrl);
      report.outputs.originProviderConfig = syncProviderBaseUrl(
        layout.configFile,
        config.customProviderID,
        handshake.baseUrl,
      );
      await ctx.provider?.reload?.();
      await ctx.model?.reload?.();
    }
    return `${handshake.baseUrl}${handshake.authRequired ? " (auth required)" : ""}${changed ? " (updated)" : ""}`;
  });
  report.outputs.originUrl = config.originUrl || null;
  report.outputs.originHandshake = origin;

  // ---- §2 model plan --------------------------------------------------------
  const plan = await stepAsync("resolve-models", async () => {
    // OpenCode 2.x: ctx.provider + ctx.model. Older betas: ctx.catalog.
    const providerDoor = ctx.provider ?? ctx.catalog?.provider;
    const modelDoor = ctx.model ?? ctx.catalog?.model;
    const doors: CatalogDoors | undefined =
      providerDoor || modelDoor ? { provider: providerDoor, model: modelDoor } : undefined;
    const resolved = await resolveModels(doors, ROSTER, {
      customProviderUrl: config.customProviderUrl,
      customProviderID: config.customProviderID,
      customProviderApiKey: config.customProviderApiKey,
      providerConfigured: providerConfiguredOnDisk(root!, config.customProviderID),
      strategy: config.modelStrategy,
      baselineModel: config.baselineModel,
      mainAgentID: mainAgentOnDisk(layout.configFile, ROSTER),
    });
    return resolved;
  });
  report.outputs.modelStrategy = plan?.strategy;
  report.outputs.modelAssignment = plan?.assignment;
  report.outputs.customProviderReachable = plan?.probe?.ok ?? false;

  // Global install: the installer owns <global>/opencode.json and <global>/agents.
  // Merge the global models over the project plan so a project that fell back to
  // free models cannot rewrite the global agents. Project installs keep the
  // project plan.
  const globalAssignment = layout.global ? globalAgentAssignment(layout.configFile, ROSTER) : {};
  // The runtime plan is authoritative: it knows the current catalog and leaves
  // the main agent unpinned so the owner's /models choice still wins. A global
  // install must not retain stale per-agent pins from an older installer run.
  const runtimePlanWins =
    plan?.strategy === "custom-provider" ||
    plan?.strategy === "baseline" ||
    plan?.strategy === "free-fallback";
  const agentAssignment = layout.global
    ? runtimePlanWins
      ? (plan?.assignment ?? {})
      : { ...(plan?.assignment ?? {}), ...globalAssignment }
    : (plan?.assignment ?? {});
  report.outputs.agentAssignment = agentAssignment;
  report.outputs.agentAssignmentSource = layout.global
    ? runtimePlanWins
      ? `runtime model plan (${plan?.strategy})`
      : "global opencode.json (installer-owned)"
    : "project model plan";

  // ---- §6/§7 MCP probe ------------------------------------------------------
  // The installer can prove an MCP URL once, but the runtime must prove it again:
  // the server may have moved, or the project may have received config later.
  let mcpProbe: Awaited<ReturnType<typeof probeMcp>> | undefined;
  const mcp = await stepAsync("probe-mcp", async () => {
    if (!config.mcpUrl) return "skipped (no MCP URL)";
    mcpProbe = await probeMcp(config.mcpUrl);
    if (!mcpProbe.ok) throw new Error(mcpProbe.error ?? "MCP probe failed");
    const names = mcpProbe.tools.map((tool) => tool.name).join(", ");
    return `${mcpProbe.tools.length} tool(s)${names ? `: ${names}` : ""}`;
  });
  report.outputs.mcpUrl = config.mcpUrl || null;
  report.outputs.mcpReachable = mcpProbe?.ok ?? false;
  report.outputs.mcpTools = mcpProbe?.tools.map((tool) => tool.name) ?? [];

  const writeSsotNow = (): { file: string; sha256: string; bytes: number } => {
    const written = writeSsot(root!, scanProject(root!));
    return { file: written.file, sha256: written.sha256, bytes: written.bytes };
  };

  // ---- §3.2 first scan + SSOT ----------------------------------------------
  const fingerprint = step("scan-project", () => scanProject(root!));
  report.outputs.scan = fingerprint
    ? {
        files: fingerprint.totalFiles,
        dirs: fingerprint.totalDirs,
        bytes: fingerprint.totalBytes,
        languages: fingerprint.languages.length,
      }
    : null;
  const ssot = step("write-ssot", () => writeSsot(root!, fingerprint ?? scanProject(root!)));
  report.outputs.ssot = ssot;

  // ---- §4 syllabus ----------------------------------------------------------
  const syllabus = step("ensure-syllabus", () =>
    ensureSyllabus(root!, fingerprint ?? scanProject(root!), ROSTER.map((a) => a.id)),
  );
  report.outputs.syllabus = syllabus;
  // The setup root is scaffolded above instead of through watchProject, so it
  // also needs the template-origin flag. A legacy layout without origin.json
  // starts as the auto template; an agent-authored roadmap stays agent.
  step("origin-flag", () => {
    const roadmap = roadmapFile(root!);
    const roadmapText = fs.existsSync(roadmap) ? fs.readFileSync(roadmap, "utf8") : null;
    const flag = ensureTemplateOrigin(root!, roadmapText);
    return flag ? `${flag.source}${flag.template ? " (template)" : " (agent)"}` : "unset";
  });
  scaffoldedRoots.add(root);

  // ---- §1 agent doors + model binding --------------------------------------
  // Two documented doors, both written at the install root (never in an
  // arbitrary working directory):
  //   <install>/agents/*.md          persona + frontmatter
  //   <install>/opencode.json agents V2 config (model + permissions + system)
  // The editor transform sees no IDs at this point, so pretending it bound them
  // would be a lie in the report.
  //
  // Agent modes are config-level. `agentModes` in zombiecoder/config.json is the
  // switch door: validated here, written to both files, and reloaded below.
  const modePlan = step("agent-modes", () => {
    const result = applyModeOverrides(ROSTER, config.agentModes);
    report.outputs.agentModes = result.applied;
    if (result.rejected.length > 0) report.outputs.agentModeRejections = result.rejected;
    return result;
  });
  const effectiveRoster: AgentDef[] = modePlan?.agents ?? ROSTER;

  const agentsDir = path.join(layout.dir, "agents");
  const modelPins = config.agentModelPins === true;
  // Never write a non-reference ("inherit", "") as the root model.
  const defaultModel =
    normalizeModelRef(plan?.defaultModel) ?? normalizeModelRef(config.baselineModel) ?? BASELINE_MODEL;
  const folder = step("agent-folder", () =>
    ensureAgentFolderAt(agentsDir, effectiveRoster, agentAssignment, modelPins),
  );
  report.outputs.agentFolder = folder;

  const agentConfig = step("agent-config", () =>
    syncAgentConfig(layout.configFile, effectiveRoster, agentAssignment, modelPins, defaultModel),
  );
  report.outputs.agentConfig = agentConfig;

  await stepAsync("agent-reload", async () => {
    await ctx.agent?.reload?.();
    return "reloaded";
  });

  const bound = step("agent-bind", () => {
    const missing = verifyAgentMarkdownAt(agentsDir, effectiveRoster, agentAssignment, modelPins);
    if (!agentConfig?.skipped) {
      missing.push(...verifyAgentConfig(layout.configFile, effectiveRoster, agentAssignment, modelPins));
    }
    if (missing.length > 0) {
      throw new Error(`agent binding incomplete: ${missing.join(", ")}`);
    }
    return modelPins
      ? `${effectiveRoster.length} agents carry ${layout.global ? "global" : "project"} model + shared rules (markdown + config)`
      : `${effectiveRoster.length} agents inherit the session model + shared rules (no per-agent pin)`;
  });
  report.outputs.bound = bound;

  // ---- §6 skills ------------------------------------------------------------
  // Skills live once at <install>/zombiecoder/skills. The installer seeds the
  // offline catalog there; setup only makes sure the core set exists and then
  // registers the shared store. A user-named skill is fetched on demand by the
  // skill_catalog tool, never by writing into this working directory.
  const skillCatalog = await stepAsync("prepare-skills", async () => {
    if (!config.autoSkills) return "skipped (autoSkills=false)";
    const result = await ensureSharedSkills(layout.dir, undefined, {
      repoUrl: config.skillRepo,
      download: false,
    });
    const copied = result.results.filter((item) => item.copied).length;
    const failed = result.results.filter((item) => item.error).length;
    return `${copied} new, ${result.ids.length} shared${failed ? `, ${failed} unavailable` : ""} (${result.skillsDir})`;
  });
  report.outputs.skillCatalog = skillCatalog;

  const skills = step("register-skills", () => {
    const registration = registerSkills(ctx.skill, layout.dir);
    cleanups.push(registration.release);
    report.outputs.skills = "pending (applies after setup returns)";
    watchTransform(
      "register-skills",
      registration.applied,
      (result) => {
        report.outputs.skills = `${result.registered.length} registered${
          result.error ? ` (${result.error})` : ""
        }`;
        updateStep("register-skills", {
          ok: !result.error || result.registered.length > 0,
          detail: `${result.registered.length} registered${
            result.skipped.length ? `, ${result.skipped.length} skipped` : ""
          }`,
          error: result.error,
        });
      },
      () => "skill transform callback did not fire",
    );
    return "registered (apply pending)";
  });
  report.outputs.skills = skills;

  // ---- §6/§7 control surface ------------------------------------------------
  const deps = {
    projectRoot: (sessionID?: string) => {
      const id = String(sessionID ?? "").trim();
      return (id && resolvedSessionRoots.get(id)) || root!;
    },
    installRoot: () => layout.dir,
    storage: ctx.storage,
    refreshSsot: writeSsotNow,
    modelPlan: () => plan,
    agentModes: () => config.agentModes,
    reloadSkills: async () => {
      await ctx.skill?.reload?.();
    },
    reloadAgents: async () => {
      await ctx.agent?.reload?.();
    },
    reloadProviders: async () => {
      await ctx.provider?.reload?.();
      await ctx.model?.reload?.();
    },
    reloadTools: async () => {
      await ctx.tool?.reload?.();
    },
    synthetic: async (input: {
      sessionID: string;
      text: string;
      description?: string;
      metadata?: Record<string, unknown>;
    }) => {
      const door = (ctx as any).session?.synthetic;
      if (typeof door !== "function") throw new Error("session.synthetic unavailable");
      // Synthetic cards arrive in the model request as user messages; remember
      // them so the context hook cannot mistake one for a new user turn.
      await rememberSynthetic(ctx.storage, input.sessionID, input.text);
      await door(input);
    },
    assertPermission: async (input: {
      sessionID: string;
      action: string;
      resources: string[];
      save?: string[];
      metadata?: Record<string, unknown>;
    }) => {
      const door = (ctx as any).permission?.assert;
      if (typeof door !== "function") throw new Error("permission.assert unavailable");
      await door(input);
    },
  };

  const rpc = await stepAsync("register-rpc", () => registerRpc(ctx.rpc, deps));
  report.outputs.rpc = rpc;

  const tools = step("register-tools", () => {
    const registration = registerTools(ctx.tool, deps);
    cleanups.push(registration.release);
    report.outputs.tools = "pending (applies after setup returns)";
    watchTransform(
      "register-tools",
      registration.applied,
      (result) => {
        const own = result.surface.filter((id) => id.startsWith("zombiecoder_")).length;
        report.outputs.tools = `${result.registered.length} registered, ${own} live${
          result.error ? ` (${result.error})` : ""
        }`;
        updateStep("register-tools", {
          ok: !result.error || result.registered.length > 0,
          detail: `${result.registered.length} registered, ${own} live`,
          error: result.error,
        });
      },
      () => "tool transform callback did not fire",
    );
    return "registered (apply pending)";
  });
  report.outputs.tools = tools;

  // Footprint health is part of setup, not only the watchdog: a fresh install
  // must write its problems and the big-project roadmap before the first
  // conversation. The scan is after every setup write, so the counts are real.
  const footprint = step("project-footprint", () => {
    const scanned = scanProject(root!);
    return recordProjectFootprint(root!, scanned);
  });
  report.outputs.footprint = footprint
    ? {
        appended: footprint.appended,
        marker: footprint.marker,
        problems: footprint.problems,
        roadmap: footprint.roadmap,
      }
    : null;

  // Run the first-input evidence pass after every setup write (opencode.json,
  // agent markdown, skills). A stale fingerprint would record the tree as it was
  // before the plugin wrote its own config, then append a second lesson on the
  // next scan.
  const onboarding = step("project-onboarding", () =>
    ensureOnboarding(root!, scanProject(root!), { installRoot: layout.dir }),
  );
  report.outputs.onboarding = onboarding
    ? { created: onboarding.created, marker: onboarding.marker, file: onboarding.file }
    : null;

  // ---- §5 memory + per-agent footprint -------------------------------------
  // Agent switch != model switch. OpenCode V2 keeps the session model when the
  // primary agent changes ("Selecting a primary agent by ID does not change
  // that model"), so a session that picked MiMo in /models still runs MiMo after
  // the breaker moves manu -> jarin. The only honest ways to change the model
  // are (a) an explicit session.switchModel call, owned here, or (b) a subagent
  // child session with its own configured model.
  //
  // Policy: move the model ONLY when the owner opted into per-agent pins
  // (agentModelPins=true) and the next agent has a different resolved model.
  // Never pick a random model as a failure response — an unreproducible fallback
  // is not evidence.
  const modelRefOf = (ref?: string): { providerID: string; id: string } | null => {
    if (typeof ref !== "string") return null;
    const slash = ref.indexOf("/");
    if (slash <= 0 || slash === ref.length - 1) return null;
    return { providerID: ref.slice(0, slash), id: ref.slice(slash + 1) };
  };
  const switchAgentModel = async (args: {
    sessionID: string;
    from: string;
    to: string;
    current?: string;
    projectRoot: string;
  }): Promise<{ switched: boolean; model?: string; reason?: string }> => {
    const { sessionID, from, to, current, projectRoot } = args;
    if (config.agentModelPins !== true) {
      return { switched: false, reason: "agentModelPins=false (session model governs)" };
    }
    const target = agentAssignment[to];
    const ref = modelRefOf(target);
    if (!ref) return { switched: false, reason: `no pinned model for ${to}` };
    if (current && current === target) return { switched: false, reason: "model already selected" };
    const door = (ctx.session as any)?.switchModel;
    if (typeof door !== "function") {
      return { switched: false, reason: "session.switchModel unavailable" };
    }
    try {
      await door({ sessionID, model: ref });
      audit(projectRoot, "plugin", {
        kind: "agent.model.switch",
        sessionID,
        from,
        to,
        model: target,
        ok: true,
      });
      return { switched: true, model: target };
    } catch (error: any) {
      const reason = redact(String(error?.message ?? error));
      audit(projectRoot, "plugin", {
        kind: "agent.model.switch",
        sessionID,
        from,
        to,
        model: target,
        ok: false,
        error: reason,
      });
      return { switched: false, reason };
    }
  };

  // The breaker lives inside the session-hook block, but the tool hook is a
  // separate block. This door keeps one implementation instead of duplicating it.
  let contractFailureDoor:
    | ((input: { sessionID: string; agentID: string; outcome: ContractOutcome }) => Promise<void>)
    | null = null;

  // The response gate reads the turnEvidence ledger (declared above with the
  // session root resolver) instead of trusting a phrase the model wrote.
  if (ctx.session?.hook) {
    const contextHook = await stepAsync("hook-context", () =>
      ctx.session!.hook!("context", async (event: any) => {
        const agentID = String(event?.agent ?? "unknown");
        const sessionID = String(event?.sessionID ?? "unknown");
        const projectRoot = await resolveSessionRoot(sessionID);
        try {
          scaffoldProject(projectRoot);
        } catch (error: any) {
          console.error(
            `[zombiecoder] project scaffold failed for ${projectRoot}: ${String(error?.message ?? error)}`,
          );
        }
        const def = ROSTER.find((a) => a.id === agentID);
        const modelID = event?.model?.modelID ?? event?.model?.id;
        const model =
          event?.model?.providerID && modelID
            ? `${event.model.providerID}/${modelID}`
            : undefined;
        // The live model ref is OpenCode's; the speaking identity is ours. Only
        // catalog-backed facts can call the runner free or local.
        const runner = buildRunnerIdentity(
          def ? { id: def.id, name: def.name, role: def.role } : { id: agentID },
          model,
          {
            freeRefs: plan?.freeRefs,
            localProviders: plan?.localProviders,
            customProviderID: plan?.customProviderID,
          },
        );

        // `session.idle` is not a dependable archive trigger in this runtime: the
        // event stream is subscribed, yet no idle snapshot has ever landed in the
        // audit (both projects had time_idle set and zero session.archive rows).
        // The `context` hook fires on every model request and carries the full
        // message list, so archive the overflow here. Idempotent by message id.
        const sourceMessages = Array.isArray(event?.messages) ? event.messages : [];
        const sanitized = sanitizeUserMessages(sourceMessages);
        let messages = sanitized.messages;
        if (Array.isArray(event?.messages) && sanitized.affected.length) {
          event.messages = messages;
          audit(projectRoot, agentID, {
            kind: "input.sanitized",
            sessionID,
            affected: sanitized.affected,
          });
        }
        if (sessionID && sessionID !== "unknown") {
          // The idle hook has no agent field; remember who spoke last so the
          // snapshot written after the final answer keeps its attribution.
          await ctx.storage.set(`memory/agent/${sessionID}`, agentID);
        }
        if (messages.length > 0) {
          const memory = await keepRecent(ctx.storage, projectRoot, sessionID, messages, agentID);
          if (memory.archived > 0) {
            audit(projectRoot, agentID, {
              kind: "memory.keep",
              sessionID,
              kept: memory.kept,
              archived: memory.archived,
              archiveFile: memory.archiveFile,
            });
          }
        }

        const recent = await readRecent(ctx.storage, sessionID);
        // The focus resolver needs the sentence the user just wrote, not the whole
        // transcript. Walk backwards to the last user turn in the hook payload.
        // Plugin-generated cards (contract preview/result, breaker) are also
        // user messages; skip them so they cannot reset the route.
        const syntheticHashes = await readSyntheticHashes(ctx.storage, sessionID);
        const { text: userMessage, count: userTurnCount } = resolveUserTurn(
          messages,
          (text) => isSyntheticText(text, syntheticHashes),
        );
        const openSyllabus = readSyllabus(projectRoot) ?? "";
        const openProjectContract = openContracts(openSyllabus)[0] ?? null;
        const openContractFields = openProjectContract
          ? parseContract(openSyllabus, openProjectContract.id)
          : null;
        let continuation: string[] = [];
        if (sessionID && openProjectContract) {
          const contractMarker = (await ctx.storage.get(`goal/open/${openProjectContract.id}`)) as
            | { openedAt?: string; session?: string; scope?: string }
            | null
            | undefined;
          const openingSession = contractMarker?.session;
          if (openingSession && openingSession !== sessionID) {
            const visible = readArchive(projectRoot, openingSession)
              .flatMap((record: any) => Array.isArray(record?.archived) ? record.archived : [])
              .filter((message: any) =>
                ["user", "assistant", "message"].includes(String(message?.role ?? "").toLowerCase()) &&
                typeof message?.text === "string" && message.text.trim(),
              )
              .slice(-8);
            let used = 0;
            continuation = visible.map((message: any) => {
              const line = `${String(message.role ?? "message")}: ${String(message.text).replace(/\s+/g, " ").slice(0, 420)}`;
              if (used + line.length > 2400) return "";
              used += line.length;
              return line;
            }).filter(Boolean);
          }
          await ctx.storage.set(`judge/pending/${sessionID}`, {
            contractID: openProjectContract.id,
            openedAt: contractMarker?.openedAt,
          });
          // The adoption write must keep the contract scope: the scope monitor
          // reads it from this marker and an empty scope disables the check
          // (contract scope survives context adoption).
          const adoptedScope = String(contractMarker?.scope || openContractFields?.scope || "");
          await ctx.storage.set(`goal/active/${sessionID}`, {
            id: openProjectContract.id,
            ...(adoptedScope ? { scope: adoptedScope } : {}),
            adoptedAt: new Date().toISOString(),
          });
        }
        if (sessionID && sessionID !== "unknown" && userMessage.trim()) {
          const breakerKey = `agent/breaker/${sessionID}`;
          const breakerState = readBreakerState(await ctx.storage.get(breakerKey), sessionID);
          const lastFailure = breakerState.failures.at(-1);
          const sameFailedRequest = lastFailure?.context?.userIntentHash
            ? lastFailure.context.userIntentHash === hashMessage(userMessage)
            : lastFailure?.context?.userIntent === userMessage;
          if (breakerState.failures.length > 0 && !sameFailedRequest) {
            await ctx.storage.set(breakerKey, readBreakerState(undefined, sessionID));
            audit(projectRoot, agentID, {
              kind: "agent.breaker.reset",
              sessionID,
              reason: "new user request starts a fresh attempt budget",
            });
          }
        }
        // A card is UI, not a user utterance. Strip the ones the plugin itself
        // sent from the model request so the provider cannot turn the journey
        // intake into a second model turn (the duplicate-answer defect).
        const visible = withoutSyntheticMessages(messages, (text) =>
          isSyntheticText(text, syntheticHashes),
        );
        if (visible.removed > 0) {
          messages = visible.messages;
          if (Array.isArray(event?.messages)) event.messages = messages;
          audit(projectRoot, agentID, {
            kind: "input.synthetic",
            sessionID,
            removed: visible.removed,
          });
        }
        // The judge needs the request that opened the contract, not the latest
        // tool-loop message. Freeze the current user turn here; goal_contract
        // open copies it into the contract's intent snapshot.
        if (sessionID && sessionID !== "unknown" && userMessage.trim()) {
          await ctx.storage.set(`judge/request/${sessionID}`, {
            text: userMessage.slice(0, 4000),
            at: new Date().toISOString(),
          });
        }
        const judgeRuntime = await readJudgeRuntimeState(ctx.storage, sessionID);
        const pack = buildContextPack(projectRoot, agentID, recent, userMessage, sessionID, PLUGIN_PARENT, {
          judge: judgeRuntime,
          continuation,
        });
        recordCompactTask(projectRoot, sessionID, userMessage, pack.intent, recent.length);

        // Route state is plugin-owned. It is created per user turn and carried
        // through tool loops; a later context request in the same turn must not
        // reset a contract that is already open.
        const routeAgent = resolveAgentController(agentID, config.agentModes);
        let routeRun: AgentRun | null = null;
        if (routeAgent && config.strictAgentWorkflow !== false) {
          try {
            const previous = await loadRun(ctx.storage, sessionID);
            const sameTurn = Boolean(
              previous &&
                previous.agentID === agentID &&
                previous.turnIndex === userTurnCount &&
                previous.messageHash === hashMessage(userMessage),
            );
            if (!sameTurn) {
              const consentHandoffKey = `goal/handoff/${sessionID}`;
              const consentHandoff = (await ctx.storage.get(consentHandoffKey)) as
                | { status?: string }
                | null
                | undefined;
              if (consentHandoff?.status === "stopped") {
                await ctx.storage.set(consentHandoffKey, {
                  status: "cleared",
                  clearedAt: new Date().toISOString(),
                });
              }
            }
            if (sameTurn) {
              routeRun = previous;
            } else {
              const syllabus = readSyllabus(projectRoot) ?? "";
              const freshSyllabus = !/^### Project onboarding$/m.test(syllabus);
              const focusFiles = pack.focus
                ? [...pack.focus.primary, ...pack.focus.related].map((item) => item.path)
                : [];
              // The syllabus is the durable contract record. Carry an open
              // contract into this new turn instead of starting with null and
              // leaving write tools blocked in investigate forever.
              const openNow = openContracts(syllabus)[0] ?? null;
              const openFields = openNow ? parseContract(syllabus, openNow.id) : null;
              const turn = beginTurn({
                sessionID,
                agentID,
                message: userMessage,
                focus: focusFiles,
                previous,
                freshSyllabus,
                turnIndex: userTurnCount,
                openContract: openNow
                  ? {
                      id: openNow.id,
                      status: "open",
                      at: new Date().toISOString(),
                      ...(openFields?.check ? { check: openFields.check } : {}),
                      ...(openFields?.expected ? { expected: openFields.expected } : {}),
                    }
                  : null,
              });
              routeRun = turn.run;
              await saveRun(ctx.storage, routeRun);
              audit(projectRoot, agentID, {
                kind: "agent.route.start",
                sessionID,
                requestHash: hashMessage(userMessage),
                requestPreview: redact(userMessage).slice(0, 240),
                routeKey: routeRun.routeKey,
                taskKind: routeRun.taskKind,
                phase: routeRun.phase,
                consent: turn.consent,
                continued: turn.continued,
                handedOff: turn.handedOff,
                freshSyllabus,
              });
            }
          } catch (error: any) {
            audit(projectRoot, agentID, {
              kind: "agent.route.error",
              sessionID,
              stage: "context",
              error: redact(String(error?.message ?? error)),
            });
          }
        }

        // Stage 1 must be visible: the user sees the real syllabus/SSOT sizes,
        // the focus files, the input sanitizer count and the route before the
        // model answers. One card per user turn; a tool loop re-enters this
        // hook with the same turnIndex and must not repeat it.
        if (
          sessionID &&
          sessionID !== "unknown" &&
          deps.synthetic &&
          routeRun &&
          routeRun.taskKind !== "trivial"
        ) {
          const journeyKey = `journey/ui/${sessionID}/${userTurnCount}`;
          if (!(await ctx.storage.get(journeyKey))) {
            await ctx.storage.set(journeyKey, { at: new Date().toISOString() });
            // A turn can arrive with only internal notices (subagent error,
            // checkpoint, system update). The open contract still names the
            // work; use its goal rather than showing an empty request.
            const contractID = routeRun.contract?.id || pack.openContractIDs[0] || "";
            const contractFields = contractID
              ? parseContract(readSyllabus(projectRoot) ?? "", contractID)
              : null;
            const journeyRequest =
              userMessage.trim() || contractFields?.goal || contractFields?.input || "";
            try {
              await deps.synthetic(
                uiCard({
                  sessionID,
                  kind: "journey-intake",
                  text: journeyIntakeText({
                    pack,
                    run: routeRun,
                    request: journeyRequest,
                    sanitized: sanitized.affected.length,
                  }),
                }),
              );
            } catch {
              // The audit trail is the durable record; the turn still runs.
            }
          }
        }

        // One merge point for every agent. A roster prompt already carries the
        // shared rules; if the marker is missing (stale or hand-edited agent
        // file) the full persona is pushed at runtime instead of trusting the
        // file. Builtin runners get the identity header + full persona.
        const persona = mergeAgentPersona(agentID);
        const systemText = Array.isArray(event?.system)
          ? event.system.map((part: any) => (typeof part?.text === "string" ? part.text : "")).join("\n")
          : "";
        const systemHasPersona = systemText.includes(PERSONA_MARKER);
        const expectedProfileMarker = routeAgent ? agentProfileMarker(routeAgent.profile) : "";
        const systemHasCurrentPersona =
          persona.kind === "roster"
            ? Boolean(expectedProfileMarker && systemText.includes(expectedProfileMarker))
            : systemHasPersona;
        const personaText = systemHasCurrentPersona ? "" : persona.text;
        const sessionRoots = protectedRoots({ installRoot: PLUGIN_PARENT, sourceRoot: config.sourceRoot });
        const mcpAllow = liveMcpAllow(projectRoot);
        const allowedPhaseTools = routeAgent && routeRun
          ? [
              ...routeAgent.profile.tools.phases[routeRun.phase],
              ...(MCP_PHASES.includes(routeRun.phase) ? mcpAllowPatterns(mcpAllow) : []),
            ]
          : [];
        // The inventory is read from the live config files on every call: a
        // server added (or disabled) while the editor stays open is visible to
        // the very next turn. Project scope wins over the install/global scope.
        const mcpServers = discoverMcpServers([
          path.join(projectRoot, "opencode.json"),
          path.join(projectRoot, ".opencode", "opencode.json"),
          path.join(PLUGIN_PARENT, "opencode.json"),
        ]);
        const binding = coreIntelBlock({
          agentID,
          persona: persona.text,
          servers: mcpServers,
          allow: mcpAllow,
          phase: routeRun?.phase,
          phaseTools: allowedPhaseTools,
          phases: routeAgent?.profile.tools.phases,
          surface: readToolSurface(projectRoot),
          skillCards: pack.skillLite?.matches.map((match) => match.slug) ?? [],
        });
        if (Array.isArray(event?.system) && typeof event.system.push === "function") {
          event.system.push({
            type: "text",
            text: [
              pack.text,
              "",
              ...(personaText ? [personaText, ""] : []),
              binding,
              "",
              "### Session rules (authoritative — do not re-read the plugin to learn them)",
              `- Working directory: ${projectRoot}. Writes are allowed only inside it.`,
              `- Plugin source/install roots are read-only from this session: ${sessionRoots.join(", ") || "none"}. Edit them only from a session whose working directory is inside them.`,
              "- Substantive work: read_syllabus → inspect focused files → goal_contract open (goal, input, deliverable, scope, expected, check, pass, match, intentChecklist) → work → close → verify/respond. A write before `status: open` is blocked.",
              "- Opening the contract correctly: include every term of the frozen request in the `intentChecklist` requirements, give each row a real check that fails now with a distinct `expected` marker, and fix a validation error once instead of retrying the same call.",
              "- Per-step intent check: while a contract is open, every tool step re-verifies the frozen Intent Checklist and request coverage; never edit that checklist.",
              "- Runtime documentation check: training data is old; for current behavior check official docs at runtime and cite the exact URL instead of trusting memory.",
              "- Graph-first: map the project with graph/code-intel tools (`graph`, `global_graph`, `code-intel_map`, `symbol_overview`) before reading files one by one; stop hour-long thinking and act on one short plan.",
              "- Evidence: path, command, exit code or literal marker. Otherwise say UNVERIFIED / NOT_TESTED; never invent a result.",
              "- Evidence quote: copy the exact substring that appeared in the tool result; do not paraphrase a count. End a long check with one short literal marker and cite only that marker.",
              "- SSOT access: `read_ssot` returns only your role's SSOT sections by default; ask `{ section }` for one section or `{ full: true }` only when the task needs the whole map.",
              "- Mid-goal input: if the user adds input while a contract is open, call `goal_contract open` with it; it is recorded as an amendment to the same contract, never a second goal.",
              "- Web research: cite the exact URL. A current or rebrand claim needs the official page; report conflicting pages instead of calling a single secondary article verified.",
              "- MCP is optional and environment-owned: only namespaces in `mcpAllow` are reachable, and only in investigate/work/verify. The plugin's own tools need no MCP server.",
              "",
              "### Agent contract",
              `Active agent: ${routeAgent?.profile.name ?? agentID} (${agentID})`,
              ...(allowedPhaseTools.length > 0
                ? [`Allowed tools in ${routeRun!.phase}: ${allowedPhaseTools.join(", ")}`]
                : []),
              def
                ? `Decision rule: ${def.rule}`
                : `Decision rule: no specialist roster entry for "${agentID}"; the shared ZombieCoder contract above is authoritative.`,
              ...(routeRun
                ? [
                    `Agent route: \`${routeRun.routeKey}\` — task ${routeRun.taskKind}, phase ${routeRun.phase}` +
                      `, class ${routeRun.complexity ?? "unclassified"}${routeRun.fastPath ? " (fast path)" : ""}. ` +
                      `Domain: ${routeRun.domain ?? "general"}; bounded owner/specialist: ${routeRun.domainOwner ?? agentID}. ` +
                      `Minimum process: ${(routeRun.minimumProcess ?? []).join(" → ") || "read the project evidence, find the smallest check, verify"}. ` +
                      "A substantive answer is releasable only after goal_contract PASS; do not claim completion before that.",
                    ...(routeRun.freshSyllabus && routeRun.phase === "footprint"
                      ? [
                          "Fresh syllabus: run `project_onboarding` before investigating. Halim owns the full footprint " +
                            "(current state, server logs, purpose, docs); write it into syllabus.md, never a separate file.",
                        ]
                      : []),
                    ...(routeRun.externalResearch
                      ? [
                          "External research: this is a general web question, not a project inspection. " +
                            "Use `websearch`/`webfetch` and cite the exact URL; do not run " +
                            "`project_investigation` for it. A web tool result is the release evidence.",
                        ]
                      : []),
                    ...(routeRun.turnIndex === 1 && routeRun.taskKind !== "trivial" && !routeRun.externalResearch
                      ? [
                          "First turn enforcement: run `project_investigation` before answering; " +
                            "`project_fingerprint` and `read` are inputs, not the release. " +
                            "If the pack routed a native skill, load it with `skill` and run its baseline. " +
                            "An answer before the investigation phase is blocked by the response gate.",
                        ]
                      : []),
                  ]
                : []),
              'Start every response with "ভাইয়া". Chat in Bengali; code and shortcuts in English.',
              "The context pack carries the relevant SSOT, syllabus, memory, focus files, and contract status. Read full files or archives only when this request needs details not in the pack.",
              "Active agent retains task ownership. Delegate only a bounded review allowed by the permission matrix; integrate the result and report under the active agent's name.",
              "Evidence before confidence. No evidence means no verified answer.",
              `Context status: ${pack.uiLine}`,
            ].join("\n"),
          });
        }

        audit(projectRoot, agentID, {
          kind: "context",
          sessionID,
          model,
          kept: recent.length,
          messages: Array.isArray(event?.messages) ? event.messages.length : 0,
          contextPackBytes: pack.bytes,
          routeKey: routeRun?.routeKey,
          taskKind: routeRun?.taskKind,
          domain: routeRun?.domain ?? "general",
          domainOwner: routeRun?.domainOwner ?? agentID,
          minimumProcess: routeRun?.minimumProcess ?? [],
          ssotBytes: pack.ssot.bytes,
          syllabusBytes: pack.syllabus.bytes,
          ssotExcerptBytes: pack.ssotExcerptBytes,
          syllabusExcerptBytes: pack.syllabusExcerptBytes,
          memoryArchives: pack.memory.archives,
          uiLine: pack.uiLine,
          persona: persona.kind,
          // The binding line the model actually saw: a live MCP count and the
          // gated namespace count make "the agent did not know" auditable.
          mcpDeclared: mcpServers.filter((server) => !server.disabled).length,
          mcpGated: mcpAllow.length,
          bindingBytes: Buffer.byteLength(binding, "utf8"),
          // Bytes actually pushed, not the persona's size: an existing prompt
          // must stay a single copy.
          personaBytes: Buffer.byteLength(personaText, "utf8"),
          personaEnforced: systemHasCurrentPersona || personaText.length > 0,
          personaSource: systemHasCurrentPersona ? "system" : personaText ? "runtime" : "none",
          runnerKind: runner.kind,
          runnerRef: runner.ref,
          runnerEvidence: runner.evidence,
        });
      }),
    );
    if (contextHook) cleanups.push(() => contextHook.dispose());

    const compactionHook = await stepAsync("hook-compaction", () =>
      ctx.session!.hook!("compaction", async (event: any) => {
        const agentID = String(event?.agent ?? "unknown");
        const sessionID = String(event?.sessionID ?? "unknown");
        const projectRoot = await resolveSessionRoot(sessionID);
        const messages = Array.isArray(event?.messages) ? event.messages : [];
        const result = await keepRecent(ctx.storage, projectRoot, sessionID, messages, agentID);
        audit(projectRoot, agentID, {
          kind: "compaction",
          sessionID,
          kept: result.kept,
          archived: result.archived,
          archiveFile: result.archiveFile,
        });
      }),
    );
    if (compactionHook) cleanups.push(() => compactionHook.dispose());

    // A turn's final answer is written after the last `context` hook, so a
    // context-only archive would lose it until the next user turn (or forever,
    // if the app is upgraded first). `experimental.idle` is the documented
    // "session finished model work" hook and carries the closing state.
    const idleHook = await stepAsync("hook-idle", () =>
      ctx.session!.hook!("experimental.idle", async (event: any) => {
        const sessionID = String(event?.sessionID ?? "unknown");
        if (!sessionID || sessionID === "unknown") return;
        if (!ctx.session?.context) return;
        const projectRoot = await resolveSessionRoot(sessionID);
        try {
          const messages = await ctx.session.context({ sessionID });
          const agentID = (await ctx.storage.get(`memory/agent/${sessionID}`)) as string | undefined;
          const result = await archiveSessionSnapshot(ctx.storage, projectRoot, sessionID, messages, agentID);
          audit(projectRoot, agentID ?? "plugin", {
            kind: "session.archive",
            sessionID,
            kept: result.kept,
            archived: result.archived,
            archiveFile: result.archiveFile,
            ok: true,
          });
        } catch (error: any) {
          const message = redact(String(error?.message ?? error));
          audit(projectRoot, "plugin", { kind: "session.archive", sessionID, ok: false, error: message });
          console.error(`[zombiecoder] idle archive failed for ${sessionID}: ${message}`);
        }
      }),
    );
    if (idleHook) cleanups.push(() => idleHook.dispose());

    step("archive-session-idle", () => {
      if (!ctx.event?.subscribe || !ctx.session?.context) {
        return "skipped (session event/context API unavailable)";
      }
      const controller = new AbortController();
      const task = (async () => {
        try {
          for await (const event of ctx.event!.subscribe!({ signal: controller.signal })) {
            if (event?.type !== "session.idle") continue;
            const sessionID = String(event?.data?.sessionID ?? "").trim();
            if (!sessionID) continue;
            const projectRoot = await resolveSessionRoot(sessionID);
            try {
              const messages = await ctx.session!.context!({ sessionID });
              const result = await archiveSessionSnapshot(ctx.storage, projectRoot, sessionID, messages);
              audit(projectRoot, "plugin", {
                kind: "session.archive",
                sessionID,
                kept: result.kept,
                archived: result.archived,
                archiveFile: result.archiveFile,
                ok: true,
              });
            } catch (error: any) {
              const message = redact(String(error?.message ?? error));
              audit(projectRoot, "plugin", {
                kind: "session.archive",
                sessionID,
                ok: false,
                error: message,
              });
              console.error(`[zombiecoder] session archive failed for ${sessionID}: ${message}`);
            }
          }
        } catch (error: any) {
          if (!controller.signal.aborted) {
            const message = redact(String(error?.message ?? error));
            audit(root!, "plugin", { kind: "session.archive.subscription", ok: false, error: message });
            console.error(`[zombiecoder] session archive subscription failed: ${message}`);
          }
        }
      })();
      cleanups.push(async () => {
        controller.abort();
        await task;
      });
      return "subscribed to session.idle";
    });

    const modelHook = await stepAsync("hook-model-request", () =>
      ctx.session!.hook!("model.request", async (event: any) => {
        const projectRoot = await resolveSessionRoot(String(event?.sessionID ?? "unknown"));
        audit(projectRoot, String(event?.agent ?? "unknown"), {
          kind: "model.request",
          sessionID: event?.sessionID,
          model:
            event?.model?.providerID && (event?.model?.modelID ?? event?.model?.id)
              ? `${event.model.providerID}/${event.model.modelID ?? event.model.id}`
              : undefined,
          requestKind: event?.kind,
        });
      }),
    );
    if (modelHook) cleanups.push(() => modelHook.dispose());

    // Session index bookkeeping: the first time we see a session, record it.
    const sessionHook = await stepAsync("hook-session-index", () =>
      ctx.session!.hook!("prompt", async (event: any) => {
        const sessionID = String(event?.sessionID ?? "unknown");
        // A new user turn starts a new evidence window: last turn's test run
        // cannot certify this turn's claim.
        turnEvidence.delete(sessionID);
        const projectRoot = await resolveSessionRoot(sessionID);
        try {
          scaffoldProject(projectRoot);
        } catch (error: any) {
          console.error(
            `[zombiecoder] project scaffold failed for ${projectRoot}: ${String(error?.message ?? error)}`,
          );
        }
        // An empty patch only refreshes updatedAt; it must not reset the kept
        // count written by the compaction hook.
        touchIndex(projectRoot, sessionID, {});
      }),
    );
    if (sessionHook) cleanups.push(() => sessionHook.dispose());

    // ---- circuit breaker ---------------------------------------------------
    // No handoff, no model switch: one agent owns the failure and retries with
    // the evidence attached. After BREAKER_LIMIT failures the breaker stops and
    // tells the user exactly what is missing.
    const breakerInflight = new Set<string>();

    const runBreaker = async (input: {
      sessionID: string;
      agentID: string;
      failure: BreakerFailure;
      blockedText: string;
      queueRetry: boolean;
      model?: string;
      source: "response_gate" | "contract_failure" | "docs_failure";
      extra?: Record<string, unknown>;
    }) => {
      const { sessionID, agentID, failure, model } = input;
      if (!sessionID || sessionID === "unknown") return;
      if (breakerInflight.has(sessionID)) return;
      const projectRoot = await resolveSessionRoot(sessionID);
      const session = ctx.session as any;
      const key = `agent/breaker/${sessionID}`;
      breakerInflight.add(sessionID);
      try {
        const recent = await readRecent(ctx.storage, sessionID);
        let userIntent = [...recent]
          .reverse()
          .find((message) => message.role?.toLowerCase() === "user")?.text;
        if (!userIntent) {
          // The context hook freezes the current user turn before any failure
          // can fire; use it so a failure still carries the request it belongs
          // to when the recent memory list has no user message yet.
          const frozen = (await ctx.storage.get(`judge/request/${sessionID}`)) as
            | { text?: string }
            | null
            | undefined;
          if (typeof frozen?.text === "string" && frozen.text.trim()) userIntent = frozen.text;
        }
        const trackedFailure: BreakerFailure = userIntent
          ? {
              ...failure,
              context: {
                ...failure.context,
                userIntent: userIntent.slice(0, 2400),
                userIntentHash: hashMessage(userIntent),
              },
            }
          : failure;
        const state = readBreakerState(await ctx.storage.get(key), sessionID);
        const { state: nextState, decision } = decideBreaker(state, trackedFailure, BREAKER_LIMIT);
        await ctx.storage.set(key, nextState);
        audit(projectRoot, "plugin", {
          kind: "agent.failure",
          sessionID,
          agent: agentID,
          model,
          source: input.source,
          reason: trackedFailure.reason,
          violations: trackedFailure.context?.violations,
          detail: trackedFailure.context?.detail,
          failures: nextState.failures.length,
          limit: BREAKER_LIMIT,
          ...input.extra,
        });
        // Cards go through the surface helper, which records the text before
        // sending it. A direct session.synthetic call skipped that record and
        // the next request treated the breaker card as a brand-new user turn.
        const notify = deps.synthetic;
        if (typeof notify !== "function") {
          audit(projectRoot, "plugin", {
            kind: "agent.escalation",
            sessionID,
            from: agentID,
            ok: false,
            reason: "synthetic card door unavailable",
          });
          return;
        }
        if (decision.action === "stop") {
          await notify(
            uiCard({
              sessionID,
              kind: "circuit-breaker-stop",
              text: unresolvedMessage(nextState, decision.limit),
            }),
          );
          audit(projectRoot, "plugin", {
            kind: "agent.breaker.open",
            sessionID,
            agent: agentID,
            tried: nextState.agents,
            failures: nextState.failures.length,
          });
          return;
        }
        // Same agent, same model, same accountability. The retry carries the
        // failure evidence; there is no switchAgent and no delegation.
        await notify(
          uiCard({
            sessionID,
            kind: "circuit-breaker-retry",
            text: statusMessage(trackedFailure, decision),
          }),
        );
        if (input.queueRetry) {
          if (typeof session?.prompt !== "function") {
            audit(projectRoot, "plugin", {
              kind: "agent.escalation",
              sessionID,
              from: agentID,
              ok: false,
              reason: "session.prompt unavailable",
            });
            return;
          }
          await session.prompt({
            sessionID,
            text: retryPrompt(trackedFailure, input.blockedText, decision),
            delivery: "queue",
          });
        }
        audit(projectRoot, "plugin", {
          kind: "agent.escalation",
          sessionID,
          from: agentID,
          to: agentID,
          action: input.queueRetry ? "retry" : "continue",
          attempt: decision.attempt,
          limit: decision.limit,
          ok: true,
          reason: trackedFailure.reason,
          model,
        });
      } catch (error: any) {
        audit(projectRoot, "plugin", {
          kind: "agent.escalation",
          sessionID,
          from: agentID,
          ok: false,
          error: redact(String(error?.message ?? error)),
        });
      } finally {
        breakerInflight.delete(sessionID);
      }
    };

    const escalateGateBlock = async (input: {
      sessionID: string;
      agentID: string;
      model?: string;
      protocol: string;
      blockedText: string;
      verdict: { reason: string; violations: string[]; matched: string[] };
    }) => {
      const failure: BreakerFailure = {
        agent: input.agentID,
        kind: "response_gate",
        reason: input.verdict.reason,
        at: new Date().toISOString(),
        context: breakerContext(input.verdict, input.blockedText, {
          model: input.model,
          detail: `protocol=${input.protocol}`,
        }),
      };
      await runBreaker({
        sessionID: input.sessionID,
        agentID: input.agentID,
        failure,
        blockedText: input.blockedText,
        queueRetry: true,
        model: input.model,
        source: "response_gate",
      });
    };

    const escalateContractFailure = async (input: {
      sessionID: string;
      agentID: string;
      outcome: ContractOutcome;
    }) => {
      const { outcome } = input;
      const detail = [
        outcome.id ? `contract=${outcome.id}` : "",
        outcome.status ? `status=${outcome.status}` : "",
        outcome.check ? `check=${outcome.check}` : "",
        typeof outcome.exitCode === "number" ? `exit=${outcome.exitCode}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      const docsCheck = /docs[:_-]?check/i.test(outcome.check ?? "");
      const failure: BreakerFailure = {
        agent: input.agentID,
        kind: docsCheck ? "docs_failure" : "contract_failure",
        reason: outcome.reason || `goal_contract ${outcome.id ?? ""} ${outcome.status}`,
        at: new Date().toISOString(),
        context: {
          detail,
          blockedPreview: String(outcome.observed ?? "").slice(0, 240),
        },
      };
      await runBreaker({
        sessionID: input.sessionID,
        agentID: input.agentID,
        failure,
        blockedText: outcome.observed ?? "",
        queueRetry: false,
        source: docsCheck ? "docs_failure" : "contract_failure",
        extra: { contract: outcome.id, expected: outcome.expected },
      });
    };
    contractFailureDoor = escalateContractFailure;

    // Hard response gate: only the primary assistant answer is gated. Title,
    // compaction and generate calls are internal and must stay untouched.
    if (config.responseGate !== false) {
      const responseHook = await stepAsync("hook-response-gate", () =>
        ctx.session!.hook!("http.response", async (event: any) => {
          if (event?.kind !== "primary") return;
          if (!(event?.response instanceof Response)) return;
          if (event.response.status >= 400) return;
          const modelID = event?.model?.modelID ?? event?.model?.id;
          const model =
            event?.model?.providerID && modelID
              ? `${event.model.providerID}/${modelID}`
              : undefined;
          const projectRoot = await resolveSessionRoot(String(event?.sessionID ?? "unknown"));
          try {
            scaffoldProject(projectRoot);
          } catch (error: any) {
            console.error(
              `[zombiecoder] project scaffold failed for ${projectRoot}: ${String(error?.message ?? error)}`,
            );
          }
          try {
            const sessionID = String(event?.sessionID ?? "unknown");
            let routeRun: AgentRun | null = null;
            let routeNext: AgentRun | null = null;
            let routeRelease: ReleaseCheck | null = null;
            if (config.strictAgentWorkflow !== false) {
              try {
                routeRun = await loadRun(ctx.storage, sessionID);
                routeNext = routeRun;
              } catch (error: any) {
                audit(projectRoot, String(event?.agent ?? "unknown"), {
                  kind: "agent.route.error",
                  sessionID,
                  stage: "response-load",
                  error: redact(String(error?.message ?? error)),
                });
              }
            }
            const persistRoute = async () => {
              if (routeNext && routeNext !== routeRun) {
                await saveRun(ctx.storage, routeNext);
                audit(projectRoot, String(event?.agent ?? "unknown"), {
                  kind: "agent.route.answer",
                  sessionID,
                  routeKey: routeNext.routeKey,
                  phase: routeNext.phase,
                });
              }
            };
            const gateOptions: GateOptions = { allowedRoot: projectRoot };
            gateOptions.evidence = turnEvidence.get(sessionID) ?? { entries: [] };
            gateOptions.contract = routeRun?.contract ?? null;
            // A worker answer is released only by a plugin-generated
            // deterministic checklist verdict for the active contract.
            let judgeState: { due: boolean; verdict: JudgeVerdict | null; contractID: string } = {
              due: false,
              verdict: null,
              contractID: "",
            };
            try {
              const pending = (await ctx.storage.get(`judge/pending/${sessionID}`)) as
                | { contractID?: string; openedAt?: string; clearedAt?: string }
                | null
                | undefined;
              const routeContract = routeRun?.contract ?? null;
              const routeContractOpen =
                Boolean(routeContract) &&
                String(routeContract?.status ?? "").toUpperCase() === "OPEN";
              const contractID = routeContractOpen ? String(routeContract?.id ?? "") : "";
              if (contractID) {
                const clock = (await ctx.storage.get(`judge/contract/${contractID}`)) as
                  | { openedAt?: string }
                  | null
                  | undefined;
                let verdict = (await ctx.storage.get(`judge/verdict/${contractID}`)) as
                  | JudgeVerdict
                  | null
                  | undefined;
                // Self-heal a contract that closed PASS before the close gate
                // existed: its real result is already in storage, so build the
                // verdict from that result instead of asking for a subagent.
                if (!verdict && String(routeRun?.contract?.status ?? "").toUpperCase() === "PASS") {
                  const result = (await ctx.storage.get(`goal/result/${contractID}`)) as
                    | {
                        status?: string;
                        exitCode?: number | null;
                        observed?: string;
                        expected?: string;
                        reason?: string;
                      }
                    | null
                    | undefined;
                  if (result) {
                    verdict = judgeVerdictFromClose({
                      contractID,
                      status: String(result.status ?? "").toUpperCase() === "PASS" ? "PASS" : "FAIL",
                      exitCode: typeof result.exitCode === "number" ? result.exitCode : null,
                      observed: String(result.observed ?? ""),
                      expected: String(result.expected ?? ""),
                      reason: result.reason,
                    });
                    await ctx.storage.set(`judge/verdict/${contractID}`, verdict);
                  }
                }
                judgeState = {
                  due: contractJudgeDue(routeContract, clock?.openedAt ?? pending?.openedAt),
                  verdict: verdict ?? null,
                  contractID,
                };
              } else if (pending?.contractID) {
                // A closed or replaced contract must not keep the response gate
                // blocked through a stale pending marker.
                await ctx.storage.set(`judge/pending/${sessionID}`, {
                  clearedAt: new Date().toISOString(),
                });
              }
            } catch (error: any) {
              audit(projectRoot, String(event?.agent ?? "unknown"), {
                kind: "intent_check.state.error",
                sessionID,
                error: redact(String(error?.message ?? error)),
              });
            }
            // The user must see why the answer stopped. One card per contract,
            // not one per retry: repeated notices are noise, not evidence.
            if (judgeState.due && !judgeState.verdict && judgeState.contractID) {
              const dueKey = `judge/ui/${judgeState.contractID}/due`;
              if (!(await ctx.storage.get(dueKey))) {
                await ctx.storage.set(dueKey, { at: new Date().toISOString() });
                try {
                  await deps.synthetic(
                    uiCard({
                      sessionID,
                      kind: "intent-check-pending",
                      text: [
                        "Intent judge due",
                        "",
                        `Contract: ${judgeState.contractID}`,
                        "A goal contract is active and has no deterministic PASS yet. The worker answer is blocked until the plugin runs the close check and every frozen intent requirement.",
                        "",
                        "Next: close the contract with `goal_contract`; the plugin records the verdict from the real exit code and output. No subagent is needed.",
                      ].join("\n"),
                    }),
                  );
                } catch {
                  // The gate still blocks; the audit trail is the durable record.
                }
              }
            }
            if (routeRun) {
              gateOptions.route = (parsed) => {
                const routed = routeForResponse(routeRun, parsed);
                routeNext = routed.run;
                routeRelease = routed.check;
                if (!routed.check.ok) {
                  return { passed: false, reason: routed.check.reason };
                }
                const judge = judgeGate({
                  due: judgeState.due,
                  verdict: judgeState.verdict,
                  contractID: judgeState.contractID || undefined,
                });
                return {
                  passed: judge.ok,
                  reason: judge.ok ? routed.check.reason : judge.reason,
                };
              };
            }
            const result = await applyResponseGate(event.response, gateOptions);
            event.response = result.response;
            await persistRoute();

            // A passing final answer closes the incident: the next user question
            // must not inherit an old failure count.
            const resetBreaker = async () => {
              const breakerKey = `agent/breaker/${String(event?.sessionID ?? "unknown")}`;
              const previous = readBreakerState(
                await ctx.storage.get(breakerKey),
                String(event?.sessionID ?? "unknown"),
              );
              if (previous.failures.length > 0) {
                await ctx.storage.set(breakerKey, {
                  sessionID: previous.sessionID,
                  agents: [],
                  failures: [],
                });
                audit(projectRoot, "plugin", {
                  kind: "agent.breaker.reset",
                  sessionID: previous.sessionID,
                  failures: previous.failures.length,
                });
              }
            };

            // Streamed answers are never buffered and never replaced: the text
            // already reached the user. The verdict is only known when the body
            // ends, so audit and escalate there instead of delaying the stream.
            if (result.streamed) {
              const settlement = result.settled.then(async ({ verdict, parsed }) => {
                await persistRoute();
                audit(projectRoot, String(event?.agent ?? "unknown"), {
                  kind: "response.gate",
                  sessionID: event?.sessionID,
                  model,
                  passed: verdict.passed,
                  supported: verdict.supported,
                  protocol: parsed.protocol,
                  toolCalls: parsed.toolCalls,
                  reason: verdict.reason,
                  matched: verdict.matched,
                  violations: verdict.violations,
                  route: routeRelease,
                  streamed: true,
                });
                if (!verdict.passed) {
                  await escalateGateBlock({
                    sessionID: String(event?.sessionID ?? "unknown"),
                    agentID: String(event?.agent ?? "unknown"),
                    model,
                    protocol: parsed.protocol,
                    blockedText: parsed.text,
                    verdict,
                  });
                } else if (!parsed.toolCalls) {
                  await resetBreaker();
                }
              });
              settlement.catch((error: any) => {
                audit(projectRoot, "plugin", {
                  kind: "response.gate.error",
                  sessionID: event?.sessionID,
                  error: String(error?.message ?? error),
                });
              });
              // Exposed so callers (and tests) can await the deferred work.
              (event as any).zombiecoderSettled = settlement;
              return;
            }

            audit(projectRoot, String(event?.agent ?? "unknown"), {
              kind: "response.gate",
              sessionID: event?.sessionID,
              model,
              passed: result.verdict.passed,
              supported: result.verdict.supported,
              protocol: result.parsed.protocol,
              toolCalls: result.parsed.toolCalls,
              reason: result.verdict.reason,
              matched: result.verdict.matched,
              violations: result.verdict.violations,
              route: routeRelease,
            });
            if (!result.verdict.passed) {
              await escalateGateBlock({
                sessionID: String(event?.sessionID ?? "unknown"),
                agentID: String(event?.agent ?? "unknown"),
                model,
                protocol: result.parsed.protocol,
                blockedText: result.parsed.text,
                verdict: result.verdict,
              });
            } else if (!result.parsed.toolCalls) {
              await resetBreaker();
            }
          } catch (error: any) {
            audit(projectRoot, String(event?.agent ?? "unknown"), {
              kind: "response.gate.error",
              sessionID: event?.sessionID,
              model,
              error: String(error?.message ?? error),
            });
          }
        }),
      );
      if (responseHook) cleanups.push(() => responseHook.dispose());
    }
  } else {
    report.steps.push({ step: "hook-context", ok: false, error: "ctx.session.hook not available" });
  }

  // ---- per-agent tool footprint --------------------------------------------
  if (ctx.tool?.hook) {
    // A write before the pre-work card is not a detail; it is the exact promise
    // the user asked us to keep. Block the call, log the attempt, and let the
    // agent ask for consent. The syllabus ledger itself is plugin-owned: an
    // agent must not hand-write a goal result and call it closed.
    const blockHook = await stepAsync("hook-tool-before", () =>
      ctx.tool!.hook!("execute.before", async (event: any) => {
        const tool = String(event?.tool ?? "").trim().toLowerCase();
        const sessionID = String(event?.sessionID ?? "unknown");
        if (!sessionID || sessionID === "unknown") return;
        const agentID = String(event?.agent ?? "unknown");
        const projectRoot = await resolveSessionRoot(sessionID);
        const input = (event?.input ?? {}) as Record<string, unknown>;
        const consentHandoff = (await ctx.storage.get(`goal/handoff/${sessionID}`)) as
          | { status?: string; reason?: string }
          | null
          | undefined;
        if (consentHandoff?.status === "stopped") {
          audit(projectRoot, agentID, {
            kind: "goal_contract.handoff.block",
            sessionID,
            tool,
            reason: consentHandoff.reason ?? "contract consent was rejected",
          });
          throw new Error(
            "goal_contract consent was rejected for this task. No further project tools or checks may run; hand over and wait for a new user instruction.",
          );
        }
        const launches = tool === "subagent" || tool === "task";

        // Persona is a capability boundary, not a prompt hint. An unknown agent,
        // or a roster agent whose persona could not be produced, must not change
        // the project or start children. Hidden host agents (title/summary/
        // compaction) are exempt because they never touch project files.
        const persona = mergeAgentPersona(agentID);
        const personaMissing =
          (agentID === "unknown" || persona.kind === "none") && !isInternalAgent(agentID);
        if (personaMissing && (launches || isMutatingToolCall(tool, input))) {
          audit(projectRoot, agentID, {
            kind: "agent.persona.block",
            sessionID,
            tool,
            persona: persona.kind,
            reason: "no ZombieCoder persona bound to this agent",
          });
          throw new Error(
            `agent "${agentID}" has no ZombieCoder persona; mutating tools and subagent launches are blocked`,
          );
        }

        // The per-agent matrix restricts every launch to explicit, bounded targets.
        if (launches) {
          if (!canDelegate(agentID)) {
            audit(projectRoot, agentID, {
              kind: "agent.delegation.block",
              sessionID,
              tool,
              reason: "agent is not a delegator",
            });
            throw new Error(
              `agent "${agentID}" has no delegation targets; finish your own slice`,
            );
          }
          const batch = requestedChildren(input);
          if (batch > MAX_PARALLEL_SPECIALISTS) {
            audit(projectRoot, agentID, {
              kind: "agent.delegation.block",
              sessionID,
              tool,
              requested: batch,
              limit: MAX_PARALLEL_SPECIALISTS,
            });
            throw new Error(`at most ${MAX_PARALLEL_SPECIALISTS} specialists may run in one batch`);
          }
          const requested: string[] = [];
          const single = String(input.agent ?? input.subagent ?? input.subagent_type ?? "").trim();
          if (single) requested.push(single);
          for (const group of [input.tasks, input.agents, input.subagents]) {
            if (!Array.isArray(group)) continue;
            for (const item of group) {
              if (typeof item === "string") requested.push(item);
              else if (item && typeof item === "object") {
                const value = String(
                  (item as any).agent ?? (item as any).subagent ?? (item as any).subagent_type ?? "",
                ).trim();
                if (value) requested.push(value);
              }
            }
          }
          const unique = [...new Set(requested)];
          if (unique.length === 0) {
            audit(projectRoot, agentID, {
              kind: "agent.delegation.block",
              sessionID,
              tool,
              reason: "missing target",
            });
            throw new Error("a subagent launch needs a roster specialist id");
          }
          for (const target of unique) {
            if (target === agentID) {
              audit(projectRoot, agentID, {
                kind: "agent.delegation.block",
                sessionID,
                tool,
                target,
                reason: "an agent cannot launch itself",
              });
              throw new Error(`agent "${agentID}" cannot launch itself`);
            }
            if (!isRosterAgent(target)) {
              audit(projectRoot, agentID, {
                kind: "agent.delegation.block",
                sessionID,
                tool,
                target,
                reason: "target is not a roster specialist",
              });
              throw new Error(
                `subagent target "${target}" is not a ZombieCoder roster specialist; builtin or unknown agents cannot be launched`,
              );
            }
            if (!allowedSpecialistTargets(agentID).includes(target)) {
              audit(projectRoot, agentID, {
                kind: "agent.delegation.block",
                sessionID,
                tool,
                target,
                allowed: allowedSpecialistTargets(agentID),
                reason: "target is not in this agent's bounded delegation matrix",
              });
              throw new Error(`agent "${agentID}" may not launch "${target}"; allowed specialists: ${allowedSpecialistTargets(agentID).join(", ") || "none"}`);
            }
            const verdict = subagentGuard(target, config.agentModes);
            if (!verdict.allowed) {
              audit(projectRoot, agentID, {
                kind: "agent.mode.block",
                sessionID,
                tool,
                target,
                mode: verdict.mode ?? null,
                reason: verdict.reason,
              });
              throw new Error(verdict.reason);
            }
          }
          // A child without the envelope restarts the investigation from zero.
          // Require the rendered block before the host spends a model call.
          const prompts: string[] = [];
          const directPrompt = input.prompt ?? input.message ?? input.query ?? input.text;
          if (typeof directPrompt === "string" && directPrompt.trim()) prompts.push(directPrompt);
          for (const group of [input.tasks, input.agents, input.subagents]) {
            if (!Array.isArray(group)) continue;
            for (const item of group) {
              if (!item || typeof item !== "object") continue;
              const value = (item as any).prompt ?? (item as any).message ?? (item as any).query ?? (item as any).text;
              if (typeof value === "string" && value.trim()) prompts.push(value);
            }
          }
          const check = prompts.length > 0
            ? prompts.map(validateEnvelopePrompt).find((result) => !result.ok)
            : { ok: false, missing: ["prompt with SUBAGENT ENVELOPE"] };
          if (check && !check.ok) {
            audit(projectRoot, agentID, {
              kind: "agent.envelope.block",
              sessionID,
              tool,
              targets: unique,
              missing: check.missing,
            });
            throw new Error(
              `subagent launch needs a bounded context envelope (missing: ${check.missing.join(", ")}). ` +
                "Call `subagent_context` with the original intent and approved goal, then pass its text as the prompt prefix.",
            );
          }
          return;
        }

        const controller = resolveAgentController(agentID, config.agentModes);
        let activeAgentRun: AgentRun | null = null;
        if (controller && config.strictAgentWorkflow !== false) {
          activeAgentRun = await loadRun(ctx.storage, sessionID);
          if (!activeAgentRun || activeAgentRun.agentID !== agentID) {
            audit(projectRoot, agentID, {
              kind: "agent.tool_policy.block",
              sessionID,
              tool,
              reason: "missing or mismatched active agent route",
            });
            throw new Error(`agent route missing for ${agentID}; refresh the request before using tools`);
          }
          const breakerState = readBreakerState(
            await ctx.storage.get(`agent/breaker/${sessionID}`),
            sessionID,
          );
          if (
            breakerStoppedFor(breakerState, {
              agent: agentID,
              intentHash: activeAgentRun.messageHash,
            })
          ) {
            audit(projectRoot, agentID, {
              kind: "agent.breaker.tool_block",
              sessionID,
              tool,
              failures: breakerState.failures.length,
              reason: "breaker opened for this user request",
            });
            throw new Error(
              "circuit breaker is open for this request after the initial attempt and two retries; tool execution is blocked. Report the current state, the failure evidence, and what prevented completion.",
            );
          }
          // The read-only fast path keeps the run at intake so it can answer
          // without the forced footprint walk. The tool surface stays the one
          // the same turn would have had at investigate; writes are still
          // blocked by the goal-contract gate below.
          const policyPhase =
            activeAgentRun.taskKind === "readonly" && activeAgentRun.fastPath && activeAgentRun.phase === "intake"
              ? "investigate"
              : activeAgentRun.phase;
          // MCP namespaces are environment-owned. The plugin does not know a
          // server name in advance; it only honors the live `mcpAllow` list and
          // the investigate/work/verify phases. An empty list denies every MCP
          // tool. The live read matters: an installer update must not wait for
          // an editor restart before the new namespace becomes reachable.
          const mcpAllow = liveMcpAllow(projectRoot);
          const mcpAllowed = mcpToolAllowedInPhase(tool, policyPhase, mcpAllow);
          if (!controller.allows(tool, policyPhase) && !mcpAllowed) {
            const nextPhases = legalNext(activeAgentRun.taskKind, policyPhase);
            audit(projectRoot, agentID, {
              kind: "agent.tool_policy.block",
              sessionID,
              tool,
              phase: activeAgentRun.phase,
              ...(policyPhase === activeAgentRun.phase ? {} : { policyPhase }),
              reason: "tool is not allowed in this agent phase",
            });
            const allowedNow = controller.profile.tools.phases[policyPhase] ?? [];
            const mcpHint = mcpDeniedHint(tool, policyPhase, mcpAllow);
            throw new Error(
              deniedToolGuidance({
                tool,
                agentID,
                phase: policyPhase,
                phaseTools: allowedNow,
                phases: controller.profile.tools.phases,
                nextPhases,
                ...(mcpHint ? { mcpHint } : {}),
              }),
            );
          }
        }

        // Per-step intent check: while a contract is open, re-verify the frozen
        // Intent Checklist before every tool call, read or write. Real contracts
        // always carry a `goal/open/<id>` marker and a checklist; a legacy
        // hand-written block without both keeps the old tool gate.
        {
          const openSyllabus = readSyllabus(projectRoot) ?? "";
          const openContract = openContracts(openSyllabus)[0];
          if (openContract) {
            const marker = (await ctx.storage.get(`goal/open/${openContract.id}`)) as
              | { intentRequest?: string; intentChecklistDigest?: string }
              | null
              | undefined;
            const hasChecklist = Boolean(parseIntentChecklist(openSyllabus, openContract.id));
            if (marker || hasChecklist) {
              const intentStored = (await ctx.storage.get(`judge/intent/${openContract.id}`)) as
                | { request?: string }
                | null
                | undefined;
              const request = String(marker?.intentRequest ?? intentStored?.request ?? "");
              const step = verifyOpenIntentStep({
                syllabus: openSyllabus,
                contractID: openContract.id,
                request,
                ...(marker?.intentChecklistDigest ? { expectedDigest: marker.intentChecklistDigest } : {}),
              });
              if (!step.ok) {
                audit(projectRoot, agentID, {
                  kind: "goal_contract.intent_step.block",
                  sessionID,
                  tool,
                  contract: openContract.id,
                  errors: step.errors.slice(0, 5),
                });
                throw new Error(
                  `intent check failed at tool step for contract ${openContract.id}: ${step.errors.join("; ")}. ` +
                    "Keep the frozen Intent Checklist and request unchanged; fix the cause or reopen the contract.",
                );
              }
            }
          }
        }

        if (!isMutatingToolCall(tool, input)) return;
        const canonical = canonicalToolId(tool);
        const fileTarget = String(input.filePath ?? input.path ?? input.file ?? "").replace(/\\/g, "/");
        const targets = [fileTarget, ...patchTargets(input)]
          .filter((value) => value.length > 0)
          .map((value) => value.replace(/\\/g, "/"));
        // design_sketch always writes sketch.md/design.json into `output` or
        // the plugin design directory. Give the contract and scope gates a
        // target even when the caller passed none.
        const designTarget =
          canonical === "design_sketch"
            ? String(input.output ?? "").trim() || path.join(".zombiecoder", "design")
            : "";
        if (designTarget) targets.push(designTarget.replace(/\\/g, "/"));
        // A shell with a redirect, tee, sed -i or an inline write API is a write
        // even with no filePath, so the pre-work contract cannot be avoided by
        // one `echo > file`. Quoted text and /dev/null stay read-only.
        const commandText = String(input.command ?? input.cmd ?? "");
        const shellWrite = analyzeShell(commandText);
        const shellTool = canonical === "shell";
        const shellMutates = shellTool && shellWrite.mutates;
        // A read-only shell command (ls, grep, node -e) is evidence work and
        // stays available before a contract. Every other classified call is a
        // real mutation, even when it names no path.
        if (shellTool && !shellMutates) return;

        // Per-tool scope monitor: the open contract's `scope` bounds every
        // mutating call. A shell write with no resolvable target is out of
        // scope once a bound exists, because it could touch anything.
        const activeContract = (await ctx.storage.get(`goal/active/${sessionID}`)) as
          | { id?: string; scope?: string }
          | null
          | undefined;
        const contractScope = String(activeContract?.scope ?? "");
        const scopeTarget = fileTarget || designTarget || shellWrite.targets[0] || "";
        if (contractScope) {
          if (!mutationInScope(contractScope, tool, scopeTarget, projectRoot)) {
            audit(projectRoot, agentID, {
              kind: "goal_contract.scope.block",
              sessionID,
              tool,
              contract: activeContract?.id ?? null,
              scope: contractScope,
              target: scopeTarget || null,
              reason: "mutating tool target is outside the contract scope",
            });
            throw new Error(
              `tool "${tool}" target "${scopeTarget || "(unresolved)"}" is outside contract ${activeContract?.id ?? "(unknown)"}'s scope (${contractScope}). ` +
                "Keep the change inside the approved scope, or open a new contract for the wider change.",
            );
          }
        }
        // The plugin is a separate module. A session working in another project
        // must not edit the plugin source or install root: the agent would be
        // changing the rules it is being judged by. Read-only inspection stays
        // allowed; a mutating target gets a hard block, not a permission prompt.
        const protectedTarget = protectedWriteTarget(targets, shellMutates ? commandText : "", projectRoot, {
          installRoot: PLUGIN_PARENT,
          sourceRoot: config.sourceRoot,
        });
        if (protectedTarget) {
          audit(projectRoot, agentID, {
            kind: "agent.plugin_scope.block",
            sessionID,
            tool,
            target: protectedTarget,
            roots: protectedRoots({ installRoot: PLUGIN_PARENT, sourceRoot: config.sourceRoot }),
            reason: "plugin source/install root is read-only from another working directory",
          });
          throw new Error(
            `${protectedTarget}. The plugin is a separate module; edit it only from a session whose working directory is the plugin root, or ask the owner to update it. Read-only inspection is allowed.`,
          );
        }
        const ledger =
          targets.find((value) => /(?:^|\/)\.zombiecoder\/(?:syllabus\.md|SSOT\.md)$/i.test(value)) ??
          ledgerTarget(commandText);
        if (ledger) {
          audit(projectRoot, agentID, {
            kind: "goal_contract.block",
            sessionID,
            tool,
            target: ledger,
            targets,
            reason: "syllabus/SSOT ledger is plugin-owned",
          });
          throw new Error(
            "syllabus.md and SSOT.md are plugin-owned; use append_syllabus or goal_contract, never edit/write/patch/shell",
          );
        }
        const checkedExternalDirectories = new Set<string>();
        for (const candidate of [...targets, ...shellWrite.targets]) {
          const withinProject = resolveAllowedPath(projectRoot, candidate);
          const cleanedCandidate = candidate
            .trim()
            .replace(/:\d+(?:-\d+)?$/, "")
            .replace(/[),.;]+$/, "");
          const resolved = withinProject ?? (
            cleanedCandidate && !/^https?:\/\//i.test(cleanedCandidate)
              ? path.resolve(projectRoot, cleanedCandidate)
              : null
          );
          if (!resolved) {
            audit(projectRoot, agentID, {
              kind: "agent.write_scope.block",
              sessionID,
              tool,
              target: candidate,
              reason: "write target could not be resolved",
            });
            throw new Error(`write target could not be resolved: ${candidate}`);
          }
          if (!withinProject) {
            const externalDirectory = path.dirname(resolved);
            if (!checkedExternalDirectories.has(externalDirectory)) {
              try {
                await deps.assertPermission({
                  sessionID,
                  action: "external_directory",
                  resources: [externalDirectory],
                  save: [externalDirectory],
                  metadata: { tool, target: resolved },
                });
                checkedExternalDirectories.add(externalDirectory);
              } catch (error: any) {
                audit(projectRoot, agentID, {
                  kind: "agent.write_scope.block",
                  sessionID,
                  tool,
                  target: candidate,
                  externalDirectory,
                  reason: "external directory permission was rejected or unavailable",
                });
                throw new Error(`external directory permission was rejected for ${externalDirectory}`);
              }
            }
          }
          const relative = path.relative(path.resolve(projectRoot), resolved).split(path.sep).join("/");
          const isOpenCodeConfig =
            /^(?:opencode\.jsonc?|\.opencode\/(?:opencode\.jsonc?|agents\/[^/]+\.md|plugins\/.+|commands\/.+|zombiecoder\/config\.json))$/i.test(relative);
          const explicitlyFocused = activeAgentRun?.focus.some(
            (focused) => path.normalize(focused).split(path.sep).join("/") === relative,
          );
          if (isOpenCodeConfig && !explicitlyFocused) {
            audit(projectRoot, agentID, {
              kind: "agent.config_write.block",
              sessionID,
              tool,
              target: relative,
              reason: "OpenCode config changes were not part of the current request",
            });
            throw new Error(`OpenCode config write requires an explicit user request for ${relative}`);
          }
        }
        const syllabus = readSyllabus(projectRoot) ?? "";
        if (openContracts(syllabus).length > 0) return;
        const active = (await ctx.storage.get(`goal/active/${sessionID}`)) as { id?: string } | null | undefined;
        if (active?.id) return;
        audit(projectRoot, agentID, {
          kind: "goal_contract.block",
          sessionID,
          tool,
          target: targets[0] ?? shellWrite.targets[0] ?? "",
          targets: targets.length ? targets : shellWrite.targets,
          reason: shellMutates ? "shell mutation without open goal contract" : "no open goal contract",
        });
        throw new Error(
          "goal_contract open is required before this write. Ask the user, get approval on the preview card, then edit. Nothing was written.",
        );
      }),
    );
    if (blockHook) cleanups.push(() => blockHook.dispose());

    const toolHook = await stepAsync("hook-tool-after", () =>
      ctx.tool!.hook!("execute.after", async (event: any) => {
        const agentID = String(event?.agent ?? "unknown");
        const sessionID = String(event?.sessionID ?? "unknown");
        const projectRoot = await resolveSessionRoot(sessionID);
        const failureKey = `agent/failures/${sessionID}/${agentID}`;
        const previous = (await ctx.storage.get(failureKey)) as
          | { count?: number; escalated?: boolean }
          | undefined;
        const failed = event?.status === "error";
        const count = failed ? Math.max(0, Number(previous?.count) || 0) + 1 : 0;
        if (failed || previous) {
          await ctx.storage.set(failureKey, { count, escalated: previous?.escalated ?? false });
        }
        // The write block above is the enforcement; this row keeps the
        // successful tool call in the per-agent footprint.
        const errorText = failed
          ? String(
              typeof event?.error === "string"
                ? event.error
                : typeof event?.error?.message === "string"
                  ? event.error.message
                  : String(event?.output ?? event?.error ?? ""),
            )
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 400)
          : "";
        audit(projectRoot, String(event?.agent ?? "unknown"), {
          kind: "tool",
          sessionID,
          tool: event?.tool,
          callID: event?.id,
          status: event?.status ?? "unknown",
          consecutiveFailures: count,
          ...(failed ? { error: errorText } : {}),
        });

        // Record what this tool actually returned before anything else. The
        // response gate treats this ledger as the only evidence a claim can
        // cite; a phrase the model wrote is never enough.
        try {
          const observed = extractToolOutput(event);
          const observedText =
            typeof observed === "string" ? observed : JSON.stringify(observed ?? "");
          const entry: ToolEvidence = {
            tool: String(event?.tool ?? ""),
            status: String(event?.status ?? "unknown"),
            input: event?.input ?? null,
            output: observedText.slice(0, MAX_EVIDENCE_OUTPUT),
          };
          turnEvidence.set(sessionID, addEvidence(turnEvidence.get(sessionID), entry));
        } catch {
          // A ledger write must never fail the tool; an empty ledger only makes
          // the response gate stricter.
        }

        // Keep the full body when it is too large for a prompt. The audit row
        // names the artifact so a later answer can cite it instead of guessing.
        try {
          const output = extractToolOutput(event);
          if (output !== undefined && output !== null) {
            const archived = archiveToolResult({
              root: projectRoot,
              tool: String(event?.tool ?? ""),
              output,
              sessionID,
            });
            if (archived.archived) {
              audit(projectRoot, agentID, {
                kind: "tool.archive",
                sessionID,
                tool: event?.tool,
                file: archived.file,
                bytes: archived.bytes,
                sha256: archived.sha256,
                preview: archived.preview.slice(0, 200),
              });
            }
          }
        } catch {
          // Archiving is an evidence aid; a disk error must not fail the tool.
        }

        // Route state follows real tool results, not agent prose. Opening a
        // contract moves the run to work; closing PASS is the only edge into
        // respond; onboarding completes the fresh-syllabus footprint.
        if (config.strictAgentWorkflow !== false) {
          try {
            const run = await loadRun(ctx.storage, sessionID);
            const next = applyToolEvent(run, { tool: String(event?.tool ?? ""), event });
            if (next && next !== run) {
              await saveRun(ctx.storage, next);
              audit(projectRoot, agentID, {
                kind: "agent.route.tool",
                sessionID,
                tool: event?.tool,
                routeKey: next.routeKey,
                phase: next.phase,
                contract: next.contract
                  ? { id: next.contract.id, status: next.contract.status }
                  : null,
              });
            }
          } catch (error: any) {
            audit(projectRoot, agentID, {
              kind: "agent.route.error",
              sessionID,
              stage: "tool",
              error: redact(String(error?.message ?? error)),
            });
          }
        }

        // A goal_contract FAIL is a real failed attempt, not a successful tool
        // call that happens to contain the word FAIL. Feed it into the same
        // same-agent breaker so a rewritten expectation cannot pass quietly.
        const contract =
          canonicalTool(String(event?.tool ?? "")) === "goal_contract"
            ? contractOutcome(event)
            : null;
        if (contract) {
          const breakerKey = `agent/breaker/${sessionID}`;
          audit(projectRoot, agentID, {
            kind: "agent.contract_result",
            sessionID,
            contract: contract.id,
            status: contract.status,
            reason: contract.reason,
            check: contract.check,
            exitCode: contract.exitCode,
          });
          if (contract.status === "PASS") {
            const previous = readBreakerState(await ctx.storage.get(breakerKey), sessionID);
            if (previous.failures.length > 0) {
              await ctx.storage.set(breakerKey, readBreakerState(undefined, sessionID));
              audit(projectRoot, agentID, {
                kind: "agent.breaker.reset",
                sessionID,
                reason: "contract PASS resets the breaker",
                failures: previous.failures.length,
              });
            }
          } else if (contractFailureDoor) {
            await contractFailureDoor({ sessionID, agentID, outcome: contract });
          } else {
            audit(projectRoot, agentID, {
              kind: "agent.escalation",
              sessionID,
              from: agentID,
              ok: false,
              reason: "breaker unavailable; goal_contract failure not counted",
            });
          }
        }

        if (!failed || count < 3 || previous?.escalated) return;

        await ctx.storage.set(failureKey, { count, escalated: true });
        audit(projectRoot, agentID, {
          kind: "agent.tool_breaker",
          sessionID,
          count,
          limit: 3,
          action: "stop",
        });
        // No switchAgent, no model switch: the same agent owns the failure.
        // Stop and leave the next decision to the user.
        if (typeof deps.synthetic === "function") {
          try {
            await deps.synthetic(
              uiCard({
                sessionID,
                kind: "tool-breaker",
                text: [
                  `Tool breaker: \`${agentID}\` পরপর ${count}টি tool error পেয়েছে।`,
                  "",
                  "দায়িত্ব সরানো হয়নি, মডেল বদলানো হয়নি। এখন:",
                  "1. error message/output দিন, একই এজেন্ট আবার চেষ্টা করবে।",
                  "2. কাজটা ছোট করুন বা নতুন নির্দেশ দিন।",
                ].join("\n"),
              }),
            );
          } catch {
            /* the audit row is the durable record */
          }
        }
      }),
    );
    if (toolHook) cleanups.push(() => toolHook.dispose());
  }

  // ---- §3.3 refresh cycle ---------------------------------------------------
  // Their door (config.watcher) has no interval knob — only an ignore list. So the
  // timer lives in our own process, and we say so rather than pretending it is theirs.
  const timer = setInterval(() => {
    for (const projectRoot of projectRoots) {
      try {
        const watchdog = watchProject(projectRoot, ROSTER.map((agent) => agent.id), layout.dir);
        audit(projectRoot, "plugin", {
          kind: "watchdog",
          ...watchdog,
        });
      } catch (error: any) {
        console.error(
          `[zombiecoder] ssot refresh failed for ${projectRoot}: ${String(error?.message ?? error)}`,
        );
      }
    }
  }, config.ssotRefreshMs || DEFAULT_SSOT_REFRESH_MS);
  if (typeof (timer as any).unref === "function") (timer as any).unref();
  cleanups.push(() => clearInterval(timer));
  cleanups.push(() => {
    for (const watcher of projectWatchers.values()) watcher.close();
    projectWatchers.clear();
  });
  report.outputs.refreshMs = config.ssotRefreshMs;

  // ---- report + footprint ---------------------------------------------------
  report.steps.push({ step: "write-report", ok: true, detail: "written" });
  persistReport();
  try {
    audit(root!, "plugin", {
      kind: "setup",
      ok: report.steps.filter((s) => s.ok).length,
      failed: report.steps.filter((s) => !s.ok).length,
      modelStrategy: report.outputs.modelStrategy,
      root,
    });
  } catch {
    /* the report on disk is the durable record */
  }

  return async () => {
    for (const cleanup of cleanups.reverse()) {
      try {
        await cleanup();
      } catch {
        /* cleanup must never throw during shutdown */
      }
    }
  };
}

export default Plugin.define({ id: PLUGIN_ID, setup });
