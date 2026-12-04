// Real check for the Regex-Mad agent and the regex-mastery native skill.
// Run: node --experimental-strip-types scripts/check-regex-mad.mjs
//
// The goal contract's expected output is the final ZC_REGEX_MAD_OK line. A
// failure exits non-zero and prints the exact assertion that failed.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENT_CONTROLLERS, getAgentController } from "../src/agents/index.ts";
import { ROSTER } from "../src/roster.ts";
import { CORE_IDS, findSkill } from "../src/zombie/skillCatalog.ts";

const failures = [];
function check(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.log(`FAIL ${name}: ${error?.message ?? error}`);
  }
}

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

check("regex-mad is the 12th registered controller and roster entry", () => {
  const ids = AGENT_CONTROLLERS.map((controller) => controller.id);
  assert.equal(ids.length, 12);
  assert.equal(ids.at(-1), "regex-mad");
  assert.deepEqual(ids, ROSTER.map((agent) => agent.id));
  const controller = getAgentController("regex-mad");
  assert.ok(controller, "regex-mad controller is missing");
  assert.equal(controller.profile.mode, "all");
  assert.match(controller.prompt(), /Regex-Mad/);
  assert.match(controller.prompt(), /never apologize/i);
  assert.match(controller.prompt(), /one-shot/);
  assert.match(controller.prompt(), /single clean code block/);
  console.log("AGENT_REGISTRY_OK agents=12 regex-mad");
});

check("regex-mad carries concrete regex domain skills", () => {
  const prompt = getAgentController("regex-mad").prompt();
  for (const skill of [
    "Examples-first regex contract",
    "ReDoS audit and containment",
    "Regex vs parser decision",
    "Atomic groups and possessive quantifiers",
  ]) {
    assert.ok(prompt.includes(skill), `missing domain skill: ${skill}`);
  }
  console.log("DOMAIN_OK regex-mad");
});

check("regex-mastery ships as a native catalog skill and a real file", () => {
  const spec = findSkill("regex-mastery");
  assert.ok(spec, "regex-mastery is not in SKILL_CATALOG");
  const file = path.join(root, "docs", "skills", spec.file);
  assert.ok(fs.existsSync(file), `missing skill file: docs/skills/${spec.file}`);
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /^id:\s*regex-mastery$/m);
  for (const needle of ["OWASP", "ReDoS", "RE2", "fullmatch", "atomic"]) {
    assert.ok(text.includes(needle), `skill body is missing: ${needle}`);
  }
  assert.ok(CORE_IDS.includes("regex-mastery"), "regex-mastery must be a core install");
  console.log("SKILL_OK id=regex-mastery");
});

check("the downloaded market skill database is present and verified", () => {
  const metaFile = path.join(os.homedir(), ".opencode", "zombiecoder", "skill-db", "skills.meta.json");
  assert.ok(fs.existsSync(metaFile), "skill database is not synced; run skill_catalog action=sync");
  const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  assert.equal(Number(meta.skills), 256, `expected 256 skills, got ${meta.skills}`);
  const rows = fs
    .readFileSync(path.join(os.homedir(), ".opencode", "zombiecoder", "skill-db", "skills.jsonl"), "utf8")
    .trim()
    .split("\n");
  assert.equal(rows.length, 256, `skills.jsonl has ${rows.length} rows`);
  console.log("DB_OK skills=256");
});

if (failures.length > 0) {
  console.error(`\nZC_REGEX_MAD_FAIL ${failures.length} check(s) failed`);
  process.exit(1);
}

console.log("\nZC_REGEX_MAD_OK agents=12 skill=regex-mastery db=256");
