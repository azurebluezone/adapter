// Template-origin flag for a working directory.
//
// The plugin creates `.zombiecoder/` automatically in a new directory. Nothing
// in the folder said whether that template was auto-created or whether an agent
// authored the roadmap. This flag records it in `.zombiecoder/.state/origin.json`:
//   source "auto-template" -> template true  (created by the plugin template)
//   source "agent"         -> template false (an agent authored the roadmap)
// The context pack reads the flag so a first greeting on a fresh template stays
// in persona instead of starting unrequested work.

import path from "node:path";
import { readText, writeAtomic } from "./io.ts";
import { stateDir } from "./paths.ts";

export type OriginSource = "auto-template" | "agent";

export type OriginFlag = {
  template: boolean;
  source: OriginSource;
  createdAt: string;
  updatedAt: string;
};

export function originFlagFile(projectRoot: string): string {
  return path.join(stateDir(projectRoot), "origin.json");
}

export function readOriginFlag(projectRoot: string): OriginFlag | null {
  const text = readText(originFlagFile(projectRoot));
  if (!text) return null;
  try {
    const data = JSON.parse(text) as Partial<OriginFlag>;
    if (typeof data.template !== "boolean") return null;
    const source: OriginSource = data.source === "agent" ? "agent" : "auto-template";
    return {
      template: data.template,
      source,
      createdAt: String(data.createdAt ?? ""),
      updatedAt: String(data.updatedAt ?? ""),
    };
  } catch {
    return null;
  }
}

export function writeOriginFlag(projectRoot: string, flag: OriginFlag): OriginFlag {
  writeAtomic(originFlagFile(projectRoot), JSON.stringify(flag, null, 2) + "\n");
  return flag;
}

/**
 * Called when the layout is created. Only a first creation with at least one
 * new directory marks the template origin; a directory that already had
 * `.zombiecoder` keeps its recorded flag (or stays unset).
 */
export function markTemplateOrigin(
  projectRoot: string,
  createdDirs: readonly string[],
): OriginFlag | null {
  const existing = readOriginFlag(projectRoot);
  if (existing) return existing;
  if (!createdDirs || createdDirs.length === 0) return null;
  const now = new Date().toISOString();
  return writeOriginFlag(projectRoot, {
    template: true,
    source: "auto-template",
    createdAt: now,
    updatedAt: now,
  });
}

/**
 * The "## Agent verified" section, kept verbatim so a template rewrite never
 * erases the agent's verification record.
 */
export function extractAgentVerifiedSection(text: string | null | undefined): string | null {
  if (!text) return null;
  const match = /^## Agent verified[ \t]*$/m.exec(text);
  if (!match || match.index === undefined) return null;
  const rest = text.slice(match.index);
  const next = rest.indexOf("\n## ", 1);
  const section = next < 0 ? rest : rest.slice(0, next);
  return section.trim() || null;
}

/**
 * The roadmap is agent-authored when it carries a "## Agent verified" section
 * (written only after a real practical test passed) or when it is not the
 * auto-generated template at all.
 */
export function agentClaimedRoadmap(roadmapText: string | null | undefined): boolean {
  if (!roadmapText) return false;
  if (/^## Agent verified[ \t]*$/m.test(roadmapText)) return true;
  return !/^# Roadmap \(auto-generated\)/m.test(roadmapText);
}

/** Flip the flag to agent once the roadmap proves agent authorship. */
export function syncOriginFromRoadmap(
  projectRoot: string,
  roadmapText: string | null | undefined,
): OriginFlag | null {
  if (!agentClaimedRoadmap(roadmapText)) return readOriginFlag(projectRoot);
  const existing = readOriginFlag(projectRoot);
  if (existing && existing.source === "agent") return existing;
  const now = new Date().toISOString();
  return writeOriginFlag(projectRoot, {
    template: false,
    source: "agent",
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  });
}

/**
 * Ensure a plugin-owned `.zombiecoder` layout has an origin flag. A fresh
 * session scaffold and a legacy layout created before origin.json existed both
 * start as the auto template; an agent-authored roadmap flips the flag to agent
 * instead of marking the directory as a template.
 */
export function ensureTemplateOrigin(
  projectRoot: string,
  roadmapText: string | null,
): OriginFlag | null {
  const existing = readOriginFlag(projectRoot);
  if (existing) return existing;
  if (agentClaimedRoadmap(roadmapText)) return syncOriginFromRoadmap(projectRoot, roadmapText);
  const now = new Date().toISOString();
  return writeOriginFlag(projectRoot, {
    template: true,
    source: "auto-template",
    createdAt: now,
    updatedAt: now,
  });
}

/** One-line view for the context pack. */
export function originFlagLine(flag: OriginFlag | null): string {
  if (!flag) return "unset (no origin flag recorded for this directory)";
  return flag.template
    ? "template (auto-created .zombiecoder template; no agent-authored roadmap yet)"
    : "agent (an agent authored or verified the roadmap)";
}
