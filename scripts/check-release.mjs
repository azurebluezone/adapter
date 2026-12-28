#!/usr/bin/env node
// Release gate: install from this checkout into a throwaway root, audit the
// installed tree, and prove origin/main carries the commit under test.
//
//   node scripts/check-release.mjs
//
// Steps:
//   1. run bin/install.mjs into a temp config dir (no npm install, no LSP, no
//      provider probe)
//   2. run scripts/audit-install.mjs against that install and require
//      LIVE_INSTALL_CLEAN_OK
//   3. assert the retired 100c document is absent and the YAML card module is
//      present in the installed tree
//   4. run scripts/check-clone-install.mjs and require CLONE_INSTALL_OK, so a
//      release cannot pass while a stale checkout or a lost user skill regresses
//   5. assert the commit under test is what origin/main points at, and that the
//      new modules and gates are actually tracked in it
//
// Final line: RELEASE_GATE_OK clone=ok head=… shipped=ok

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INSTALLER = path.join(ROOT, "bin", "install.mjs");
const AUDIT = path.join(ROOT, "scripts", "audit-install.mjs");
const CLONE_GATE = path.join(ROOT, "scripts", "check-clone-install.mjs");
const failures = [];

function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

function git(args) {
  return spawnSync("git", args, { cwd: ROOT, encoding: "utf8", timeout: 60000 });
}

function firstLine(result) {
  const text = String(result.stderr || result.stdout || "").trim();
  return text.split("\n").find((line) => line.trim().length > 0) ?? "";
}

// Requirement-mode checks (r0..r3) are the per-row proof the goal-contract
// intent checklist runs. They stay in this script so a release gate and its
// requirement rows share one entry point; the no-argument run below is still
// the full release gate.
async function runRequirementMode(mode) {
  const results = [];
  const assert = (name, ok, detail = "") => {
    results.push({ name, ok: Boolean(ok), detail: detail ? String(detail) : "" });
  };
  const finish = (marker) => {
    for (const row of results) {
      console.log(`${row.ok ? "ok  " : "FAIL"} ${row.name}${row.detail ? ` — ${row.detail}` : ""}`);
    }
    const failed = results.filter((row) => !row.ok);
    if (failed.length) {
      console.error(`${marker}_FAILED ${failed.map((row) => row.name).join(", ")}`);
      return false;
    }
    console.log(marker);
    return true;
  };

  if (mode === "r0") {
    const syllabusPath = path.join(ROOT, ".zombiecoder", "syllabus.md");
    const syllabus = fs.existsSync(syllabusPath) ? fs.readFileSync(syllabusPath, "utf8") : "";
    assert("contract gc-mxnjlmlm is recorded", syllabus.includes("### Goal Contract gc-mxnjlmlm"));
    assert(
      "intent checklist preserves the request vocabulary and the CONFIG_VALIDATED ruling",
      syllabus.includes("### Intent Checklist gc-mxnjlmlm") && syllabus.includes("CONFIG_VALIDATED"),
    );
    let surface = null;
    try {
      surface = JSON.parse(
        fs.readFileSync(path.join(ROOT, ".zombiecoder", ".state", "tool-surface.json"), "utf8"),
      );
    } catch {
      surface = null;
    }
    const declared = ["cdp", "code-intel", "image-brand", "pdf-reader", "public-api", "video-forge"];
    const surfaceIds = Array.isArray(surface?.surface) ? surface.surface.map(String) : [];
    assert(
      "live tool-surface snapshot lists the bundled MCP namespaces",
      declared.every((name) => surfaceIds.some((id) => id.startsWith(`${name}_`))),
      declared.filter((name) => !surfaceIds.some((id) => id.startsWith(`${name}_`))).join(", ") || "all present",
    );
    const own = Array.isArray(surface?.zombiecoder) ? surface.zombiecoder.length : 0;
    assert("plugin zombiecoder_* tools are on the live surface", own > 0, `${own}`);
    return finish("R0_OK");
  }

  if (mode === "r1") {
    const { coreIntelBlock } = await import(
      pathToFileURL(path.join(ROOT, "src", "zombie", "agentBinding.ts")).href
    );
    const text = coreIntelBlock({
      agentID: "manu",
      persona: "release-gate",
      servers: declaredServers(),
      allow: ["code-intel"],
      phase: "work",
      phaseTools: ["read", "goal_contract"],
      surface: {
        zombiecoder: ["zombiecoder_read_ssot", "zombiecoder_goal_contract"],
        all: [
          "read",
          "cdp_launch",
          "code-intel_where",
          "code-intel_what",
          "image-brand_generate",
          "public-api_call",
          "zombiecoder_read_ssot",
          "zombiecoder_goal_contract",
        ],
      },
    });
    assert("header names the live tool surface", /Live tool surface: 8 tools/.test(text));
    assert(
      "header lists the plugin and MCP namespace counts",
      /plugin zombiecoder_\*: 2/.test(text) &&
        /code-intel \(2\)/.test(text) &&
        /cdp \(1\)/.test(text),
    );
    assert(
      "header names the goal-contract open rules",
      /Goal contract open\/close/.test(text) && /baseline/.test(text) && /status: open/.test(text),
    );
    assert(
      "header names the goal-contract close rules",
      /goal_contract close id/.test(text) && /real PASS/.test(text) && /rewrite a failed expected/.test(text),
    );
    return finish("R1_OK");
  }

  if (mode === "r2") {
    const { indexProject, whereSymbol } = await import(
      pathToFileURL(path.join(ROOT, "mcp", "code-intel", "indexer.mjs")).href
    );
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-release-js-"));
    try {
      fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "no-ts", private: true }));
      fs.mkdirSync(path.join(root, "public", "admin", "js", "custom"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "public", "admin", "js", "custom", "image-preview.js"),
        "export function previewFile() {\n  return 1;\n}\n",
      );
      const index = indexProject({ root, force: true });
      assert("JS-only project indexes without node_modules", index.ok === true);
      assert("no files report PARSER_MISSING", index.files?.errors === 0, `${index.files?.errors}`);
      assert("parser reports the JS fallback", /js-fallback-2/.test(String(index.parser_version)), index.parser_version);
      const where = whereSymbol(root, "previewFile");
      assert(
        "where() resolves previewFile from the JS file",
        where.found === true && where.definitions?.[0]?.file === "public/admin/js/custom/image-preview.js",
        where.found ? where.definitions?.[0]?.file : "not found",
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
    return finish("R2_OK");
  }

  if (mode === "r3") {
    const mod = await import(pathToFileURL(path.join(ROOT, "src", "agents", "halim.ts")).href);
    const halim = mod.halim ?? mod.default?.halim;
    const prompt = String(halim?.prompt?.() ?? "");
    assert("Halim prompt carries the documentation playbook", /### Documentation playbook/.test(prompt));
    assert("Halim prompt carries mermaid view logic", /Mermaid: flowchart\/sequenceDiagram\/erDiagram/.test(prompt));
    assert(
      "Halim prompt carries developer, project and client categories",
      /Developer: how to connect/.test(prompt) &&
        /Project: current state, plan, next steps/.test(prompt) &&
        /Client: plain language, no jargon/.test(prompt),
    );
    assert(
      "client docs are button-by-button and project docs carry state/plan/next",
      /one action per step, name every button and field/.test(prompt) && /non-technical reader must finish alone/.test(prompt),
    );
    assert("Halim prompt stays under the concise cap", prompt.length > 0 && prompt.length < 8200, `${prompt.length}`);
    return finish("R3_OK");
  }

  console.error(`UNKNOWN_MODE ${mode}`);
  return false;
}

function declaredServers() {
  return [
    { name: "cdp", disabled: false },
    { name: "code-intel", disabled: false },
    { name: "image-brand", disabled: false },
    { name: "public-api", disabled: false },
  ];
}

const MODE = String(process.argv[2] ?? "").trim().toLowerCase();
if (MODE) {
  const ok = await runRequirementMode(MODE);
  process.exit(ok ? 0 : 1);
}

const parent = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-release-gate-"));
const configDir = path.join(parent, ".opencode");
// The audit treats a missing LSP block as incomplete, and a throwaway HOME has
// no language servers. Plant resolvable stubs (the installer records absolute
// paths; the audit checks existence, not protocol) so the gate exercises the
// same shape a real install has.
const binDir = path.join(parent, "bin");
fs.mkdirSync(binDir, { recursive: true });
for (const name of [
  "typescript-language-server",
  "pyright-langserver",
  "bash-language-server",
  "vscode-json-language-server",
]) {
  const file = path.join(binDir, process.platform === "win32" ? `${name}.cmd` : name);
  fs.writeFileSync(file, "\n");
  if (process.platform !== "win32") fs.chmodSync(file, 0o755);
}
const env = {
  ...process.env,
  HOME: parent,
  XDG_CONFIG_HOME: path.join(parent, ".config"),
  PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
  ZOMBIECODER_BASELINE_MODEL: process.env.ZOMBIECODER_BASELINE_MODEL || "opencode/big-pickle",
};

try {
  const install = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      INSTALLER,
      "--config-dir",
      configDir,
      "--yes",
      "--no-install",
      "--opencode",
      "none",
      "--provider-url",
      "none",
    ],
    { cwd: ROOT, encoding: "utf8", env },
  );
  check("fresh install exits 0", install.status === 0, firstLine(install));

  const audit = spawnSync(process.execPath, [AUDIT, "--config", configDir], {
    cwd: ROOT,
    encoding: "utf8",
    env,
  });
  check("install audit exits 0", audit.status === 0, firstLine(audit));
  check("audit reports a clean shipped tree", /LIVE_INSTALL_CLEAN_OK/.test(audit.stdout), firstLine(audit));
  check("audit summary marks shipped=ok", /shipped=ok/.test(audit.stdout), firstLine(audit));

  const assets = path.join(configDir, "zombiecoder");
  check(
    "retired 100c document is absent",
    !fs.existsSync(path.join(assets, "docs", "100c-runtime-template.md")),
  );
  check(
    "YAML card module is installed",
    fs.existsSync(path.join(configDir, "plugins", "zombiecoder", "zombie", "skillCard.ts")),
  );
  check(
    "skill card module parses YAML",
    fs.existsSync(path.join(configDir, "plugins", "zombiecoder", "zombie", "skillCard.ts")) &&
      /parseYamlSubset/.test(
        fs.readFileSync(path.join(configDir, "plugins", "zombiecoder", "zombie", "skillCard.ts"), "utf8"),
      ),
  );

  // Clone safety is a release condition, not a separate errand: the gate must
  // fail if a stale checkout is no longer refused or a user skill no longer
  // survives a reinstall. It runs in its own throwaway roots.
  const clone = spawnSync(process.execPath, [CLONE_GATE], {
    cwd: ROOT,
    encoding: "utf8",
    env,
    timeout: 240000,
  });
  const cloneTail = String(clone.stdout ?? "").trim().split("\n").filter(Boolean).pop() ?? "";
  check("clone-install gate exits 0", clone.status === 0, firstLine(clone));
  check(
    "clone-install gate reports CLONE_INSTALL_OK",
    /CLONE_INSTALL_OK/.test(clone.stdout ?? ""),
    cloneTail,
  );
  check(
    "clone-install gate kept user files and one loader",
    /user skill kept byte-for-byte/.test(clone.stdout ?? "") &&
      /one plugin loader, no duplicate entry/.test(clone.stdout ?? ""),
  );

  const remote = git(["ls-remote", "origin", "refs/heads/main"]);
  const remoteSha = remote.stdout.trim().split(/\s+/)[0] ?? "";
  const head = git(["rev-parse", "HEAD"]);
  const headSha = head.stdout.trim();
  check("origin/main is reachable", remote.status === 0 && /^[0-9a-f]{40}$/.test(remoteSha), firstLine(remote));
  check("origin/main equals the commit under test", remoteSha !== "" && remoteSha === headSha, `${remoteSha.slice(0, 12)} vs ${headSha.slice(0, 12)}`);

  const tracked = new Set(
    git(["ls-tree", "-r", "--name-only", "HEAD"]).stdout.split("\n").filter(Boolean),
  );
  for (const file of [
    "src/zombie/skillCard.ts",
    "src/zombie/skillLibrary.ts",
    "docs/SKILL-LIBRARY.md",
    "scripts/audit-install.mjs",
    "scripts/check-clone-install.mjs",
    "scripts/check-install-assets.mjs",
    "scripts/check-release.mjs",
  ]) {
    check(`commit carries ${file}`, tracked.has(file));
  }
  check(
    "commit no longer carries the retired document",
    !tracked.has("docs/100c-runtime-template.md"),
  );

  if (failures.length === 0) {
    console.log(`RELEASE_GATE_OK clone=ok head=${headSha.slice(0, 12)} shipped=ok`);
  } else {
    console.error(`RELEASE_GATE_FAILED ${failures.join(", ")}`);
    process.exitCode = 1;
  }
} finally {
  fs.rmSync(parent, { recursive: true, force: true });
}
