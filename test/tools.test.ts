import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { toolSpecs, type SurfaceDeps } from "../src/zombie/server.ts";

type Counters = { agents: number; skills: number; providers: number; tools: number };

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function depsFor(root: string, counters: Counters = { agents: 0, skills: 0, providers: 0, tools: 0 }): SurfaceDeps {
  return {
    projectRoot: () => root,
    installRoot: () => root,
    storage: { get: async () => null, set: async () => undefined },
    refreshSsot: () => ({ sha256: "", file: "", bytes: 0 }),
    modelPlan: () => ({}),
    reloadAgents: async () => {
      counters.agents += 1;
    },
    reloadSkills: async () => {
      counters.skills += 1;
    },
    reloadProviders: async () => {
      counters.providers += 1;
    },
    reloadTools: async () => {
      counters.tools += 1;
    },
  };
}

function spec(name: string, deps: SurfaceDeps) {
  const found = toolSpecs(deps).find((entry) => entry.name === name);
  assert.ok(found, `${name} tool missing`);
  return found;
}

function listen(server: net.Server | http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port));
  });
}

function close(server: net.Server | http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("reload calls every door and reports a missing door", async () => {
  const counters = { agents: 0, skills: 0, providers: 0, tools: 0 };
  const deps = depsFor(tempDir("zc-reload-"), counters);
  const all = await spec("reload", deps).run({ target: "all" });
  assert.equal(all.ok, true);
  assert.deepEqual(counters, { agents: 1, skills: 1, providers: 1, tools: 1 });

  const partial = depsFor(tempDir("zc-reload-missing-"));
  delete partial.reloadAgents;
  const missing = await spec("reload", partial).run({ target: "agents" });
  assert.equal(missing.ok, false);
  assert.match(missing.results[0].error, /not available/);
});

test("goal_contract strictly validates investigation and exposes its typed schema", async () => {
  const root = tempDir("zc-contract-investigation-");
  const deps = depsFor(root);
  deps.assertPermission = async () => undefined;
  const contract = spec("goal_contract", deps);
  const investigationSchema = (contract.input.properties as any).investigation as any;
  assert.deepEqual(investigationSchema.required, ["version", "task", "project", "findings", "expected"]);
  assert.deepEqual(investigationSchema.properties.findings.items.required, ["claim", "evidence", "label"]);
  assert.deepEqual(investigationSchema.properties.findings.items.properties.label.enum, [
    "SOURCE_VERIFIED",
    "CONFIG_VALIDATED",
    "LIVE_PROBE_PASSED",
    "END_TO_END_TESTED",
    "NOT_TESTED",
    "UNVERIFIED",
    "FIXTURE_ONLY",
    "SELF_AUTHORED_MOCK",
  ]);

  const base = {
    action: "open",
    goal: "Fix the reported startup failure",
    input: "The current user request and focus files",
    expected: "STARTUP_FIX_OK",
    check: 'node -e "process.exit(1)"',
    pass: "The focused startup check emits STARTUP_FIX_OK and exits 0",
    intentChecklist: [{
      requirement: "Fix the reported startup failure The current user request and focus files",
      check: 'node -e "process.exit(1)"',
      expected: "STARTUP_INTENT_OK",
    }],
  };
  await assert.rejects(
    () =>
      contract.run(
        {
          ...base,
          investigation: {
            version: 1,
            task: "startup failure",
            project: "fixture",
            findings: ["startup check currently fails"],
            expected: "STARTUP_FIX_OK",
          },
        },
        { sessionID: "ses-contract-investigation" },
      ),
    /investigation rejected.*findings\[0\] must be an object/,
    "malformed investigation must reject the open instead of being ignored",
  );

  const result = await contract.run(
    {
      ...base,
      investigation: {
        version: 1,
        task: "startup failure",
        project: "fixture",
        findings: [{
          claim: "startup check currently fails",
          evidence: "node -e exits 1 with no startup marker",
          label: "SOURCE_VERIFIED",
        }],
        expected: "STARTUP_FIX_OK",
      },
    },
    { sessionID: "ses-contract-investigation" },
  );

  assert.equal(result.status, "open");
  assert.equal(result.investigationStatus, "accepted");
  fs.rmSync(root, { recursive: true, force: true });
});

test("http_probe returns status, body hash and redacts sensitive headers", async () => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/plain", authorization: "Bearer secret" });
    response.end("probe-ok");
  });
  const port = await listen(server);
  try {
    const out = await spec("http_probe", depsFor(tempDir("zc-http-"))).run({
      url: `http://127.0.0.1:${port}/`,
      timeout_ms: 2000,
    });
    assert.equal(out.status, 200);
    assert.equal(out.body_preview, "probe-ok");
    assert.equal(out.bytes, 8);
    assert.match(out.sha256, /^[a-f0-9]{64}$/);
    assert.equal(out.headers.authorization, "<redacted>");
  } finally {
    await close(server);
  }
});

test("patch_preview is dry by default and backs up on apply", () => {
  const root = tempDir("zc-patch-");
  const file = path.join(root, "sample.ts");
  fs.writeFileSync(file, "const a = 1;\nconst b = 2;\n");
  const deps = depsFor(root);

  const preview = spec("patch_preview", deps).run({
    file: "sample.ts",
    old_string: "const b = 2;",
    new_string: "const b = 3;",
  });
  assert.equal(preview.applied, false);
  assert.equal(preview.matches, 1);
  assert.deepEqual(preview.diff, ["- const b = 2;", "+ const b = 3;"]);
  assert.equal(fs.readFileSync(file, "utf8"), "const a = 1;\nconst b = 2;\n");

  const applied = spec("patch_preview", deps).run({
    file: "sample.ts",
    old_string: "const b = 2;",
    new_string: "const b = 3;",
    apply: true,
  });
  assert.equal(applied.applied, true);
  assert.ok(applied.backup && fs.existsSync(applied.backup));
  assert.equal(fs.readFileSync(applied.backup, "utf8"), "const a = 1;\nconst b = 2;\n");
  assert.equal(fs.readFileSync(file, "utf8"), "const a = 1;\nconst b = 3;\n");

  const absent = spec("patch_preview", deps).run({
    file: "sample.ts",
    old_string: "missing",
    new_string: "x",
  });
  assert.equal(absent.matches, 0);
  assert.match(absent.error, /not found/);
});

test("env_get reports presence without leaking the value", () => {
  process.env.ZC_TEST_SECRET = "super-secret-value-123";
  try {
    const out = spec("env_get", depsFor(tempDir("zc-env-"))).run({ name: "ZC_TEST_SECRET" });
    assert.equal(out.present, true);
    assert.equal(out.length, 22);
    assert.match(out.sha256_12, /^[a-f0-9]{12}$/);
    assert.ok(!JSON.stringify(out).includes("super-secret-value-123"));

    const absent = spec("env_get", depsFor(tempDir("zc-env-"))).run({ name: "ZC_TEST_MISSING" });
    assert.equal(absent.present, false);
  } finally {
    delete process.env.ZC_TEST_SECRET;
  }
});

test("service_probe reaches a live port and reports a closed one", async () => {
  const live = net.createServer((socket) => socket.end());
  const livePort = await listen(live);

  const closed = net.createServer();
  const closedPort = await listen(closed);
  await close(closed);

  try {
    const deps = depsFor(tempDir("zc-service-"));
    const open = await spec("service_probe", deps).run({ host: "127.0.0.1", port: livePort });
    assert.equal(open.reachable, true);

    const down = await spec("service_probe", deps).run({ host: "127.0.0.1", port: closedPort, timeout_ms: 500 });
    assert.equal(down.reachable, false);
  } finally {
    await close(live);
  }
});

test("read_ssot sends a role slice by default, never the whole SSOT", async () => {
  const root = tempDir("zc-read-ssot-slice-");
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  const ssot = [
    "# SSOT — Single Source of Truth",
    "",
    "## 1. Project",
    "| Name | slice-project |",
    "",
    "## 2. Detected technologies",
    "| TypeScript | 7 |",
    "",
    "## 3. Structure (depth ≤ 6)",
    "```text",
    "src/",
    "```",
    "",
    "## 7. Agent team (shared persona)",
    "long unrelated section ".repeat(40),
  ].join("\n");
  fs.writeFileSync(path.join(root, ".zombiecoder", "SSOT.md"), ssot);
  const tool = spec("read_ssot", depsFor(root));
  const focused = await tool.run({}, { sessionID: "ses_slice", agent: "brishti" });
  assert.equal(focused.full, false);
  assert.ok(focused.bytes < focused.fileBytes, "role slice must be smaller than the file");
  assert.ok(focused.omittedBytes > 0, "the omitted bytes must be reported");
  assert.match(focused.markdown, /## 1\. Project/);
  assert.match(focused.markdown, /## 2\. Detected technologies/);
  assert.doesNotMatch(focused.markdown, /## 3\. Structure/, "brishti's slice must not carry the structure tree");
  assert.doesNotMatch(focused.markdown, /## 7\. Agent team/, "the whole SSOT must not be sent by default");
  assert.equal(focused.sections.length, 4, "the heading index lets the agent ask for more");
  assert.match(focused.hint, /section/);
  fs.rmSync(root, { recursive: true, force: true });
  console.log("SSOT_SCOPE_OK");
});

test("read_ssot returns one requested section or the whole file only on request", async () => {
  const root = tempDir("zc-read-ssot-section-");
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  const ssot = [
    "# SSOT — Single Source of Truth",
    "",
    "## 1. Project",
    "| Name | section-project |",
    "",
    "## 2. Detected technologies",
    "| TypeScript | 7 |",
    "",
    "## 3. Structure (depth ≤ 6)",
    "```text",
    "src/",
    "```",
  ].join("\n");
  fs.writeFileSync(path.join(root, ".zombiecoder", "SSOT.md"), ssot);
  const tool = spec("read_ssot", depsFor(root));
  const one = await tool.run({ section: "2" }, { sessionID: "ses_slice", agent: "brishti" });
  assert.match(one.section, /## 2\./);
  assert.match(one.markdown, /## 2\. Detected technologies/);
  assert.doesNotMatch(one.markdown, /## 1\. Project/, "a section request returns one section");
  const full = await tool.run({ full: true }, { sessionID: "ses_slice", agent: "brishti" });
  assert.equal(full.full, true);
  assert.equal(full.markdown, ssot, "full:true returns the whole file");
  assert.equal(full.bytes, Buffer.byteLength(ssot, "utf8"));
  await assert.rejects(
    () => tool.run({ section: "99" }, { sessionID: "ses_slice" }),
    /section "99" not found; available: ## 1\. Project/,
  );
  fs.rmSync(root, { recursive: true, force: true });
  console.log("SSOT_SLICE_OK");
});

test("read_syllabus sends the lesson index and newest lesson, never the whole file", async () => {
  const root = tempDir("zc-read-syllabus-slice-");
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  const syllabus = [
    "# ZombieCoder Syllabus",
    "",
    "## 5. Lessons (append-only)",
    "### 2026-12-01 — old onboarding",
    `OLD_BODY_MARKER ${"x".repeat(4000)}`,
    "",
    "### 2026-12-02 — gate evidence note",
    "GATE_EVIDENCE says quote the exact substring.",
    "",
    "### 2026-12-14 — newest lesson",
    "NEWEST_BODY_MARKER quote the marker.",
  ].join("\n");
  fs.writeFileSync(path.join(root, ".zombiecoder", "syllabus.md"), syllabus);
  const tool = spec("read_syllabus", depsFor(root));
  const scoped = await tool.run({}, { sessionID: "ses_syllabus" });
  assert.equal(scoped.full, false);
  assert.ok(scoped.bytes < scoped.fileBytes, "default slice must be smaller than the file");
  assert.ok(scoped.omittedBytes > 0, "the omitted bytes must be reported");
  assert.match(scoped.markdown, /Lesson index \(3; newest last\)/);
  assert.match(scoped.markdown, /NEWEST_BODY_MARKER/);
  assert.doesNotMatch(scoped.markdown, /OLD_BODY_MARKER/, "old lesson bodies must not be sent by default");
  assert.equal(scoped.lessons, 3);
  fs.rmSync(root, { recursive: true, force: true });
  console.log("SYLLABUS_SCOPE_OK");
});

test("read_syllabus returns one lesson, a keyword match or the whole file only on request", async () => {
  const root = tempDir("zc-read-syllabus-pick-");
  fs.mkdirSync(path.join(root, ".zombiecoder"), { recursive: true });
  const syllabus = [
    "# ZombieCoder Syllabus",
    "",
    "## 5. Lessons (append-only)",
    "### 2026-12-01 — old onboarding",
    "OLD_BODY_MARKER old body.",
    "",
    "### 2026-12-02 — gate evidence note",
    "GATE_EVIDENCE says quote the exact substring.",
    "",
    "### 2026-12-14 — newest lesson",
    "NEWEST_BODY_MARKER quote the marker.",
  ].join("\n");
  fs.writeFileSync(path.join(root, ".zombiecoder", "syllabus.md"), syllabus);
  const tool = spec("read_syllabus", depsFor(root));
  const one = await tool.run({ lesson: "2" }, { sessionID: "ses_syllabus" });
  assert.match(one.lesson, /gate evidence note/);
  assert.match(one.markdown, /GATE_EVIDENCE/);
  assert.doesNotMatch(one.markdown, /NEWEST_BODY_MARKER/, "one lesson must not drag the others in");
  const found = await tool.run({ query: "GATE_EVIDENCE" }, { sessionID: "ses_syllabus" });
  assert.deepEqual(found.matches, ["2026-12-02 — gate evidence note"]);
  assert.match(found.markdown, /GATE_EVIDENCE/);
  const full = await tool.run({ full: true }, { sessionID: "ses_syllabus" });
  assert.equal(full.full, true);
  assert.equal(full.markdown, syllabus, "full:true returns the whole file");
  await assert.rejects(
    () => tool.run({ lesson: "99" }, { sessionID: "ses_syllabus" }),
    /lesson "99" not found/,
  );
  fs.rmSync(root, { recursive: true, force: true });
  console.log("SYLLABUS_SLICE_OK");
});
