#!/usr/bin/env node
/**
 * code-intel MCP HTTP transport (zero npm dependencies).
 *
 * The stdio server (server.mjs) and this HTTP transport call the same
 * `handleRpc` function, so both surfaces expose the identical tool set.
 * The server is stateless: every JSON-RPC request is one HTTP POST to /mcp.
 *
 * Default bind: 127.0.0.1 (loopback only), default port 7331.
 *
 *   POST /mcp     JSON-RPC 2.0 request (single object or batch array)
 *   GET  /health  server name, version, tool count and endpoints
 */

import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { VERSION } from "./indexer.mjs";
import { TOOLS, handleRpc } from "./server.mjs";

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 7331;
export const MAX_BODY_BYTES = 1_000_000;

const RPC_PATH = "/mcp";
const HEALTH_PATH = "/health";
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const HELP = `code-intel MCP HTTP transport (${VERSION})

Usage:
  node http.mjs [options]

Options:
  --port <n>         Listen port (default: CODE_INTEL_HTTP_PORT or ${DEFAULT_PORT}; 0 = ephemeral)
  --host <ip>        Bind address (default: ${DEFAULT_HOST}, loopback only)
  --root <path>      Default project root when a tools/call argument omits root
  --lock-file <path> Running-instance lock file (default: CODE_INTEL_HTTP_LOCK or <root>/.code-intel/http.lock)
  --log-dir <path>   Separate success/failure/issue JSONL logs (default: CODE_INTEL_HTTP_LOG_DIR or <root>/.code-intel/logs)
  --help             Show this help

Endpoints:
  POST /mcp       JSON-RPC 2.0 (initialize, tools/list, tools/call, ping)
  GET  /health    { ok, name, version, transport, tools, endpoints }

While running, the server holds the lock file and writes success.jsonl, failure.jsonl
and issue.jsonl under the log directory. A second instance on the same lock fails fast.

Loopback bind refuses requests whose Host header is not localhost/127.0.0.1/[::1].
`;

function parseArgs(argv) {
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      flags.help = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (!["port", "host", "root", "lock-file", "log-dir"].includes(key)) {
        throw new Error(`unknown option --${key}`);
      }
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`--${key} needs a value`);
      }
      flags[key] = value;
      index += 1;
      continue;
    }
    throw new Error(`unexpected argument ${JSON.stringify(arg)}`);
  }
  return flags;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function sendEmpty(res, status, extraHeaders = {}) {
  res.writeHead(status, { "cache-control": "no-store", ...extraHeaders });
  res.end();
}

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      req.resume();
      reject(error);
    };
    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        fail(Object.assign(new Error("payload too large"), { status: 413, code: "PAYLOAD_TOO_LARGE" }));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", fail);
  });
}

function invalidRequest(id, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code: -32600, message } };
}

function hostAllowed(req, loopbackOnly) {
  if (!loopbackOnly) return true;
  const header = req.headers.host;
  if (!header) return false;
  let hostname;
  try {
    hostname = new URL(`http://${header}`).hostname;
  } catch {
    return false;
  }
  return LOOPBACK_HOSTNAMES.has(hostname);
}

async function handleRpcPayload(payload, defaultRoot) {
  if (Array.isArray(payload)) {
    if (payload.length === 0) return { status: 400, body: invalidRequest(null, "Empty batch") };
    const responses = [];
    for (const item of payload) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        responses.push(invalidRequest(null, "Invalid Request"));
        continue;
      }
      const response = await handleSingle(item, defaultRoot);
      if (response !== null) responses.push(response);
    }
    return { status: 200, body: responses };
  }
  if (
    !payload ||
    typeof payload !== "object" ||
    payload.jsonrpc !== "2.0" ||
    typeof payload.method !== "string"
  ) {
    return {
      status: 400,
      body: invalidRequest(payload && typeof payload === "object" ? payload.id : null, "Invalid Request"),
    };
  }
  const response = await handleSingle(payload, defaultRoot);
  if (response === null) return { status: 202, body: null };
  return { status: 200, body: response };
}

async function handleSingle(request, defaultRoot) {
  if (request.jsonrpc !== "2.0" || typeof request.method !== "string") {
    return invalidRequest(request.id, "Invalid Request");
  }
  const isNotification = request.id === undefined;
  const params = request.params && typeof request.params === "object" ? request.params : {};
  if (
    request.method === "tools/call" &&
    defaultRoot &&
    params.name &&
    params.arguments &&
    typeof params.arguments === "object" &&
    params.arguments.root === undefined
  ) {
    request = {
      ...request,
      params: { ...params, arguments: { ...params.arguments, root: defaultRoot } },
    };
  }
  try {
    const response = await handleRpc(request);
    if (isNotification) return null;
    return response;
  } catch (error) {
    if (isNotification) return null;
    return {
      jsonrpc: "2.0",
      id: request.id ?? null,
      error: { code: -32603, message: String(error?.message ?? error) },
    };
  }
}

const LOG_FILES = Object.freeze({
  success: "success.jsonl",
  failure: "failure.jsonl",
  issue: "issue.jsonl",
});

function resolveStatePaths(defaultRoot, options = {}) {
  const base = defaultRoot || process.cwd();
  const lockFile = path.resolve(
    options.lockFile ?? process.env.CODE_INTEL_HTTP_LOCK ?? path.join(base, ".code-intel", "http.lock"),
  );
  const logDir = path.resolve(
    options.logDir ?? process.env.CODE_INTEL_HTTP_LOG_DIR ?? path.join(base, ".code-intel", "logs"),
  );
  return { lockFile, logDir };
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

async function acquireServerLock(lockFile, info) {
  await fs.mkdir(path.dirname(lockFile), { recursive: true });
  const token = randomUUID();
  const payload = JSON.stringify(
    { ...info, token, pid: process.pid, startedAt: new Date().toISOString() },
    null,
    2,
  );
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await fs.open(lockFile, "wx", 0o644);
      try {
        await handle.writeFile(payload, "utf8");
      } finally {
        await handle.close();
      }
      return { lockFile, token };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      let existing = null;
      try {
        existing = JSON.parse(await fs.readFile(lockFile, "utf8"));
      } catch {
        existing = null;
      }
      if (existing && processAlive(Number(existing.pid))) {
        const locked = new Error(
          `another code-intel HTTP server is already running (pid ${existing.pid}, lock ${lockFile})`,
        );
        locked.code = "ELOCKED";
        locked.pid = existing.pid;
        locked.lockFile = lockFile;
        throw locked;
      }
      await fs.rm(lockFile, { force: true });
    }
  }
  const error = new Error(`could not acquire code-intel HTTP lock ${lockFile}`);
  error.code = "ELOCKED";
  throw error;
}

async function releaseServerLock(lock) {
  if (!lock?.lockFile) return;
  try {
    let current = null;
    try {
      current = JSON.parse(await fs.readFile(lock.lockFile, "utf8"));
    } catch {
      current = null;
    }
    if (!current || current.token === lock.token) {
      await fs.rm(lock.lockFile, { force: true });
    }
  } catch {
    // Lock cleanup must never hide the server shutdown.
  }
}

function classifyLogBucket(status, payload) {
  if (status >= 500 || status === 403 || status === 404 || status === 405 || status === 413 || status === 429) {
    return "issue";
  }
  if (status >= 400) return "failure";
  if (Array.isArray(payload)) {
    return payload.some(
      (item) => item && typeof item === "object" && (item.error || item.result?.isError === true),
    )
      ? "failure"
      : "success";
  }
  if (payload && typeof payload === "object") {
    if (payload.error) return "failure";
    if (payload.result?.isError === true) return "failure";
  }
  return "success";
}

async function appendServerLog(logDir, bucket, entry) {
  try {
    const key = Object.prototype.hasOwnProperty.call(LOG_FILES, bucket) ? bucket : "issue";
    await fs.mkdir(logDir, { recursive: true });
    await fs.appendFile(path.join(logDir, LOG_FILES[key]), `${JSON.stringify(entry)}\n`, "utf8");
  } catch {
    // Logging is best-effort; a disk problem must not fail the HTTP response.
  }
}

export function createHttpServer(options = {}) {
  const host = options.host ?? DEFAULT_HOST;
  const defaultRoot = options.root ?? process.env.ZOMBIECODER_PROJECT_ROOT ?? null;
  const loopbackOnly = LOOPBACK_HOSTNAMES.has(host);
  const { lockFile, logDir } = resolveStatePaths(defaultRoot, options);
  let lock = null;

  const server = http.createServer(async (req, res) => {
    let requestPath = "/";
    try {
      requestPath = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      requestPath = req.url ?? "/";
    }
    const reply = (status, payload, extraHeaders = {}) => {
      if (payload === null) sendEmpty(res, status, extraHeaders);
      else sendJson(res, status, payload, extraHeaders);
      const errorText =
        payload && typeof payload === "object"
          ? payload.error
            ? typeof payload.error === "string"
              ? payload.error
              : payload.error.message ?? JSON.stringify(payload.error)
            : payload.result?.isError === true
              ? "tool error"
              : undefined
          : undefined;
      void appendServerLog(logDir, classifyLogBucket(status, payload), {
        at: new Date().toISOString(),
        method: req.method,
        path: requestPath,
        status,
        ...(errorText ? { error: errorText } : {}),
      });
    };
    try {
      if (!hostAllowed(req, loopbackOnly)) {
        reply(403, { ok: false, error: "host not allowed" });
        return;
      }
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? host}`);
      const pathname = url.pathname;

      if (pathname === HEALTH_PATH) {
        if (req.method !== "GET" && req.method !== "HEAD") {
          reply(405, null, { allow: "GET, HEAD" });
          return;
        }
        const payload = {
          ok: true,
          name: "code-intel",
          version: VERSION,
          transport: "http",
          tools: TOOLS.length,
          endpoints: { rpc: `POST ${RPC_PATH}`, health: `GET ${HEALTH_PATH}` },
        };
        if (req.method === "HEAD") {
          reply(200, null, { "content-type": "application/json; charset=utf-8" });
          return;
        }
        reply(200, payload);
        return;
      }

      if (pathname === RPC_PATH) {
        if (req.method === "OPTIONS") {
          reply(204, null, { allow: "POST, OPTIONS" });
          return;
        }
        if (req.method !== "POST") {
          reply(
            405,
            { ok: false, error: "method not allowed; this endpoint is stateless POST JSON-RPC" },
            { allow: "POST, OPTIONS" },
          );
          return;
        }
        let raw;
        try {
          raw = await readBody(req);
        } catch (error) {
          const status = error?.status ?? 400;
          reply(status, {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: String(error?.message ?? error) },
          });
          return;
        }
        let payload;
        try {
          payload = JSON.parse(raw);
        } catch {
          reply(400, {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error" },
          });
          return;
        }
        const result = await handleRpcPayload(payload, defaultRoot);
        reply(result.status, result.body);
        return;
      }

      reply(404, {
        ok: false,
        error: "not found",
        endpoints: { rpc: `POST ${RPC_PATH}`, health: `GET ${HEALTH_PATH}` },
      });
    } catch (error) {
      const failure = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32603, message: String(error?.message ?? error) },
      };
      if (!res.headersSent) {
        reply(500, failure);
      } else {
        res.end();
        void appendServerLog(logDir, "issue", {
          at: new Date().toISOString(),
          method: req.method,
          path: requestPath,
          status: res.statusCode,
          error: String(error?.message ?? error),
        });
      }
    }
  });

  return {
    server,
    host,
    defaultRoot,
    lockFile,
    logDir,
    async listen(port = DEFAULT_PORT) {
      lock = await acquireServerLock(lockFile, {
        name: "code-intel",
        version: VERSION,
        host,
        port,
      });
      try {
        await new Promise((resolve, reject) => {
          const onError = (error) => {
            server.off("listening", onListening);
            reject(error);
          };
          const onListening = () => {
            server.off("error", onError);
            resolve();
          };
          server.once("error", onError);
          server.once("listening", onListening);
          server.listen(port, host);
        });
      } catch (error) {
        await releaseServerLock(lock);
        lock = null;
        throw error;
      }
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      const urlHost = host.includes(":") ? `[${host}]` : host;
      return {
        port: actualPort,
        rpcUrl: `http://${urlHost}:${actualPort}${RPC_PATH}`,
        healthUrl: `http://${urlHost}:${actualPort}${HEALTH_PATH}`,
      };
    },
    async close() {
      await new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      });
      await releaseServerLock(lock);
      lock = null;
    },
  };
}

async function main() {
  let flags;
  try {
    flags = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
    return;
  }
  if (flags.help) {
    process.stdout.write(HELP);
    return;
  }
  const port =
    flags.port !== undefined
      ? Number(flags.port)
      : Number(process.env.CODE_INTEL_HTTP_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    process.stderr.write("--port must be an integer between 0 and 65535\n");
    process.exitCode = 1;
    return;
  }
  const instance = createHttpServer({
    host: flags.host ?? DEFAULT_HOST,
    root: flags.root,
    ...(flags["lock-file"] ? { lockFile: flags["lock-file"] } : {}),
    ...(flags["log-dir"] ? { logDir: flags["log-dir"] } : {}),
  });
  let addresses;
  try {
    addresses = await instance.listen(port);
  } catch (error) {
    if (error?.code === "EADDRINUSE") {
      process.stderr.write(
        `port ${port} is already in use; pass --port <n> or set CODE_INTEL_HTTP_PORT\n`,
      );
    } else if (error?.code === "ELOCKED") {
      process.stderr.write(`locked: ${error.message}\n`);
    } else {
      process.stderr.write(`fatal: ${error?.stack ?? error}\n`);
    }
    process.exitCode = 1;
    return;
  }
  process.stderr.write(
    `code-intel MCP ${VERSION} (http) listening on ${addresses.rpcUrl} health ${addresses.healthUrl}\n`,
  );
  const shutdown = async () => {
    await instance.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  await new Promise(() => {});
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    process.stderr.write(`fatal: ${error?.stack ?? error}\n`);
    process.exit(1);
  });
}
