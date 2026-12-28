import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHttpServer } from "../http.mjs";
import { VERSION } from "../indexer.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.resolve(HERE, "../http.mjs");
const REPO_ROOT = path.resolve(HERE, "../../..");

function tempStateDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-state-"));
  return { dir, lockFile: path.join(dir, "http.lock"), logDir: path.join(dir, "logs") };
}

async function withServer(fn, options = {}) {
  const state = tempStateDir();
  const instance = createHttpServer({
    host: "127.0.0.1",
    root: REPO_ROOT,
    lockFile: state.lockFile,
    logDir: state.logDir,
    ...options,
  });
  let addresses;
  try {
    addresses = await instance.listen(0);
    await fn(addresses, { ...state, instance });
  } finally {
    await instance.close();
    fs.rmSync(state.dir, { recursive: true, force: true });
  }
}

async function waitForLines(file, count = 1, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const lines = fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
      if (lines.length >= count) return lines.map((line) => JSON.parse(line));
    } catch {
      // file may not exist yet
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${count} log line(s) in ${file}`);
}

async function rpc(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
}

test("HTTP health endpoint reports name, version and tool count", async () => {
  await withServer(async ({ healthUrl }) => {
    const response = await fetch(healthUrl);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.name, "code-intel");
    assert.equal(body.version, VERSION);
    assert.equal(body.transport, "http");
    assert.equal(body.tools, 8);
    assert.equal(body.endpoints.rpc, "POST /mcp");
  });
});

test("HTTP JSON-RPC serves initialize, tools/list and ping", async () => {
  await withServer(async ({ rpcUrl }) => {
    const init = await rpc(rpcUrl, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    });
    assert.equal(init.status, 200);
    assert.equal(init.json.result.serverInfo.name, "code-intel");
    assert.equal(init.json.result.serverInfo.version, VERSION);

    const list = await rpc(rpcUrl, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    const names = list.json.result.tools.map((tool) => tool.name);
    assert.deepEqual(names.sort(), [
      "callgraph",
      "flow",
      "impact",
      "index",
      "map",
      "stale",
      "status",
      "where",
    ]);

    const ping = await rpc(rpcUrl, { jsonrpc: "2.0", id: 3, method: "ping" });
    assert.deepEqual(ping.json, { jsonrpc: "2.0", id: 3, result: {} });
  });
});

test("HTTP tools/call status returns JSON for a project root and defaults root from server option", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-http-"));
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture", private: true }));
  try {
    await withServer(
      async ({ rpcUrl }) => {
        const explicit = await rpc(rpcUrl, {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "status", arguments: { root } },
        });
        assert.equal(explicit.status, 200);
        const explicitPayload = JSON.parse(explicit.json.result.content[0].text);
        assert.equal(explicitPayload.ok, true);
        assert.equal(explicitPayload.root, fs.realpathSync(root));

        const defaulted = await rpc(rpcUrl, {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "status", arguments: {} },
        });
        const defaultedPayload = JSON.parse(defaulted.json.result.content[0].text);
        assert.equal(defaultedPayload.ok, true);
        assert.equal(defaultedPayload.root, fs.realpathSync(root));

        const unknown = await rpc(rpcUrl, {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "missing_tool", arguments: {} },
        });
        assert.equal(unknown.json.result.isError, true);
      },
      { root },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("HTTP JSON-RPC handles batch, notifications and error paths", async () => {
  await withServer(async ({ rpcUrl, port }) => {
    const batch = await rpc(rpcUrl, [
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", method: "ping" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ]);
    assert.equal(batch.status, 200);
    assert.equal(batch.json.length, 2);
    assert.equal(batch.json[1].id, 2);

    const notification = await rpc(rpcUrl, { jsonrpc: "2.0", method: "ping" });
    assert.equal(notification.status, 202);
    assert.equal(notification.text, "");

    const parseError = await rpc(rpcUrl, "{bad json");
    assert.equal(parseError.status, 400);
    assert.equal(parseError.json.error.code, -32700);

    const invalid = await rpc(rpcUrl, { jsonrpc: "2.0", id: 9 });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error.code, -32600);

    const unknownMethod = await rpc(rpcUrl, { jsonrpc: "2.0", id: 4, method: "nope" });
    assert.equal(unknownMethod.status, 200);
    assert.equal(unknownMethod.json.error.code, -32601);

    const missing = await fetch(`http://127.0.0.1:${port}/missing`);
    assert.equal(missing.status, 404);

    const wrongMethod = await fetch(rpcUrl);
    assert.equal(wrongMethod.status, 405);

    const options = await fetch(rpcUrl, { method: "OPTIONS" });
    assert.equal(options.status, 204);

    const badHostResponse = await new Promise((resolve, reject) => {
      const body = JSON.stringify({ jsonrpc: "2.0", id: 5, method: "ping" });
      const request = http.request(
        {
          host: "127.0.0.1",
          port,
          path: "/mcp",
          method: "POST",
          headers: {
            host: "evil.example",
            "content-type": "application/json",
            "content-length": Buffer.byteLength(body),
          },
        },
        (response) => {
          response.resume();
          response.on("end", () => resolve(response.statusCode));
        },
      );
      request.on("error", reject);
      request.end(body);
    });
    assert.equal(badHostResponse, 403);
  });
});

test("ROW7_SERVER_LOCK_LOGS HTTP server locks one running instance and writes separate success, failure and issue logs", async () => {
  const state = tempStateDir();
  const first = createHttpServer({
    host: "127.0.0.1",
    root: REPO_ROOT,
    lockFile: state.lockFile,
    logDir: state.logDir,
  });
  const second = createHttpServer({
    host: "127.0.0.1",
    root: REPO_ROOT,
    lockFile: state.lockFile,
    logDir: state.logDir,
  });
  try {
    const addresses = await first.listen(0);
    const lockPayload = JSON.parse(fs.readFileSync(state.lockFile, "utf8"));
    assert.equal(lockPayload.pid, process.pid);
    assert.equal(lockPayload.name, "code-intel");
    assert.equal(typeof lockPayload.token, "string");

    await assert.rejects(
      () => second.listen(0),
      (error) => error?.code === "ELOCKED" && /already running/.test(error.message),
    );

    const health = await fetch(addresses.healthUrl);
    assert.equal(health.status, 200);
    await health.json();

    const parseError = await rpc(addresses.rpcUrl, "{bad json");
    assert.equal(parseError.status, 400);

    const missing = await fetch(`http://127.0.0.1:${addresses.port}/missing`);
    assert.equal(missing.status, 404);
    await missing.text();

    const successLogs = await waitForLines(path.join(state.logDir, "success.jsonl"));
    const failureLogs = await waitForLines(path.join(state.logDir, "failure.jsonl"));
    const issueLogs = await waitForLines(path.join(state.logDir, "issue.jsonl"));
    assert.equal(successLogs[0].status, 200);
    assert.equal(successLogs[0].path, "/health");
    assert.equal(failureLogs[0].status, 400);
    assert.equal(failureLogs[0].path, "/mcp");
    assert.match(String(failureLogs[0].error), /Parse error/);
    assert.equal(issueLogs[0].status, 404);
    assert.equal(issueLogs[0].path, "/missing");

    await first.close();
    assert.equal(fs.existsSync(state.lockFile), false, "close releases the running lock");

    // A dead pid in the lock file is stale and must not block a fresh server.
    fs.writeFileSync(state.lockFile, JSON.stringify({ pid: 2147483647, token: "stale" }));
    const third = createHttpServer({
      host: "127.0.0.1",
      root: REPO_ROOT,
      lockFile: state.lockFile,
      logDir: state.logDir,
    });
    try {
      const thirdAddresses = await third.listen(0);
      assert.ok(thirdAddresses.port > 0);
      const replaced = JSON.parse(fs.readFileSync(state.lockFile, "utf8"));
      assert.equal(replaced.pid, process.pid);
      assert.notEqual(replaced.token, "stale");
    } finally {
      await third.close();
    }
    assert.equal(fs.existsSync(state.lockFile), false);
  } finally {
    await first.close().catch(() => {});
    await second.close().catch(() => {});
    fs.rmSync(state.dir, { recursive: true, force: true });
  }
});

test("HTTP CLI entry starts on an ephemeral port and answers /health", async () => {
  const state = tempStateDir();
  const child = spawn(
    process.execPath,
    [
      SERVER_PATH,
      "--port",
      "0",
      "--root",
      REPO_ROOT,
      "--lock-file",
      state.lockFile,
      "--log-dir",
      state.logDir,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  try {
    const rpcUrl = await new Promise((resolve, reject) => {
      let buffer = "";
      const timer = setTimeout(() => reject(new Error(`CLI did not start: ${buffer}`)), 5000);
      child.stderr.on("data", (chunk) => {
        buffer += chunk.toString();
        const match = buffer.match(/listening on (http:\/\/127\.0\.0\.1:\d+\/mcp)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`CLI exited early with ${code}: ${buffer}`));
      });
    });
    const healthUrl = rpcUrl.replace(/\/mcp$/, "/health");
    const health = await fetch(healthUrl);
    const body = await health.json();
    assert.equal(health.status, 200);
    assert.equal(body.name, "code-intel");
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else {
        child.once("exit", () => resolve());
        setTimeout(() => resolve(), 2000);
      }
    });
    fs.rmSync(state.dir, { recursive: true, force: true });
  }
});
