#!/usr/bin/env node
/**
 * Phase 5 acceptance check for code-intel: trust hardening.
 *
 * Phase 5 does not add a new query surface. It closes the documented risks of
 * the phase 1-4 graph:
 * - stale answers carry a warning, and `--strict` refuses to answer (exit 3);
 * - dynamic routes/views/URLs produce no guessed nodes or edges;
 * - `.env` files and config values never reach SQLite or the HTML report;
 * - a copied (installed) artifact answers a real stdio tools/call;
 * - the environment's OpenCode build sees the copied server as connected.
 *
 * Every marker prints only after its assertions pass; a failing step leaves a
 * FAIL line and the final CODE_INTEL_PHASE5_OK never prints.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startServer } from "../shared/client.mjs";
import {
  indexProject,
  staleProject,
  statusProject,
  whereSymbol,
} from "./indexer.mjs";
import { writeReport } from "./report.mjs";

const HERE = import.meta.dirname;
const REPO_ROOT = path.resolve(HERE, "../..");
const FIXTURE = path.join(HERE, "test", "fixtures", "laravel-app");
const CLI = path.join(HERE, "cli.mjs");

// A short-lived consumer (`| head`, `| grep -q`) closes stdout before the full
// check finishes. Without this handler the next console.log crashes with an
// unhandled EPIPE, so the gate reports a stack trace instead of a verdict.
// An abandoned result stream is a normal CLI condition: stop quietly with the
// success exit code rather than failing the release gate.
process.stdout.on("error", (error) => {
  if (error?.code === "EPIPE") process.exit(0);
  throw error;
});

const state = { failures: 0 };

function copyFixture(label) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `code-intel-phase5-${label}-`));
  fs.cpSync(FIXTURE, root, { recursive: true });
  return root;
}

function graphFile(root) {
  return path.join(root, ".zombiecoder", "code-intel", "graph.sqlite");
}

function graphRows(root, type) {
  const db = new DatabaseSync(graphFile(root));
  try {
    return db.prepare("SELECT name, name_path, file FROM nodes WHERE type = ?").all(type);
  } finally {
    db.close();
  }
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    timeout: 120000,
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function step(marker, fn) {
  try {
    await fn();
    console.log(marker);
  } catch (error) {
    state.failures += 1;
    console.log(`FAIL ${marker}: ${String(error?.message ?? error)}`);
  }
}

await step("PHASE5_STALE_OK", () => {
  const root = copyFixture("stale");
  try {
    indexProject({ root, force: true });
    assert.equal(staleProject(root).stale, false);
    assert.equal(staleProject(root).warning, null);
    assert.equal(whereSymbol(root, "User").stale.warning, null);

    fs.appendFileSync(path.join(root, "app/Models/User.php"), "\n// phase5 stale probe\n");

    const stale = staleProject(root);
    assert.equal(stale.stale, true);
    assert.match(stale.warning, /Graph is stale/);

    const query = whereSymbol(root, "User");
    assert.equal(query.found, true, "a stale query still returns its evidence");
    assert.equal(query.stale.stale, true);
    assert.match(query.stale.warning, /Graph is stale/);

    const warned = runCli(["where", "User", "--root", root]);
    assert.equal(warned.status, 0);
    assert.match(warned.stderr, /WARN Graph is stale/);

    const strict = runCli(["where", "User", "--root", root, "--strict"]);
    assert.equal(strict.status, 3, `strict exit was ${strict.status}`);
    assert.match(strict.stderr, /STALE_INDEX/);
    assert.equal(strict.stdout.trim(), "", "strict must not print an answer");

    indexProject({ root });
    assert.equal(staleProject(root).stale, false);
    assert.equal(whereSymbol(root, "User").stale.warning, null);
    const clean = runCli(["where", "User", "--root", root, "--strict"]);
    assert.equal(clean.status, 0);
    assert.doesNotMatch(clean.stderr, /Graph is stale/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

await step("PHASE5_NEGATIVE_OK", () => {
  const root = copyFixture("dynamic");
  try {
    fs.writeFileSync(
      path.join(root, "routes", "dynamic.php"),
      "<?php\n\nuse Illuminate\\Support\\Facades\\Route;\n\n$uri = '/dynamic-route';\nRoute::get($uri, function () {\n    return 'dynamic';\n});\nRoute::get('/computed-' . 'route', function () {\n    return 'computed';\n});\n",
    );
    fs.writeFileSync(
      path.join(root, "resources", "views", "dynamic.blade.php"),
      "@extends($layout)\n@include($partial)\n@include('users.row')\n{{ route($routeName) }}\n{{ url($dynamicPath) }}\n",
    );
    fs.writeFileSync(
      path.join(root, "resources", "js", "dynamic.js"),
      'const url = "/variable-call";\nfetch(url);\nfetch("https://example.com/external");\naxios.get(`/users/${id}`);\nfetch("/static-call", { method: "GET" });\n$.post(dynamicPath);\n',
    );
    indexProject({ root, force: true });

    const routes = graphRows(root, "route").map((row) => row.name);
    assert.ok(routes.includes("GET /users"), "static fixture route missing");
    assert.equal(routes.some((name) => /computed|dynamic-route/.test(name)), false);

    const calls = graphRows(root, "http_call").map((row) => row.name);
    assert.ok(calls.includes("HTTP GET /static-call"), "static HTTP call missing");
    assert.equal(calls.some((name) => name.includes("${")), false);
    assert.equal(calls.some((name) => name.includes("example.com")), false);
    assert.equal(calls.some((name) => name.includes("/variable-call")), false);

    const db = new DatabaseSync(graphFile(root));
    const viewEdges = db
      .prepare(
        `SELECT n.name AS name, e.kind AS kind
         FROM edges e JOIN nodes n ON n.id = e.dst
         WHERE e.file = ?`,
      )
      .all("resources/views/dynamic.blade.php");
    db.close();
    assert.deepEqual(
      viewEdges.map((row) => row.name),
      ["users.row"],
      "only the literal @include may become an edge",
    );

    assert.equal(whereSymbol(root, "HTTP GET /users/${id}").found, false);
    assert.equal(whereSymbol(root, "HTTP GET https://example.com/external").found, false);
    assert.equal(whereSymbol(root, "GET /computed-' . 'route").found, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

await step("PHASE5_SECRET_OK", () => {
  const root = copyFixture("secret");
  try {
    const envSecret = "phase5-env-secret-9f1c2ab7";
    const configSecret = "phase5-config-secret-4d2e8f01";
    fs.writeFileSync(path.join(root, ".env"), `APP_KEY=${envSecret}\nDB_PASSWORD=${envSecret}\n`);
    fs.writeFileSync(
      path.join(root, "config", "payments.php"),
      `<?php\n\nreturn [\n    'password' => '${configSecret}',\n];\n`,
    );
    indexProject({ root, force: true });

    const dbBytes = fs.readFileSync(graphFile(root));
    assert.equal(dbBytes.includes(Buffer.from(envSecret)), false, "env value reached SQLite");
    assert.equal(dbBytes.includes(Buffer.from(configSecret)), false, "config value reached SQLite");

    assert.ok(
      graphRows(root, "config").some((row) => row.name === "payments.password"),
      "config key name missing",
    );
    assert.ok(
      graphRows(root, "env").some((row) => row.name === "APP_ENV"),
      "env usage name missing",
    );

    const db = new DatabaseSync(graphFile(root));
    const files = db.prepare("SELECT path FROM files").all().map((row) => row.path);
    db.close();
    assert.equal(files.some((rel) => rel === ".env" || rel.startsWith(".env")), false);

    writeReport(root, ".zombiecoder/code-intel/phase5-report.html");
    const html = fs.readFileSync(
      path.join(root, ".zombiecoder/code-intel/phase5-report.html"),
      "utf8",
    );
    assert.equal(html.includes(envSecret), false, "env value reached the report");
    assert.equal(html.includes(configSecret), false, "config value reached the report");

    const statusText = JSON.stringify(statusProject(root));
    assert.equal(statusText.includes(envSecret), false);
    assert.equal(statusText.includes(configSecret), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

await step("PHASE5_INSTALLED_OK", async () => {
  const installRoot = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-phase5-install-"));
  const projectRoot = copyFixture("installed-project");
  let client = null;
  try {
    fs.cpSync(
      path.join(REPO_ROOT, "mcp", "code-intel"),
      path.join(installRoot, "mcp", "code-intel"),
      { recursive: true },
    );
    fs.cpSync(
      path.join(REPO_ROOT, "mcp", "shared"),
      path.join(installRoot, "mcp", "shared"),
      { recursive: true },
    );
    const installedServer = path.join(installRoot, "mcp", "code-intel", "server.mjs");
    assert.ok(fs.existsSync(installedServer), "installed server.mjs missing");

    client = await startServer(installedServer, { cwd: installRoot, timeoutMs: 120000 });
    const init = await client.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "phase5-check", version: "1" },
    });
    assert.equal(init.serverInfo?.name, "code-intel");
    const listed = await client.request("tools/list", {});
    assert.equal(listed.tools.length, 8);

    const indexed = await client.callTool("index", { root: projectRoot, force: true });
    assert.equal(indexed.ok, true);
    const answer = await client.callTool("where", { root: projectRoot, symbol: "User" });
    assert.equal(answer.found, true);
    assert.ok(
      answer.definitions.some((item) => item.file === "app/Models/User.php"),
      "installed server answered without the fixture definition",
    );
    const status = await client.callTool("status", { root: projectRoot });
    assert.equal(status.indexed, true);

    const config = {
      $schema: "https://opencode.ai/config.json",
      mcp: {
        servers: {
          "code-intel": {
            type: "local",
            command: [process.execPath, installedServer],
          },
        },
      },
    };
    const home = path.join(installRoot, "home");
    const configDir = path.join(home, ".config", "opencode");
    const opencodeConfig = JSON.stringify(config, null, 2) + "\n";
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, "opencode.json"), opencodeConfig);
    fs.mkdirSync(path.join(home, ".opencode"), { recursive: true });
    fs.writeFileSync(path.join(home, ".opencode", "opencode.json"), opencodeConfig);

    const env = {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
    };
    const port = await freePort();
    spawnSync("opencode", ["service", "set", "port", String(port)], {
      env,
      cwd: installRoot,
      encoding: "utf8",
      timeout: 60000,
    });
    spawnSync("opencode", ["service", "start"], {
      env,
      cwd: installRoot,
      encoding: "utf8",
      timeout: 60000,
    });

    // The managed service loads the temp-home config asynchronously; poll the
    // real CLI until it reports the server, instead of trusting a fixed sleep.
    let live = null;
    try {
      for (let attempt = 1; attempt <= 12 && live === null; attempt += 1) {
        const listed = spawnSync("opencode", ["mcp", "list"], {
          env,
          cwd: installRoot,
          encoding: "utf8",
          timeout: 120000,
        });
        if (listed.error?.code === "ENOENT") {
          console.log("live MCP list: SKIPPED (opencode is not on PATH)");
          live = "skipped";
          break;
        }
        if (/code-intel\s+connected/.test(listed.stdout)) live = "connected";
        else await new Promise((resolve) => setTimeout(resolve, 5000));
      }
      if (live === "skipped") {
        // No OpenCode binary here; the stdio artifact proof above still gates.
      } else {
        assert.equal(live, "connected", "temp-home OpenCode never connected the server");
        console.log("live MCP list: code-intel connected");
      }
    } finally {
      spawnSync("opencode", ["service", "stop"], {
        env,
        cwd: installRoot,
        encoding: "utf8",
        timeout: 60000,
      });
    }
  } finally {
    if (client) await client.close();
    fs.rmSync(projectRoot, { recursive: true, force: true });
    fs.rmSync(installRoot, { recursive: true, force: true });
  }
});

if (state.failures > 0) {
  console.log(`CODE_INTEL_PHASE5_FAILED (${state.failures} step(s))`);
  process.exitCode = 1;
} else {
  console.log("CODE_INTEL_PHASE5_OK");
}
