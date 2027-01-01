// Per-session binding of the core intel an agent actually has.
//
// The shared rules are already in the prompt; the missing half was the runtime
// inventory. An agent sitting in another working directory could not tell which
// persona revision it carried, where the SSOT/syllabus anchors live, which MCP
// servers the host really declares, and which of those the plugin gates. This
// block is rendered from live files and the live config on every model call, so
// "I did not know that server existed" stops being a possible answer.

import { createHash } from "node:crypto";
import path from "node:path";
import { readText } from "./io.ts";
import { phaseGuidanceLines } from "./phaseGuidance.ts";

export type McpServerInfo = {
  name: string;
  disabled: boolean;
};

/** Snapshot written by `recordToolSurface` after the host registers tools. */
export type ToolSurface = {
  /** Plugin-owned `<namespace>_<tool>` ids that really registered. */
  zombiecoder?: readonly string[];
  /** Every registered tool id across builtins and MCP servers. */
  all?: readonly string[];
};

/**
 * Read the live tool-surface snapshot from the working directory. A missing or
 * broken file is `null`: the header then says the surface is not recorded yet
 * instead of inventing a tool list.
 */
export function readToolSurface(projectRoot: string): ToolSurface | null {
  const raw = readText(path.join(projectRoot, ".zombiecoder", ".state", "tool-surface.json"));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, any>;
    const zombiecoder = Array.isArray(parsed?.zombiecoder)
      ? parsed.zombiecoder.map((id: unknown) => String(id)).filter(Boolean)
      : [];
    const all = Array.isArray(parsed?.surface)
      ? parsed.surface.map((id: unknown) => String(id)).filter(Boolean)
      : [];
    if (!zombiecoder.length && !all.length) return null;
    return { zombiecoder, all };
  } catch {
    return null;
  }
}

/** Stable 12-hex digest used for persona binding lines. */
export function shortHash(text: string): string {
  return createHash("sha256").update(String(text ?? "")).digest("hex").slice(0, 12);
}

export type AgentProfileMarker = {
  agentID: string;
  digest: string;
  marker: string;
};

const AGENT_PROFILE_MARKER_RE =
  /<!--\s*zombiecoder-agent-profile:([a-z0-9-]+):([a-f0-9]{16})\s*-->/g;

/**
 * List every agent-ID handshake marker in a loaded prompt or config system
 * string. The marker is path-independent, so the same text works from any
 * working directory or OS folder.
 */
export function listAgentProfileMarkers(text: string): AgentProfileMarker[] {
  return [...String(text ?? "").matchAll(AGENT_PROFILE_MARKER_RE)].map((match) => ({
    agentID: match[1],
    digest: match[2],
    marker: match[0],
  }));
}

/**
 * True only when the text carries exactly one marker, for the expected agent
 * ID, and (when given) the exact expected marker string. A stale digest or a
 * duplicated marker fails closed.
 */
export function agentHandshakeMatches(
  text: string,
  expectedID: string,
  expectedMarker?: string,
): boolean {
  const markers = listAgentProfileMarkers(text);
  if (markers.length !== 1) return false;
  const found = markers[0];
  if (found.agentID !== String(expectedID ?? "").trim()) return false;
  if (expectedMarker && found.marker !== expectedMarker) return false;
  return true;
}

/**
 * Read the MCP entries from one `opencode.json` `mcp` value.
 * V2 keeps servers under `mcp.servers`; an older config put names directly
 * under `mcp`. V2 semantics for on/off is the `disabled` flag, so an entry with
 * `disabled: true` is declared but not mounted.
 */
export function mcpServersFromConfig(raw: unknown): McpServerInfo[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const root = raw as Record<string, any>;
  const nested =
    root.servers && typeof root.servers === "object" && !Array.isArray(root.servers)
      ? (root.servers as Record<string, any>)
      : {};
  const direct = Object.entries(root).filter(
    ([name, value]) => name !== "servers" && value && typeof value === "object" && !Array.isArray(value),
  );
  const out: McpServerInfo[] = [];
  for (const [name, entry] of [...Object.entries(nested), ...direct]) {
    if (!name) continue;
    const value = entry as Record<string, any>;
    out.push({ name, disabled: value?.disabled === true });
  }
  return out;
}

/**
 * Merge MCP servers declared by several OpenCode config files. The first file
 * that declares a name wins, so the caller passes project scope before the
 * install/global scope.
 */
export function discoverMcpServers(
  files: readonly string[],
  read: (file: string) => string | undefined = readText,
): McpServerInfo[] {
  const merged = new Map<string, McpServerInfo>();
  for (const file of files) {
    const raw = read(file);
    if (!raw) continue;
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    for (const server of mcpServersFromConfig(parsed?.mcp)) {
      if (!merged.has(server.name)) merged.set(server.name, server);
    }
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export type CoreIntelInput = {
  agentID: string;
  /** Full rendered persona for this agent (roster or builtin shared text). */
  persona: string;
  servers?: readonly McpServerInfo[];
  /** Gated namespaces from the live `mcpAllow`. */
  allow?: readonly string[];
  phase?: string;
  phaseTools?: readonly string[];
  /** Complete phase-to-tool map from the active agent profile: the dry-run manifest. */
  phases?: Partial<Record<string, readonly string[]>>;
  /** Live registration snapshot; omitted on hosts without one. */
  surface?: ToolSurface | null;
  /** Skill-lite slugs routed for this turn's keywords; the model loads them by id. */
  skillCards?: readonly string[];
};

/**
 * Render the session binding block. Every line is evidence the agent can
 * re-check with a file or a config read; none of it promises a tool will work.
 */
export function coreIntelBlock(input: CoreIntelInput): string {
  const personaHash = shortHash(input.persona || input.agentID);
  const allow = [...new Set((input.allow ?? []).map((name) => String(name).trim().toLowerCase()).filter(Boolean))];
  const servers = input.servers ?? [];
  const enabled = servers.filter((server) => !server.disabled);
  const disabled = servers.filter((server) => server.disabled);
  const gated = enabled.filter((server) => allow.includes(server.name.toLowerCase()));
  const ungated = enabled.filter((server) => !allow.includes(server.name.toLowerCase()));
  const missing = allow.filter((name) => !enabled.some((server) => server.name.toLowerCase() === name));
  const names = (list: readonly string[]): string => (list.length ? list.join(", ") : "none");
  const surface = input.surface ?? null;
  const surfaceLine = (() => {
    if (!surface || (!surface.all?.length && !surface.zombiecoder?.length)) {
      return "- Live tool surface: not recorded yet; `.zombiecoder/.state/tool-surface.json` appears once the host registers tools. Ask the plugin catalogue instead of guessing a tool name.";
    }
    const all = surface.all ?? [];
    const own = surface.zombiecoder ?? [];
    const ownCount = own.length || all.filter((id) => id.startsWith("zombiecoder_")).length;
    const namespaces = enabled
      .map((server) => ({
        name: server.name,
        count: all.filter((id) => id.startsWith(`${server.name}_`)).length,
      }))
      .filter((entry) => entry.count > 0)
      .map((entry) => `${entry.name} (${entry.count})`);
    const total = all.length || ownCount;
    return `- Live tool surface: ${total} tools; plugin zombiecoder_*: ${ownCount}; MCP namespaces: ${namespaces.length ? namespaces.join(", ") : "none recorded"}.`;
  })();
  // The count line above reflects the declared servers. These lines say what the
  // host really mounted: an agent must not call a gated id that registered zero
  // tools, and must see a mounted-but-ungated namespace before asking why it is blocked.
  const allIds = (input.surface?.all ?? []).map((id) => String(id));
  const gatedIds = gated.map((server) => ({
    name: server.name,
    ids: allIds.filter((id) => id.startsWith(`${server.name}_`) || id.startsWith(`${server.name}__`)),
  }));
  const gatedEmpty = gatedIds.filter((entry) => entry.ids.length === 0);
  const gatedMounted = gatedIds.filter((entry) => entry.ids.length > 0);
  const declaredNames = new Set(["zombiecoder", ...servers.map((server) => server.name.toLowerCase())]);
  // Plain host builtins are not MCP tools; without this set the header would
  // report "edit"/"grep" as an ungated server and bury the real inventory.
  const BUILTIN_TOOL_IDS = new Set([
    "read", "write", "edit", "patch", "grep", "glob", "shell", "bash", "task", "subagent",
    "webfetch", "websearch", "list", "todowrite", "todoread", "question", "skill",
    "skill_catalog", "execute", "generate_image", "generate_video", "classify", "tool",
    "invalid", "batch",
  ]);
  const undeclared = new Map<string, string[]>();
  for (const id of allIds) {
    if (id.startsWith("zombiecoder_") || BUILTIN_TOOL_IDS.has(id)) continue;
    const cut = id.indexOf("__");
    const namespace = cut > 0 ? id.slice(0, cut) : id.includes("_") ? id.slice(0, id.indexOf("_")) : "";
    if (!namespace || declaredNames.has(namespace.toLowerCase())) continue;
    undeclared.set(namespace, [...(undeclared.get(namespace) ?? []), id]);
  }
  const undeclaredNames = [...undeclared.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const undeclaredLine = undeclaredNames.length
    ? `- MCP mounted but not gated: ${undeclaredNames
        .slice(0, 6)
        .map(([namespace, ids]) => `${namespace} (${ids.length})`)
        .join(", ")}${undeclaredNames.length > 6 ? ` (+${undeclaredNames.length - 6} more)` : ""}; add the namespace to mcpAllow to call it in investigate/work/verify.`
    : "";

  // Dry-run manifest: what this phase grants and what a later phase adds. An
  // agent that can see the door does not have to beg for the key.
  const currentTools = input.phaseTools ?? [];
  const laterPhases: string[] = [];
  for (const [name, tools] of Object.entries(input.phases ?? {})) {
    if (!input.phase || name === input.phase) continue;
    const extra = (tools ?? []).filter((tool) => !currentTools.includes(tool));
    if (extra.length) laterPhases.push(`${name} adds [${extra.join(", ")}]`);
  }
  const pluginTools = (
    surface?.zombiecoder?.length
      ? surface.zombiecoder
      : (surface?.all ?? []).filter((id) => String(id).startsWith("zombiecoder_"))
  ).map((id) => String(id));

  const lines = [
    "### Core intel (session binding - verify, do not restate)",
    `- Bind: zombiecoder/${input.agentID}; persona sha256:${personaHash}; shared rules bound above.`,
    "- Knowledge map: goal -> `.zombiecoder/syllabus.md` Goal Contract ledger (one open per working directory; input during open becomes an amendment, never a second goal); SSOT -> `.zombiecoder/SSOT.md`; syllabus -> `.zombiecoder/syllabus.md` (append-only, `append_syllabus`); footprint -> SSOT section 2 plus `project_fingerprint`/`project_onboarding`; memory -> `.zombiecoder/memory/` (RAM newest turns + JSONL archive, `memory_archive`); session memory -> the pack's Session memory section and active-contract continuation.",
    "- Files and tools: `read`/`grep`/`glob` inside the allowed root (code-intel file:line when gated); the phase tool list is the complete gate for this turn, and a registered tool outside it stays denied until the route reaches its phase.",
    "- code-intel: when the `code-intel` namespace is gated, use it before a blind grep — `code-intel_index` once per root, `code-intel_where` for a symbol, `code-intel_impact` before an edit, `code-intel_map` for shape; fall back to `grep`/`read` when it is not mounted.",
    "- Subagents: call `subagent_context` first; launch only the Delegation targets; the selected agent stays owner and reporter.",
    "- Marketplace skills: search with `skill_catalog` action=route before improvising; if the matching skill is missing, run `skill_catalog` action=sync to download the marketplace library, then install/load the match; skip a failing skill instead of forcing it.",
    "- Evidence gate: quote the exact substring that appeared in the tool result; never paraphrase a count. End a long check with one short literal marker and cite only that marker.",
    `- MCP declared on this host: ${servers.length} (${enabled.length} enabled${
      disabled.length ? `, disabled: ${names(disabled.map((server) => server.name))}` : ""
    }).`,
    `- MCP gated by mcpAllow: ${names(gated.map((server) => server.name))}.`,
    ...(ungated.length
      ? [
          `- MCP enabled but not gated: ${names(ungated.map((server) => server.name))}; add the namespace to mcpAllow to call it in investigate/work/verify.`,
        ]
      : []),
    ...(missing.length
      ? [`- mcpAllow entry with no enabled server: ${names(missing)}; the gate is set but the tool will not mount.`]
      : []),
    ...(input.phaseTools?.length
      ? [`- Plugin tools this phase (${input.phase ?? "unknown"}): ${input.phaseTools.join(", ")}`]
      : []),
    ...(input.phase
      ? phaseGuidanceLines({
          phase: input.phase,
          phaseTools: input.phaseTools,
          phases: input.phases,
        })
      : []),
    ...(gatedMounted.length
      ? [
          `- Gated MCP tools mounted: ${gatedMounted
            .map((entry) => `${entry.name} -> ${entry.ids.slice(0, 8).join(", ")}${entry.ids.length > 8 ? ` (+${entry.ids.length - 8} more)` : ""}`)
            .join("; ")}.`,
        ]
      : []),
    ...(gatedEmpty.length
      ? [
          `- MCP gated but not mounted: ${names(gatedEmpty.map((entry) => entry.name))}; the gate is set but the server registered 0 tools, so call no id from it until the host mounts it.`,
        ]
      : []),
    ...(undeclaredLine ? [undeclaredLine] : []),
    ...(input.skillCards?.length
      ? [
          `- Skill cards routed this turn: ${input.skillCards.join(", ")}; load with \`skill(id="<slug>")\` before the baseline, then run its check.`,
        ]
      : []),
    ...(input.phase === "investigate"
      ? [
          "- Investigate playbook: `grep`/`read` for file:line evidence, then `symbol_overview`/`find_symbols`/`find_references`/`diagnostics_for_file` for structure, `project_investigation` for one bounded package, `tool_result_read` for a truncated result. code-intel MCP (when mounted above) adds `index`, `where`, `impact`, `map`; call the live id you see, never a guessed name.",
        ]
      : []),
    ...(laterPhases.length ? [`- Later phases: ${laterPhases.join("; ")}.`] : []),
    surfaceLine,
    ...(pluginTools.length
      ? [
          `- Live plugin tools: ${pluginTools.slice(0, 40).join(", ")}${
            pluginTools.length > 40 ? ` (+${pluginTools.length - 40} more)` : ""
          }`,
        ]
      : []),
    "- Goal contract open/close: one open contract per working directory across sessions; finish it before opening another. Mid-goal input: call `goal_contract open` again with the new input; the plugin appends a Contract amendment to the same id and never mints a second goal.",
    "- Open: `goal_contract open` takes goal, input, deliverable, scope, expected (literal marker), check (runnable command), pass, match and intentChecklist; it previews the goal, asks permission, then runs the check once as a baseline. A baseline that already passes writes no contract; a write before `status: open` is blocked.",
    "- Close: `goal_contract close id` runs the recorded check, stores the real exit code/output, and only a real PASS releases the answer. Never claim PASS from prose or rewrite a failed expected; on FAIL read the real output, fix the behavior, close the same contract.",
    "- Traps that block open: a checklist row whose check already passes is refused as `intent-already-passing` (src/zombie/server.ts:1093), and any shell/file write before `status: open` is refused as `shell mutation without open goal contract` (src/plugin.ts:2789). Write every row against behavior that does not exist yet, and open before the first mutating command.",
    "- Language: the user may write Bengali with typos. Keep `input` in the user's words, but write `goal`, `pass`, `deliverable` and every checklist `requirement`/`check`/`expected` in English; no translation model runs (src/agents/intentJudge.ts:1).",
    "- Check directory: checks run in the project root by default; pass `path` (must stay inside the allowed root) only when the check needs a subdirectory.",
    "- Rule: inventory is not permission. The plugin gates every call; read the live schema before use.",
  ];
  return lines.join("\n");
}
