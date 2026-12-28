#!/usr/bin/env node
/**
 * Live HTTP transport check for code-intel MCP.
 *
 * Starts the real HTTP server on an ephemeral 127.0.0.1 port and drives it with
 * fetch: initialize, tools/list, tools/call status against a real project root,
 * /health, plus error paths (parse error, invalid request, unknown path,
 * method not allowed, rejected Host header).
 *
 *   node http-check.mjs                 full check, prints HTTP_MCP_OK
 *   node http-check.mjs --mode health   health endpoint only, prints HTTP_HEALTH_OK
 *   node http-check.mjs --mode call     tools/call status only, prints HTTP_CALL_OK
 */

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHttpServer } from "./http.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");

function fail(message, detail) {
  process.stderr.write(`FAIL ${message}${detail ? `\n${JSON.stringify(detail, null, 2)}\n` : "\n"}`);
  process.exitCode = 1;
  throw new Error(message);
}

async function postJson(url, body, headers = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json, text, headers: response.headers };
}

function requestWithHost(port, hostHeader) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" });
    const request = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/mcp",
        method: "POST",
        headers: {
          host: hostHeader,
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
}

async function main() {
  const argv = process.argv.slice(2);
  const modeIndex = argv.indexOf("--mode");
  const mode = modeIndex >= 0 ? argv[modeIndex + 1] : "all";
  if (!["all", "health", "call"].includes(mode)) {
    process.stderr.write(`unknown --mode ${JSON.stringify(mode)}\n`);
    process.exitCode = 1;
    return;
  }

  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "code-intel-check-"));
  const instance = createHttpServer({
    host: "127.0.0.1",
    root: REPO_ROOT,
    lockFile: path.join(stateDir, "http.lock"),
    logDir: path.join(stateDir, "logs"),
  });
  const addresses = await instance.listen(0);
  const rpcUrl = addresses.rpcUrl;
  const healthUrl = addresses.healthUrl;

  try {
    if (mode === "all" || mode === "health") {
      const health = await fetch(healthUrl);
      const body = await health.json();
      if (health.status !== 200 || body.ok !== true || body.name !== "code-intel") {
        fail("health endpoint failed", { status: health.status, body });
      }
      if (!(body.tools >= 8) || body.transport !== "http") {
        fail("health payload missing transport or tool count", body);
      }
      process.stdout.write("HTTP_HEALTH_OK\n");
      if (mode === "health") return;
    }

    if (mode === "all" || mode === "call") {
      const call = await postJson(rpcUrl, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "status", arguments: { root: REPO_ROOT } },
      });
      if (call.status !== 200 || !call.json?.result?.content?.[0]?.text) {
        fail("tools/call status failed", call);
      }
      const toolPayload = JSON.parse(call.json.result.content[0].text);
      if (toolPayload.ok !== true || toolPayload.root !== REPO_ROOT) {
        fail("tools/call status payload unexpected", toolPayload);
      }
      process.stdout.write("HTTP_CALL_OK\n");
      if (mode === "call") return;
    }

    const init = await postJson(rpcUrl, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    });
    if (
      init.status !== 200 ||
      init.json?.result?.serverInfo?.name !== "code-intel" ||
      !init.json?.result?.serverInfo?.version
    ) {
      fail("initialize failed", init);
    }
    process.stdout.write("HTTP_INIT_OK\n");

    const list = await postJson(rpcUrl, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    const names = (list.json?.result?.tools ?? []).map((tool) => tool.name);
    for (const required of ["index", "where", "impact", "map", "flow", "callgraph", "stale", "status"]) {
      if (!names.includes(required)) fail(`tools/list missing ${required}`, names);
    }
    process.stdout.write("HTTP_TOOLS_OK\n");

    const ping = await postJson(rpcUrl, { jsonrpc: "2.0", id: 4, method: "ping" });
    if (ping.status !== 200 || !ping.json?.result) fail("ping failed", ping);

    const parseError = await postJson(rpcUrl, "{not json");
    if (parseError.status !== 400 || parseError.json?.error?.code !== -32700) {
      fail("parse error path failed", parseError);
    }

    const badRequest = await postJson(rpcUrl, { jsonrpc: "2.0", id: 5 });
    if (badRequest.status !== 400 || badRequest.json?.error?.code !== -32600) {
      fail("invalid request path failed", badRequest);
    }

    const unknownMethod = await postJson(rpcUrl, { jsonrpc: "2.0", id: 6, method: "nope" });
    if (unknownMethod.status !== 200 || unknownMethod.json?.error?.code !== -32601) {
      fail("unknown method path failed", unknownMethod);
    }

    const missingRoute = await fetch(new URL("/missing", rpcUrl));
    if (missingRoute.status !== 404) fail("404 path failed", { status: missingRoute.status });

    const wrongMethod = await fetch(rpcUrl);
    if (wrongMethod.status !== 405) fail("405 path failed", { status: wrongMethod.status });

    const badHost = await requestWithHost(addresses.port, "evil.example");
    if (badHost !== 403) fail("host header guard failed", { status: badHost });

    process.stdout.write("HTTP_ERRORS_OK\n");
    process.stdout.write("HTTP_MCP_OK\n");
  } finally {
    await instance.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  if (!process.exitCode) {
    process.stderr.write(`FAIL ${error?.stack ?? error}\n`);
    process.exitCode = 1;
  }
});
