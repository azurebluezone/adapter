#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "../shared/client.mjs";
import { buildPdf } from "./fixtures.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-reader-selfcheck-"));
const file = path.join(dir, "selfcheck.pdf");
fs.writeFileSync(file, buildPdf(["Selfcheck page one", "Selfcheck page two"]));

const client = await startServer(path.join(import.meta.dirname, "server.mjs"), { timeoutMs: 30000 });
let failures = 0;
const checks = [
  ["pdf_info", { path: file }, (r) => assert.equal(r.pages, 2)],
  ["pdf_read", { path: file, pages: "1" }, (r) => assert.match(r.pages[0].text, /Selfcheck page one/)],
  ["pdf_search", { path: file, query: "page two" }, (r) => assert.equal(r.matches[0].page, 2)],
];
try {
  const init = await client.request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "pdf-reader-selfcheck", version: "1" },
  });
  assert.equal(init.serverInfo.name, "pdf-reader");
  const list = await client.request("tools/list", {});
  assert.equal(list.tools.length, 3);
  for (const [name, args, check] of checks) {
    try {
      check(await client.callTool(name, args));
      console.log(`ok   ${name}`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL ${name}: ${error?.message ?? error}`);
    }
  }
} finally {
  await client.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`tools=3 live=FAIL failures=${failures}`);
  process.exit(1);
}
console.log("tools=3 live=ok");
