// Local, provider-independent core instruction distributed to every agent.
// It replaces host/provider default mode wording with repository-owned Code
// Mode and Instructor Mode definitions plus the builtin agent mode map.

import { CODE_MODE_GUIDELINE, CODE_MODE_PROFILE } from "./codemode.ts";
import { INSTRUCTOR_MODE_GUIDELINE, INSTRUCTOR_MODE_PROFILE } from "./instructorMode.ts";
import { CORE_SKILL_GUIDELINE } from "./skillGuidance.ts";

export const PACK_MODES = ["primary", "subagent", "all"] as const;

export const BUILTIN_MODES = Object.freeze({
  build: "primary",
  plan: "primary",
  explore: "subagent",
  general: "subagent",
});

export const BUILTIN_INSTRUCTION_PROFILES = Object.freeze({
  build: CODE_MODE_PROFILE,
  plan: INSTRUCTOR_MODE_PROFILE,
  explore: INSTRUCTOR_MODE_PROFILE,
  general: CODE_MODE_PROFILE,
});

export const MODE_MAP_GUIDELINE =
  "- Modes: pack `primary`/`subagent`/`all`; builtin `build`/`plan` primary, `explore`/`general` subagent.";

export const CORE_INSTRUCTION = [
  "## Core Instruction",
  MODE_MAP_GUIDELINE,
  CODE_MODE_GUIDELINE,
  INSTRUCTOR_MODE_GUIDELINE,
  CORE_SKILL_GUIDELINE,
].join("\n");

export function builtinMetadataLines(agentID: string): string[] {
  if (!(agentID in BUILTIN_MODES)) return [];
  const mode = BUILTIN_MODES[agentID as keyof typeof BUILTIN_MODES];
  const profile = BUILTIN_INSTRUCTION_PROFILES[agentID as keyof typeof BUILTIN_INSTRUCTION_PROFILES];
  return [
    "### OpenCode Metadata",
    "`agent=" + agentID + "`; `mode=" + mode + "`; `instruction_profile=" + profile + "`.",
  ];
}
