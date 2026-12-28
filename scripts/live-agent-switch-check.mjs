#!/usr/bin/env node
// Live agent-switch and regenerated-config verification.
//
//   node scripts/live-agent-switch-check.mjs --config
//   node scripts/live-agent-switch-check.mjs --live
//
// --config installs the current repository plugin into a clean self-contained
// config root, then verifies the roster agents, markdown personas, MCP servers
// and consent rules. --live starts a real `opencode serve` against that
// regenerated config, creates a session on `manu`, sends a real prompt, calls
// the session.switchAgent API to `tuhin`, sends another prompt, and proves both
// responses came from different active agents through the session messages and
// the plugin audit ledger. If the provider or auth is unavailable the check
// fails honestly; it never mocks a model. Final line: LIVE_AGENT_SWITCH_OK

import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INSTALLER = path.join(ROOT, "bin", "install.mjs");
const OPENCODE = process.env.OPENCODE_BIN ?? "opencode";
const NODE = process.execPath;
const KEEP = process.argv.includes("--keep");
const RUN_CONFIG = process.argv.includes("--config");
const RUN_LIVE = process.argv.includes("--live") || !RUN_CONFIG;
const MODEL = process.env.ZC_LIVE_MODEL ?? "opencode/deepseek-v4.1-flash-free";
const LIVE_WAIT_MS = Number(process.env.ZC_LIVE_WAIT_MS ?? 90_000);
const failures = [];

function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
}

function run(args, options = {}) {
  return spawnSync(NODE, args, {
    cwd: options.cwd ?? ROOT,
    encoding: "utf8",
    env: { ...process.env, ...(options.env ?? {}) },
    timeout: options.timeout ?? 120_000,
  });
}

function tempRoot(prefix) {
  const preferred = "/tmp/opencode";
  try {
    fs.mkdirSync(preferred, { recursive: true });
    return fs.mkdtempSync(path.join(preferred, prefix));
  } catch {
    return fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", prefix));
  }
}

async function rosterIds() {
  try {
    const mod = await import(pathToFileURL(path.join(ROOT, "src", "agents", "index.ts")).href);
    if (Array.isArray(mod.AGENT_PROFILES) && mod.AGENT_PROFILES.length > 0) {
      return mod.AGENT_PROFILES.map((profile) => profile.id);
    }
  } catch {
    /* fall through to source parsing */
  }
  const source = fs.readFileSync(path.join(ROOT, "src", "roster.ts"), "utf8");
  const block = /ALL_SPECIALIST_IDS\s*=\s*\[([\s\S]*?)\]\s*as\s*const/.exec(source);
  return block
    ? [...block[1].matchAll(/"([^"]+)"/g)].map((match) => match[1])
    : [];
}

function walk(base, prefix = "") {
  const files = new Map();
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    const rel = prefix ? path.posix.join(prefix, entry.name) : entry.name;
    const full = path.join(base, entry.name);
    if (entry.isDirectory()) {
      for (const [key, value] of walk(full, rel)) files.set(key, value);
    } else if (entry.isFile()) {
      files.set(rel, full);
    }
  }
  return files;
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function graphDiff(repoRoot, pluginRoot) {
  const expected = new Map();
  const actual = new Map();
  for (const entry of ["plugin.ts", "roster.ts", "agents", "zombie"]) {
    const repoPath = path.join(repoRoot, "src", entry);
    const pluginPath = path.join(pluginRoot, entry);
    if (!fs.existsSync(repoPath) || !fs.existsSync(pluginPath)) continue;
    const collect = (base, target) => {
      if (fs.statSync(base).isDirectory()) {
        for (const [rel, abs] of walk(base)) target.set(path.posix.join(entry, rel), abs);
      } else {
        target.set(entry, base);
      }
    };
    collect(repoPath, expected);
    collect(pluginPath, actual);
  }
  const missing = [...expected.keys()].filter((key) => !actual.has(key));
  const extra = [...actual.keys()].filter((key) => !expected.has(key));
  const changed = [...expected.keys()].filter(
    (key) => actual.has(key) && sha256(expected.get(key)) !== sha256(actual.get(key)),
  );
  return { missing, extra, changed, count: expected.size };
}

function installTempConfig(root) {
  return run(
    [
      "--experimental-strip-types",
      INSTALLER,
      "--config-dir",
      root,
      "--yes",
      "--fast",
      "--no-probe-tools",
      "--provider-url",
      "none",
      "--no-install",
      "--no-lsp",
      "--no-mcp-check",
      "--no-space-check",
    ],
    { timeout: 120_000 },
  );
}

function verifyConfig(root, ids, label) {
  const configFile = path.join(root, "opencode.json");
  const pluginRoot = path.join(root, "plugins", "zombiecoder");
  const agentDir = path.join(root, "agents");
  const expectedMcp = fs
    .readdirSync(path.join(ROOT, "mcp"), { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && fs.existsSync(path.join(ROOT, "mcp", entry.name, "server.mjs")),
    )
    .map((entry) => entry.name)
    .sort();

  let config = null;
  try {
    config = JSON.parse(fs.readFileSync(configFile, "utf8"));
  } catch (error) {
    check(`${label}: opencode.json parses`, false, String(error.message ?? error));
    return false;
  }
  check(`${label}: opencode.json parses`, true, configFile);

  const configAgents = Object.keys(config.agents ?? {}).sort();
  const expectedIds = [...ids].sort();
  const missingAgents = expectedIds.filter((id) => !configAgents.includes(id));
  const extraAgents = configAgents.filter((id) => !expectedIds.includes(id));
  check(
    `${label}: all roster agents are in opencode.json`,
    missingAgents.length === 0 && extraAgents.length === 0,
    `count=${configAgents.length}${missingAgents.length ? ` missing=${missingAgents.join(",")}` : ""}${
      extraAgents.length ? ` extra=${extraAgents.join(",")}` : ""
    }`,
  );

  const personaProblems = [];
  for (const id of ids) {
    const file = path.join(agentDir, `${id}.md`);
    if (!fs.existsSync(file)) {
      personaProblems.push(`${id}:missing-markdown`);
      continue;
    }
    const text = fs.readFileSync(file, "utf8");
    if (!text.includes(`zombiecoder-agent-profile:${id}:`)) {
      personaProblems.push(`${id}:no-profile-marker`);
    }
    if (!text.includes(`**Character lock:** Active agent`) || !text.includes(`(${id})`)) {
      personaProblems.push(`${id}:no-character-lock`);
    }
    if (!text.includes("## ZombieCoder Shared Rules (bound by plugin — do not remove)")) {
      personaProblems.push(`${id}:no-shared-rules`);
    }
  }
  const mdFiles = fs.existsSync(agentDir)
    ? fs.readdirSync(agentDir).filter((name) => name.endsWith(".md"))
    : [];
  const extraMd = mdFiles
    .map((name) => name.replace(/\.md$/, ""))
    .filter((id) => !ids.includes(id));
  check(
    `${label}: every roster agent markdown carries its persona and shared rules`,
    personaProblems.length === 0 && extraMd.length === 0,
    `${ids.length} agents${personaProblems.length ? ` problems=${personaProblems.slice(0, 4).join(",")}` : ""}${
      extraMd.length ? ` extra=${extraMd.join(",")}` : ""
    }`,
  );

  const diff = graphDiff(ROOT, pluginRoot);
  check(
    `${label}: installed plugin graph matches current repo source`,
    diff.missing.length === 0 && diff.extra.length === 0 && diff.changed.length === 0,
    `files=${diff.count}${
      diff.missing.length ? ` missing=${diff.missing.slice(0, 3).join(",")}` : ""
    }${diff.changed.length ? ` changed=${diff.changed.slice(0, 3).join(",")}` : ""}${
      diff.extra.length ? ` extra=${diff.extra.slice(0, 3).join(",")}` : ""
    }`,
  );

  const mcpServers = config.mcp?.servers ?? {};
  const missingMcp = expectedMcp.filter((name) => mcpServers[name]?.type !== "local");
  check(
    `${label}: MCP servers are registered as local`,
    missingMcp.length === 0,
    `expected=${expectedMcp.join(",")}${missingMcp.length ? ` missing=${missingMcp.join(",")}` : ""}`,
  );

  let zombie = {};
  try {
    zombie = JSON.parse(fs.readFileSync(path.join(root, "zombiecoder", "config.json"), "utf8"));
  } catch {
    /* reported by the allowlist check below */
  }
  const allow = Array.isArray(zombie.mcpAllow) ? zombie.mcpAllow : [];
  const missingAllow = expectedMcp.filter((name) => !allow.includes(name));
  check(
    `${label}: MCP allowlist covers local servers`,
    missingAllow.length === 0,
    missingAllow.length ? `missing=${missingAllow.join(",")}` : `allowed=${allow.join(",")}`,
  );

  const perms = Array.isArray(config.permissions) ? config.permissions : [];
  const open = perms.find((rule) => rule.action === "goal_contract.open");
  const close = perms.find((rule) => rule.action === "goal_contract.close");
  check(
    `${label}: goal contract consent rules ask first`,
    open?.effect === "ask" && close?.effect === "ask",
    `open=${open?.effect ?? "missing"} close=${close?.effect ?? "missing"}`,
  );

  return (
    missingAgents.length === 0 &&
    extraAgents.length === 0 &&
    personaProblems.length === 0 &&
    extraMd.length === 0 &&
    diff.missing.length === 0 &&
    diff.extra.length === 0 &&
    diff.changed.length === 0 &&
    missingMcp.length === 0 &&
    missingAllow.length === 0 &&
    open?.effect === "ask" &&
    close?.effect === "ask"
  );
}

function parseJsonOutput(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const line = trimmed
      .split("\n")
      .reverse()
      .find((entry) => entry.trim().startsWith("{"));
    if (!line) return null;
    try {
      return JSON.parse(line.trim());
    } catch {
      return null;
    }
  }
}

function api(base, args, env, options = {}) {
  const result = spawnSync(OPENCODE, ["api", "--server", base, ...args], {
    cwd: options.cwd,
    encoding: "utf8",
    env,
    timeout: options.timeout ?? 30_000,
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: String(result.stdout ?? ""),
    stderr: String(result.stderr ?? ""),
    json: parseJsonOutput(result.stdout),
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function assistantText(message) {
  return (message.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("");
}

function messageIds(messages) {
  return new Set((messages ?? []).map((message) => message.id));
}

async function rpc(base, method, env, cwd) {
  return api(
    base,
    ["POST", `/api/rpc/zombiecoder/${method}`, "-d", '{"input":{}}'],
    env,
    { cwd, timeout: 15_000 },
  );
}

async function waitForAssistant(base, sessionID, env, cwd, beforeIds, expectedAgent) {
  const deadline = Date.now() + LIVE_WAIT_MS;
  while (Date.now() < deadline) {
    const messages = api(base, ["GET", `/api/session/${sessionID}/message`], env, { cwd });
    if (messages.status === 0 && messages.json?.data) {
      const fresh = messages.json.data.filter(
        (message) =>
          message.type === "assistant" &&
          !beforeIds.has(message.id) &&
          message.agent === expectedAgent &&
          message.finish &&
          message.finish !== "tool-calls",
      );
      const done = fresh.find((message) => assistantText(message).trim().length > 0);
      if (done) return { ok: true, message: done, messages: messages.json.data };
    }
    await sleep(500);
  }
  return { ok: false, message: null, messages: [] };
}

async function runLive(ids) {
  const baseDir = tempRoot("zc-live-switch-");
  const configDir = path.join(baseDir, "config");
  const work = path.join(baseDir, "work");
  const data = path.join(baseDir, "data");
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  console.log(`temp root: ${baseDir}`);

  const install = installTempConfig(configDir);
  const installed = install.status === 0 && fs.existsSync(path.join(configDir, "opencode.json"));
  check(
    "live: installer regenerates a self-contained config root",
    installed,
    install.status === 0
      ? `exit=0 config=${configDir}`
      : `exit=${install.status} ${String(install.stderr || install.stdout).trim().slice(-240)}`,
  );
  if (!installed) return false;
  if (!verifyConfig(configDir, ids, "live-config")) return false;

  const [providerID, ...modelParts] = MODEL.split("/");
  const modelID = modelParts.join("/").split("#")[0];
  const password = crypto.randomBytes(16).toString("hex");
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    OPENCODE_CONFIG_DIR: configDir,
    XDG_DATA_HOME: data,
    OPENCODE_PASSWORD: password,
    OPENCODE_CONFIG_PROJECT_DISABLE: "1",
  };
  const logPath = path.join(baseDir, "server.log");
  const logFd = fs.openSync(logPath, "a");
  let logClosed = false;
  const child = spawn(OPENCODE, ["serve", "--port", String(port), "--hostname", "127.0.0.1"], {
    cwd: work,
    env,
    stdio: ["ignore", logFd, logFd],
  });
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });

  try {
    let ready = false;
    const readyBy = Date.now() + 45_000;
    while (Date.now() < readyBy && !exited) {
      try {
        const response = await fetch(`${base}/`, { signal: AbortSignal.timeout(2000) });
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {
        /* not listening yet */
      }
      await sleep(300);
    }
    check("live: real OpenCode server starts", ready, ready ? base : `see ${logPath}`);
    if (!ready) {
      console.log(fs.readFileSync(logPath, "utf8").slice(-800));
      return false;
    }

    const created = api(
      base,
      [
        "POST",
        "/api/session",
        "-d",
        JSON.stringify({
          title: "zc-live-agent-switch-check",
          agent: "manu",
          model: { providerID, id: modelID },
          location: { directory: work },
        }),
      ],
      env,
      { cwd: work },
    );
    const session = created.json?.data;
    check(
      "live: session is created on manu with the requested model",
      created.status === 0 &&
        Boolean(session?.id) &&
        session?.agent === "manu" &&
        session?.model?.providerID === providerID &&
        session?.model?.id === modelID,
      session?.id
        ? `session=${session.id} agent=${session.agent} model=${session.model?.providerID}/${session.model?.id}`
        : `exit=${created.status} ${created.stderr.slice(0, 200)}`,
    );
    if (!session?.id) return false;
    const sessionID = session.id;

    const firstPrompt = api(
      base,
      ["POST", `/api/session/${sessionID}/prompt`, "-d", JSON.stringify({ text: "hi" })],
      env,
      { cwd: work },
    );
    check(
      "live: first prompt is accepted",
      firstPrompt.status === 0 && Boolean(firstPrompt.json?.data?.id),
      firstPrompt.status === 0 ? `message=${firstPrompt.json?.data?.id ?? "missing"}` : firstPrompt.stderr.slice(0, 200),
    );
    const firstWait = await waitForAssistant(
      base,
      sessionID,
      env,
      work,
      messageIds([]),
      "manu",
    );
    check(
      "live: manu produces a real model response",
      firstWait.ok,
      firstWait.ok
        ? `chars=${assistantText(firstWait.message).length} model=${firstWait.message.model?.providerID}/${firstWait.message.model?.id}`
        : `no assistant reply within ${LIVE_WAIT_MS}ms`,
    );
    if (!firstWait.ok) return false;

    const status = await rpc(base, "status", env, work);
    check(
      "live: plugin RPC answers in the fresh server",
      Boolean(status.json),
      status.json
        ? `agents=${status.json.output?.agents ?? "?"} root=${status.json.output?.root ?? "?"}`
        : status.stderr.slice(0, 200) || status.stdout.slice(0, 200),
    );
    const rpcAgents = await rpc(base, "agents", env, work);
    const liveIds = (rpcAgents.json?.output?.agents ?? []).map((agent) => agent.id);
    const missingLiveIds = ids.filter((id) => !liveIds.includes(id));
    check(
      "live: fresh server loads every roster agent",
      liveIds.length === ids.length && missingLiveIds.length === 0,
      liveIds.length ? `ids=${liveIds.join(",")}` : rpcAgents.stderr.slice(0, 200) || "no ids",
    );

    const beforeSwitch = messageIds(firstWait.messages);
    const switched = api(
      base,
      [
        "POST",
        `/api/session/${sessionID}/agent`,
        "-d",
        JSON.stringify({ agent: "tuhin" }),
      ],
      env,
      { cwd: work },
    );
    const switchedSession = api(base, ["GET", `/api/session/${sessionID}`], env, { cwd: work });
    check(
      "live: session.switchAgent moves the same session to tuhin",
      switched.status === 0 && switchedSession.json?.data?.agent === "tuhin",
      `exit=${switched.status} agent=${switchedSession.json?.data?.agent ?? "missing"}${
        switched.stderr ? ` ${switched.stderr.slice(0, 160)}` : ""
      }`,
    );
    if (switched.status !== 0 || switchedSession.json?.data?.agent !== "tuhin") return false;

    const secondPrompt = api(
      base,
      ["POST", `/api/session/${sessionID}/prompt`, "-d", JSON.stringify({ text: "hi" })],
      env,
      { cwd: work },
    );
    check(
      "live: second prompt is accepted after the switch",
      secondPrompt.status === 0 && Boolean(secondPrompt.json?.data?.id),
      secondPrompt.status === 0 ? `message=${secondPrompt.json?.data?.id ?? "missing"}` : secondPrompt.stderr.slice(0, 200),
    );
    const secondWait = await waitForAssistant(
      base,
      sessionID,
      env,
      work,
      beforeSwitch,
      "tuhin",
    );
    check(
      "live: tuhin produces a real model response after the switch",
      secondWait.ok,
      secondWait.ok
        ? `chars=${assistantText(secondWait.message).length} model=${secondWait.message.model?.providerID}/${secondWait.message.model?.id}`
        : `no assistant reply within ${LIVE_WAIT_MS}ms`,
    );
    if (!secondWait.ok) return false;

    const allMessages = api(base, ["GET", `/api/session/${sessionID}/message`], env, { cwd: work });
    const rows = allMessages.json?.data ?? [];
    const selected = rows.find(
      (message) => message.type === "agent-switched" && message.agent === "tuhin" && message.previous === "manu",
    );
    check(
      "live: session transcript records the manu to tuhin switch",
      Boolean(selected),
      selected ? `id=${selected.id} previous=${selected.previous} agent=${selected.agent}` : "no agent-switched row",
    );
    const assistantAgents = rows
      .filter((message) => message.type === "assistant")
      .map((message) => message.agent);
    check(
      "live: transcript carries one response attributed to each agent",
      assistantAgents.includes("manu") && assistantAgents.includes("tuhin"),
      `assistant agents=${assistantAgents.join(",")}`,
    );

    const auditFile = path.join(work, ".zombiecoder", ".state", "audit.jsonl");
    const auditRows = fs.existsSync(auditFile)
      ? fs
          .readFileSync(auditFile, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            try {
              return JSON.parse(line);
            } catch {
              return null;
            }
          })
          .filter(Boolean)
      : [];
    const sessionRows = auditRows.filter((row) => row.sessionID === sessionID);
    const contexts = sessionRows.filter((row) => row.kind === "context");
    const manuContext = contexts.find((row) => row.agent === "manu");
    const tuhinContext = contexts.find((row) => row.agent === "tuhin");
    const ordered = contexts.findIndex((row) => row.agent === "manu") <
      contexts.findIndex((row) => row.agent === "tuhin") &&
      contexts.some((row) => row.agent === "manu") &&
      contexts.some((row) => row.agent === "tuhin");
    const personaOk = [manuContext, tuhinContext].every(
      (row) => row && row.personaSource === "system" && row.personaEnforced === true,
    );
    check(
      "live: audit ledger shows manu then tuhin with enforced roster personas",
      ordered && personaOk,
      contexts.length
        ? contexts
            .map(
              (row) =>
                `${row.agent}:${row.routeKey ?? "?"}:persona=${row.personaSource ?? "?"}/${row.personaEnforced ?? "?"}`,
            )
            .join(" -> ")
        : `no context rows in ${auditFile}`,
    );
    const requestAgents = [
      ...new Set(
        sessionRows
          .filter((row) => row.kind === "model.request" && row.agent)
          .map((row) => row.agent),
      ),
    ];
    check(
      "live: model requests ran under both agents",
      requestAgents.includes("manu") && requestAgents.includes("tuhin"),
      `model.request agents=${requestAgents.join(",")}`,
    );
    const answerAgents = [
      ...new Set(
        sessionRows
          .filter((row) => row.kind === "agent.route.answer" && row.agent)
          .map((row) => row.agent),
      ),
    ];
    check(
      "live: route answers exist for both agents",
      answerAgents.includes("manu") && answerAgents.includes("tuhin"),
      `agent.route.answer agents=${answerAgents.join(",")}`,
    );

    console.log(`live session: ${sessionID}`);
    console.log(`manu reply: ${assistantText(firstWait.message).slice(0, 120)}`);
    console.log(`tuhin reply: ${assistantText(secondWait.message).slice(0, 120)}`);
    return failures.length === 0;
  } finally {
    if (!exited) {
      child.kill("SIGTERM");
      const exitBy = Date.now() + 5000;
      while (!exited && Date.now() < exitBy) await sleep(100);
      if (!exited) child.kill("SIGKILL");
    }
    if (!logClosed) {
      try {
        fs.closeSync(logFd);
      } catch {
        /* ignore */
      }
      logClosed = true;
    }
    if (!KEEP) fs.rmSync(baseDir, { recursive: true, force: true });
    else console.log(`kept temp root: ${baseDir}`);
  }
}

async function runConfig(ids, { cleanup = true } = {}) {
  const root = tempRoot("zc-config-check-");
  try {
    console.log(`config root: ${root}`);
    const install = installTempConfig(root);
    const ok = install.status === 0 && fs.existsSync(path.join(root, "opencode.json"));
    check(
      "config: installer regenerates a self-contained config root",
      ok,
      install.status === 0
        ? `exit=0 root=${root}`
        : `exit=${install.status} ${String(install.stderr || install.stdout).trim().slice(-240)}`,
    );
    if (!ok) return false;
    return verifyConfig(root, ids, "config") && failures.length === 0;
  } finally {
    if (cleanup && !KEEP) fs.rmSync(root, { recursive: true, force: true });
    else if (KEEP) console.log(`kept config root: ${root}`);
  }
}

const ids = await rosterIds();
check("roster source lists all twelve agents", ids.length === 12, ids.join(","));

if (RUN_CONFIG && ids.length > 0) await runConfig(ids);
if (RUN_LIVE && ids.length > 0) await runLive(ids);

if (failures.length > 0) {
  console.error(`FAILED (${failures.length}): ${failures.join("; ")}`);
  process.exit(1);
}
console.log(`LIVE_AGENT_SWITCH_OK mode=${RUN_LIVE ? "live" : "config"}`);
