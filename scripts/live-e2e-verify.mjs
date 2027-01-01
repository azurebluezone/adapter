#!/usr/bin/env node
// Live proof for the installed plugin plus the recorded headless end-to-end run.
// Read-only: it inspects the committed tree, the CLI plugin entry, and the E2E
// directory artifacts. It prints LIVE-E2E-PASS only when every check holds.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = process.cwd();
const problems = [];
const check = (ok, message) => {
  if (!ok) problems.push(message);
};
const read = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
const exists = (file) => fs.existsSync(file);

// 1. The working tree is committed: no uncommitted fix can hide here.
const status = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
check(status.status === 0, "git status failed");
check(String(status.stdout ?? "").trim() === "", `working tree is not clean:\n${String(status.stdout ?? "").trim()}`);

// 2. The live install the CLI actually loads carries the fixed two-failure policy.
const listed = spawnSync("opencode", ["plugin", "list"], { encoding: "utf8" });
check(listed.status === 0, "opencode plugin list failed");
const row = String(listed.stdout ?? "")
  .split("\n")
  .map((line) => line.trim())
  .find((line) => line.startsWith("zombiecoder"));
check(Boolean(row), `opencode plugin list does not name zombiecoder:\n${String(listed.stdout ?? "")}`);
const source = row ? row.split(/\s+/).pop() : "";
check(
  Boolean(source) && /\/plugins(?:\/zombiecoder\.ts)?$/.test(source),
  `unexpected plugin loader path: ${source || "(none)"}`,
);
if (source) {
  // The configured entry is the plugins/ package directory (or the nested
  // plugins/zombiecoder/entry.ts); the graph root is plugins/zombiecoder.
  const graph = source.replace(/\/plugins(?:\/zombiecoder\.ts|\/zombiecoder\/entry\.ts)?$/, "/plugins/zombiecoder");
  check(/BREAKER_LIMIT = 2/.test(read(path.join(graph, "zombie", "circuitBreaker.ts"))), "installed breaker limit is not 2");
  check(
    /After two failures/.test(read(path.join(graph, "agents", "shared.ts"))),
    "installed prompt still says three failures",
  );
}

// 3. The recorded run: a different agent on a different model in a new directory.
const stateFile = path.join(root, ".zombiecoder", "live-e2e.json");
check(exists(stateFile), "missing .zombiecoder/live-e2e.json");
let state = {};
if (exists(stateFile)) {
  try {
    state = JSON.parse(read(stateFile));
  } catch (error) {
    problems.push(`live-e2e.json is not valid JSON: ${error.message}`);
  }
}
const dir = String(state.dir ?? "");
check(Boolean(dir) && exists(dir), `E2E directory missing: ${dir || "(none)"}`);
check(String(state.agent ?? "") !== "" && state.agent !== "zombiecoder", "E2E must run a non-zombiecoder agent");
check(
  String(state.model ?? "") !== "" && state.model !== state.ownerModel,
  "E2E must run a model different from the session owner's model",
);
check(Number(state.exitCode) === 0, `E2E run exited ${state.exitCode}`);

if (dir && exists(dir)) {
  const zombie = path.join(dir, ".zombiecoder");
  check(exists(path.join(zombie, "SSOT.md")), "E2E directory has no .zombiecoder/SSOT.md");
  check(read(path.join(zombie, "SSOT.md")).includes("Single Source of Truth"), "E2E SSOT.md is not the generated SSOT");
  const syllabus = read(path.join(zombie, "syllabus.md"));
  check(syllabus.includes("- status: PASS"), "E2E syllabus has no PASS contract result");
  check(syllabus.includes(String(state.marker ?? "NO-MARKER")), "E2E syllabus does not record the run marker");
  const audit = read(path.join(zombie, ".state", "audit.jsonl"));
  check(audit.includes(`"agent":"${state.agent}"`), `E2E audit has no rows for agent ${state.agent}`);
  check(audit.includes("goal_contract"), "E2E audit has no goal_contract tool row");

  const files = Array.isArray(state.files) ? state.files : [];
  check(files.length > 0, "E2E state lists no deliverable files");
  for (const file of files) check(exists(path.join(dir, file)), `E2E deliverable missing: ${file}`);

  // Run the deliverable's own check in its own directory: real output, not prose.
  const deliverable = String(state.checkCommand ?? "");
  check(Boolean(deliverable), "E2E state has no checkCommand");
  if (deliverable) {
    const run = spawnSync(deliverable, { cwd: dir, shell: true, encoding: "utf8", timeout: 60_000 });
    const output = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;
    check(run.status === 0, `E2E deliverable check failed (exit ${run.status}):\n${output.slice(0, 1200)}`);
    check(output.includes(String(state.checkMarker ?? "NO-CHECK-MARKER")), `E2E deliverable check missed ${state.checkMarker}`);
  }
}

if (problems.length > 0) {
  console.error(`LIVE-E2E-FAIL (${problems.length})`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}
console.log("LIVE-E2E-PASS");
