// Local core instruction distribution: Code Mode, Instructor Mode, Core Skill
// Guideline and the builtin mode map must reach every agent prompt, and the
// builtin/shared persona fallback, without breaking the prompt budgets.
import test from "node:test";
import assert from "node:assert/strict";
import {
  ROSTER,
  SHARED_PERSONA,
  agentMarkdown,
  agentSystemPrompt,
  mergeAgentPersona,
} from "../src/roster.ts";
import { CODE_MODE_GUIDELINE } from "../src/agents/core/codemode.ts";
import { INSTRUCTOR_MODE_GUIDELINE } from "../src/agents/core/instructorMode.ts";
import { CORE_SKILL_GUIDELINE } from "../src/agents/core/skillGuidance.ts";
import {
  BUILTIN_INSTRUCTION_PROFILES,
  BUILTIN_MODES,
  CORE_INSTRUCTION,
} from "../src/agents/core/instruction.ts";

const MODE_MAP_TOKENS = [
  /`build`\/`plan` primary/,
  /`explore`\/`general` subagent/,
];

test("CORE_INSTRUCTION_OK local core instruction carries all four modules", () => {
  assert.ok(CORE_INSTRUCTION.includes(CODE_MODE_GUIDELINE), "Code Mode missing from core instruction");
  assert.ok(CORE_INSTRUCTION.includes(INSTRUCTOR_MODE_GUIDELINE), "Instructor Mode missing from core instruction");
  assert.ok(CORE_INSTRUCTION.includes(CORE_SKILL_GUIDELINE), "Core Skill Guideline missing from core instruction");
  assert.equal(BUILTIN_MODES.build, "primary");
  assert.equal(BUILTIN_MODES.plan, "primary");
  assert.equal(BUILTIN_MODES.explore, "subagent");
  assert.equal(BUILTIN_MODES.general, "subagent");
  assert.equal(BUILTIN_INSTRUCTION_PROFILES.build, "code");
  assert.equal(BUILTIN_INSTRUCTION_PROFILES.explore, "instructor");
});

test("every roster agent prompt carries the local modes, skill guideline and mode map", () => {
  for (const agent of ROSTER) {
    const prompt = agentSystemPrompt(agent);
    assert.ok(prompt.includes(CORE_INSTRUCTION), `${agent.id}: core instruction missing`);
    assert.match(prompt, /### Code Mode/, `${agent.id}: Code Mode missing`);
    assert.match(prompt, /### Instructor Mode/, `${agent.id}: Instructor Mode missing`);
    assert.match(prompt, /Core Skill Guideline/, `${agent.id}: Core Skill Guideline missing`);
    for (const token of MODE_MAP_TOKENS) {
      assert.match(prompt, token, `${agent.id}: mode map incomplete`);
    }
    assert.ok(prompt.length < 8200, `${agent.id}: prompt budget exceeded (${prompt.length})`);
    assert.ok(agentMarkdown(agent).includes(CORE_INSTRUCTION), `${agent.id}: markdown lost core instruction`);
  }
});

test("builtin general and explore receive the core instruction and their mode metadata", () => {
  for (const id of ["general", "explore"] as const) {
    const persona = mergeAgentPersona(id);
    assert.equal(persona.kind, "shared", `${id}: expected shared persona`);
    assert.ok(persona.text.includes(CORE_INSTRUCTION), `${id}: core instruction missing`);
    assert.match(persona.text, /### Code Mode/);
    assert.match(persona.text, /### Instructor Mode/);
    assert.match(persona.text, /Core Skill Guideline/);
    for (const token of MODE_MAP_TOKENS) assert.match(persona.text, token);
    assert.match(persona.text, new RegExp("`agent=" + id + "`; `mode=subagent`; `instruction_profile=" + BUILTIN_INSTRUCTION_PROFILES[id] + "`"));
    assert.ok(persona.bytes < 5500, `${id}: shared persona over budget (${persona.bytes})`);
  }
  assert.ok(SHARED_PERSONA.includes(CORE_INSTRUCTION), "SHARED_PERSONA lost core instruction");
});

test("builtin build and plan keep their primary mode + instruction profile metadata", () => {
  for (const id of ["build", "plan"] as const) {
    const persona = mergeAgentPersona(id);
    assert.equal(persona.kind, "roster", `${id}: expected roster persona`);
    assert.match(
      persona.text,
      new RegExp("`agent=" + id + "`; `mode=primary`; `instruction_profile=" + BUILTIN_INSTRUCTION_PROFILES[id] + "`"),
    );
    assert.ok(persona.text.includes(CORE_INSTRUCTION), `${id}: roster prompt lost core instruction`);
  }
});
