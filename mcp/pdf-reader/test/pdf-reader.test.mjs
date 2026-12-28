import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "../../shared/client.mjs";
import { buildPdf } from "../fixtures.mjs";
import { TOOLS, builtinExtract, parsePages } from "../server.mjs";

const PDF_PAGES = ["Hello PDF Reader 123", "Second page Alpha"];

function writeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-reader-test-"));
  const file = path.join(dir, "fixture.pdf");
  fs.writeFileSync(file, buildPdf(PDF_PAGES));
  return { dir, file };
}

test("exposes three unique tools with object schemas", () => {
  assert.deepEqual(TOOLS.map((tool) => tool.name), ["pdf_info", "pdf_read", "pdf_search"]);
  for (const tool of TOOLS) {
    assert.equal(tool.inputSchema.type, "object", tool.name);
    assert.ok(tool.description.length > 30, `${tool.name} description`);
  }
});

test("page spec parsing handles all, ranges and rejects out of range", () => {
  assert.deepEqual(parsePages("all", 3), [1, 2, 3]);
  assert.deepEqual(parsePages("1-2,3", 3), [1, 2, 3]);
  assert.deepEqual(parsePages("2", 3), [2]);
  assert.throws(() => parsePages("4", 3), /past the document end/);
  assert.throws(() => parsePages("x", 3), /invalid pages spec/);
});

test("built-in fallback extracts text from uncompressed PDF streams", () => {
  const { dir, file } = writeFixture();
  try {
    const pages = builtinExtract(file);
    assert.equal(pages.length, 2);
    assert.match(pages[0], /Hello PDF Reader 123/);
    assert.match(pages[1], /Second page Alpha/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("stdio MCP reads info, text, page subset and search on a real PDF", async () => {
  const { dir, file } = writeFixture();
  const client = await startServer(path.join(import.meta.dirname, "..", "server.mjs"), { timeoutMs: 30000 });
  try {
    const init = await client.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "pdf-reader-test", version: "1" },
    });
    assert.equal(init.serverInfo.name, "pdf-reader");
    const list = await client.request("tools/list", {});
    assert.deepEqual(list.tools.map((tool) => tool.name).sort(), ["pdf_info", "pdf_read", "pdf_search"]);

    const info = await client.callTool("pdf_info", { path: file });
    assert.equal(info.ok, true);
    assert.equal(info.pages, 2);
    assert.equal(info.encrypted, false);
    assert.ok(["pdfinfo", "builtin"].includes(info.backend));

    const all = await client.callTool("pdf_read", { path: file });
    assert.equal(all.ok, true);
    assert.equal(all.page_count, 2);
    assert.equal(all.pages.length, 2);
    assert.match(all.pages[0].text, /Hello PDF Reader 123/);
    assert.match(all.pages[1].text, /Second page Alpha/);
    assert.ok(["pdftotext", "builtin"].includes(all.backend));

    const second = await client.callTool("pdf_read", { path: file, pages: "2", max_chars: 12 });
    assert.deepEqual(second.pages.map((page) => page.page), [2]);
    assert.equal(second.chars, 12);
    assert.equal(second.truncated, true);

    const found = await client.callTool("pdf_search", { path: file, query: "Reader" });
    assert.equal(found.ok, true);
    assert.ok(found.count >= 1);
    assert.equal(found.matches[0].page, 1);
    assert.match(found.matches[0].snippet, /Hello PDF Reader 123/);

    await assert.rejects(() => client.callTool("pdf_read", { path: path.join(dir, "missing.pdf") }), /not found/);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
