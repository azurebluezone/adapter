// Phase guidance shared by the context pack and the tool-denial message.
//
// The agent must not have to discover the route by trial and error: every prompt
// and every denied call says which phase is active, which tools are legal here,
// how to open/close a contract, how to run a real test, and how to recover from
// a block. Pure text only so both the prompt builder and the gate can call it.

export type PhaseGuidanceInput = {
  phase?: string;
  phaseTools?: readonly string[];
  phases?: Partial<Record<string, readonly string[]>>;
  nextPhases?: readonly string[];
};

const PHASE_ACTIONS: Readonly<Record<string, string>> = {
  intake:
    "classify the request, read evidence and load routed skills; do not write project files",
  footprint:
    "check SSOT, syllabus, memory and focus; run onboarding when the syllabus is fresh",
  investigate:
    "collect file:line evidence and design the goal contract; shell is read-only in this phase",
  propose:
    "present the concrete plan and wait for user consent; no writes happen here",
  contract:
    "open or amend the goal contract and wait for status=open before editing",
  work: "edit files inside the approved contract scope and run the real tests",
  verify:
    "run the recorded check, inspect the real output, then close the contract",
  respond:
    "answer with evidence or report the exact blocker; no writes happen here",
};

function unique(list: readonly string[] | undefined): string[] {
  return [...new Set((list ?? []).map((item) => String(item ?? "").trim()).filter(Boolean))];
}

export function phaseAction(phase?: string): string {
  return PHASE_ACTIONS[String(phase ?? "").trim()] ?? "follow the phase tool list and the open contract";
}

export function phaseGuidanceLines(input: PhaseGuidanceInput): string[] {
  const phase = String(input.phase ?? "").trim() || "unknown";
  const tools = unique(input.phaseTools);
  const lines: string[] = [
    `- Current phase: ${phase}; allowed tools: ${tools.length ? tools.join(", ") : "none"}.`,
    `- In this phase you can: ${phaseAction(phase)}.`,
  ];
  if (input.nextPhases?.length) {
    lines.push(`- Allowed next route phase(s): ${unique(input.nextPhases).join(", ")}.`);
  }
  const phaseMap = Object.entries(input.phases ?? {})
    .filter(([, list]) => Array.isArray(list))
    .map(([name, list]) => `${name}=[${unique(list).join(", ")}]`);
  if (phaseMap.length) {
    lines.push(`- Phase tool map: ${phaseMap.join("; ")}.`);
  }
  lines.push(
    "- Goal contract open: call `goal_contract(action=\"open\", goal, input, deliverable, scope, expected, check, pass, match, intentChecklist)`; the preview asks user permission, the baseline must fail, and after status=open the route advances to work.",
    "- Goal contract close: call `goal_contract(action=\"close\", id=\"<contract-id>\")`; the plugin runs the recorded check and records PASS/FAIL from the real exit code and output. Never claim PASS from prose.",
    "- Run tests: in work or verify use the real project command with `shell` (for this repo `npm test`, `npm run typecheck`, or `node --experimental-strip-types --test <file>`); report the exit code and output. In investigate, shell is read-only; use `read`/`grep`/diagnostics first.",
    "- If a tool is denied or the answer is blocked: do not retry the same call. Use an allowed tool for this phase; if the work needs a contract, open it and wait for status=open; if the block is real, stop and report the exact blocker, evidence path and one next step.",
    "- If the model repeats the same failing answer: stop retrying, keep the same agent, and return short honest feedback to the user with what failed and the next action.",
  );
  return lines;
}

export type DeniedToolGuidanceInput = PhaseGuidanceInput & {
  tool: string;
  agentID: string;
  mcpHint?: string;
};

export function deniedToolGuidance(input: DeniedToolGuidanceInput): string {
  const lines = [
    `tool "${input.tool}" is not allowed for ${input.agentID} during ${input.phase ?? "unknown"}.`,
    ...(input.nextPhases?.length
      ? [`Allowed next route phase(s): ${unique(input.nextPhases).join(", ")}.`]
      : []),
    ...phaseGuidanceLines(input),
  ];
  if (input.mcpHint) lines.push(`- MCP note: ${input.mcpHint}`);
  return lines.join("\n");
}
