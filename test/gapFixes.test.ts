// Regression suite for the three verified gaps:
//   1. bounded delegation was allowed in config but unreachable in every phase
//   2. skills were advisory-only and named the wrong host parameter
//   3. the context pack dropped half the standing rules and never required a
//      written lesson.
// Every test runs the real module, not a mock.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENT_CONTROLLERS } from "../src/agents/index.ts";
import { buildContextPack } from "../src/zombie/context.ts";
import {
  buildSubagentEnvelope,
  renderEnvelope,
  validateEnvelopePrompt,
} from "../src/zombie/subagentEnvelope.ts";
import { routeSkillText, skillLiteSection } from "../src/zombie/skillLibrary.ts";

const ROOT = path.resolve(import.meta.dirname, "..");

function source(relative: string): string {
  return fs.readFileSync(path.join(ROOT, relative), "utf8");
}

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function write(file: string, body: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

test("delegation tools are reachable in every phase that may launch a reviewer", () => {
  for (const controller of AGENT_CONTROLLERS) {
    for (const phase of ["footprint", "investigate", "work", "verify"] as const) {
      assert.equal(
        controller.allows("subagent", phase),
        true,
        `${controller.id}: subagent is denied in ${phase}`,
      );
      assert.equal(
        controller.allows("subagent_context", phase),
        true,
        `${controller.id}: subagent_context is denied in ${phase}`,
      );
    }
  }
});

test("a subagent_context envelope satisfies the launch guard", () => {
  const rendered = renderEnvelope(
    buildSubagentEnvelope({
      intent: "review the delegation patch",
      goal: "verify the allowlist and the prompt",
      files: ["src/agents/defaults.ts", "src/agents/shared.ts"],
    }),
  );
  const check = validateEnvelopePrompt(rendered);
  assert.equal(check.ok, true, `envelope rejected: ${check.missing.join(", ")}`);
});

test("the prompt advertises the delegation door it now allows", () => {
  const capabilities = source("src/agents/shared.ts");
  assert.match(capabilities, /`subagent_context` renders the required envelope/);
  assert.match(capabilities, /max 4 per batch/);
  const context = source("src/zombie/context.ts");
  assert.match(context, /### Delegation \(matrix\)/);
  assert.match(context, /May launch:/);
});

test("skill loading names the live host parameter and is allowed in every phase", () => {
  assert.ok(
    source("src/zombie/nativeSkills.ts").includes('skill(id="'),
    "native skill header still names the wrong host parameter",
  );
  assert.ok(
    source("src/agents/shared.ts").includes('skill(id=\\"<slug>\\")'),
    "capability map still names the wrong host parameter",
  );
  for (const controller of AGENT_CONTROLLERS) {
    for (const phase of ["intake", "contract", "respond"] as const) {
      assert.equal(
        controller.allows("skill", phase),
        true,
        `${controller.id}: skill is denied in ${phase}`,
      );
    }
  }
});

test("the context pack carries every standing rule, the delegation matrix and the writing duty", () => {
  const root = tempDir("zombiecoder-gapfix-context-");
  try {
    const rules = Array.from(
      { length: 12 },
      (_, index) => `${index + 1}. Rule number ${index + 1} is enforced.`,
    );
    write(
      path.join(root, ".zombiecoder", "SSOT.md"),
      [
        "## 1. Project",
        "fixture",
        "",
        "## 8. Shared operating rules",
        "- The current user request is the task source.",
        "- Evidence: path, command, exit code or literal marker.",
        "",
      ].join("\n"),
    );
    write(
      path.join(root, ".zombiecoder", "syllabus.md"),
      [
        "## 1. Scope",
        "fixture",
        "",
        "## 4. Standing rules",
        ...rules,
        "",
        "## 6. Lessons (append-only)",
        "### seed",
        "seed lesson",
        "",
      ].join("\n"),
    );
    const pack = buildContextPack(root, "zombiecoder", [], "fix the delegation gap", "ses-gapfix");
    for (let index = 1; index <= 12; index += 1) {
      assert.match(
        pack.text,
        new RegExp(`Rule number ${index} is enforced`),
        `standing rule ${index} was dropped from the pack`,
      );
    }
    assert.match(pack.text, /### Delegation \(matrix\)/);
    assert.match(pack.text, /May launch:/);
    assert.match(pack.text, /Writing duty/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("context source keeps the full rule budget and the writing duty", () => {
  const context = source("src/zombie/context.ts");
  assert.equal(context.includes("slice(0, 6)"), false, "standing rules are truncated again");
  assert.match(context, /CONTEXT_LIMITS\.rules/);
  assert.match(context, /Writing duty/);
  assert.match(context, /rules: 1600/);
});

test("a missing skill database falls back to native skills with a loadable id", () => {
  const project = tempDir("zombiecoder-gapfix-project-");
  const install = tempDir("zombiecoder-gapfix-install-");
  const empty = tempDir("zombiecoder-gapfix-empty-");
  try {
    write(path.join(project, "composer.json"), "{}\n");
    write(path.join(project, "artisan"), "#!/usr/bin/env php\n");
    write(
      path.join(install, "skills", "laravel", "SKILL.md"),
      [
        "---",
        "name: laravel",
        'description: "Work on Laravel apps: routes, controllers, Eloquent, migrations, queues and Blade. Use for 500 errors, N+1 queries, auth and deployment."',
        "---",
        "",
        "# Laravel",
        "",
        "## Baseline",
        "",
        "1. Run php -v",
        "2. Run php artisan route:list",
        "3. Run php artisan test",
        "",
      ].join("\n"),
    );
    const options = { dir: empty, installRoot: install, projectRoot: project, budget: 700, limit: 2 };
    const section = skillLiteSection("বিসমাল্লাহ", options);
    assert.equal(section.available, true, "native fallback did not run");
    assert.equal(section.matches[0]?.slug, "laravel");
    assert.match(section.text, /skill\(id="laravel"\)/);
    const routed = routeSkillText("বিসমাল্লাহ", options);
    assert.equal(routed.available, true, "skill_catalog route stayed blind without the database");
    assert.match(routed.cards, /skill\(id="laravel"\)/);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
    fs.rmSync(install, { recursive: true, force: true });
    fs.rmSync(empty, { recursive: true, force: true });
  }
});
