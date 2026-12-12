#!/usr/bin/env node
/**
 * code-intel MCP server (stdio, zero npm dependencies).
 *
 * The server is a thin JSON-RPC shell around indexer.mjs. Every tool is
 * read-only on the target project; the only write is the SQLite graph under
 * <root>/.zombiecoder/code-intel/.
 */

import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { TOOL_DEFINITIONS, VERSION, runTool, toErrorPayload } from "./indexer.mjs";

export const TOOLS = TOOL_DEFINITIONS;

export async function handleRpc(request) {
  const { id, method, params } = request ?? {};

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "code-intel", version: VERSION },
      },
    };
  }
  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
  }
  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }
  if (method === "tools/call") {
    const name = params?.name;
    try {
      const result = await runTool(name, params?.arguments ?? {});
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] },
      };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(toErrorPayload(error), null, 2) }],
          isError: true,
        },
      };
    }
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
}

async function main() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  process.stderr.write(`code-intel MCP ${VERSION} (stdio)\n`);
  let chain = Promise.resolve();
  rl.on("line", (line) => {
    const text = line.trim();
    if (!text) return;
    chain = chain.then(async () => {
      let request;
      try {
        request = JSON.parse(text);
      } catch {
        process.stdout.write(
          JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n",
        );
        return;
      }
      if (request.id === undefined || request.id === null) return;
      try {
        process.stdout.write(JSON.stringify(await handleRpc(request)) + "\n");
      } catch (error) {
        process.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: request.id,
            error: { code: -32603, message: String(error?.message ?? error) },
          }) + "\n",
        );
      }
    });
  });
  await new Promise((resolve) => rl.on("close", resolve));
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    process.stderr.write(`fatal: ${error?.stack ?? error}\n`);
    process.exit(1);
  });
}
