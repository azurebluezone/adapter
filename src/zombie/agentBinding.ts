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
  /** Live registration snapshot; omitted on hosts without one. */
  surface?: ToolSurface | null;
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

  const lines = [
    "### Core intel (session binding - verify, do not restate)",
    `- Bind: zombiecoder/${input.agentID}; persona sha256:${personaHash}; shared rules bound above.`,
    "- Anchors: `.zombiecoder/SSOT.md` (project map), `.zombiecoder/syllabus.md` (lessons), `.zombiecoder/memory/` (turns), `docs/skill-map.md` (skills).",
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
    surfaceLine,
    "- Goal contract open/close: one open contract per working directory across sessions; finish it before opening another.",
    "- Open: `goal_contract open` takes goal, input, deliverable, scope, expected (literal marker), check (runnable command), pass, match and intentChecklist; it previews the goal, asks permission, then runs the check once as a baseline. A baseline that already passes writes no contract; a write before `status: open` is blocked.",
    "- Close: `goal_contract close id` runs the recorded check, stores the real exit code/output, and only a real PASS releases the answer. Never claim PASS from prose or rewrite a failed expected; on FAIL read the real output, fix the behavior, close the same contract.",
    "- Rule: inventory is not permission. The plugin gates every call; read the live schema before use.",
  ];
  return lines.join("\n");
}
