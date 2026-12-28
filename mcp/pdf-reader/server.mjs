#!/usr/bin/env node
/**
 * pdf-reader MCP server (stdio, zero npm dependencies).
 *
 * Reads any PDF as data: metadata, text per page and search. Uses the OS-native
 * poppler tools (pdfinfo, pdftotext) when present and falls back to a small
 * built-in parser over PDF streams (node:zlib) so the tool still answers on a
 * machine without poppler.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import readline from "node:readline";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const VERSION = "0.1.0";
const MAX_CHARS = 400_000;
const TOOL_TIMEOUT_MS = 20_000;
const MAX_BUFFER = 64 * 1024 * 1024;

function expandHome(value) {
  const text = String(value ?? "").trim();
  if (text === "~") return os.homedir();
  if (text.startsWith("~/")) return path.join(os.homedir(), text.slice(2));
  return text;
}

function resolveInput(value, label = "path") {
  const text = expandHome(value);
  if (!text) throw new Error(`${label} is required`);
  const file = path.resolve(text);
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new Error(`${label} not found: ${file}`);
  }
  if (!stat.isFile()) throw new Error(`${label} is not a file: ${file}`);
  return { file, stat };
}

function findBinary(name, envKey) {
  const fromEnv = envKey && process.env[envKey] ? process.env[envKey] : "";
  const candidates = [];
  if (fromEnv) candidates.push(fromEnv);
  for (const dir of String(process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    candidates.push(path.join(dir, name));
  }
  candidates.push(
    path.join(os.homedir(), ".local", "bin", name),
    `/usr/bin/${name}`,
    `/usr/local/bin/${name}`,
    `/opt/homebrew/bin/${name}`,
  );
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

function run(bin, args) {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    timeout: TOOL_TIMEOUT_MS,
    maxBuffer: MAX_BUFFER,
  });
  if (result.error) throw new Error(`${path.basename(bin)}: ${result.error.message}`);
  return result;
}

export function parsePages(spec, total) {
  const text = String(spec ?? "").trim().toLowerCase();
  if (!text || text === "all") {
    return Array.from({ length: total }, (_, index) => index + 1);
  }
  const pages = new Set();
  for (const part of text.split(",").map((value) => value.trim()).filter(Boolean)) {
    const range = part.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!range) throw new Error(`invalid pages spec: ${JSON.stringify(spec)}`);
    const start = Number(range[1]);
    const end = range[2] ? Number(range[2]) : start;
    if (start < 1 || end < start) throw new Error(`invalid page range: ${part}`);
    if (total > 0 && end > total) throw new Error(`page ${end} is past the document end (${total})`);
    for (let page = start; page <= end; page += 1) pages.add(page);
  }
  return [...pages].sort((a, b) => a - b);
}

function decodePdfString(raw) {
  let out = "";
  for (let index = 0; index < raw.length; index += 1) {
    const ch = raw[index];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = raw[index + 1];
    if (next === undefined) break;
    index += 1;
    if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else if (next === "b") out += "\b";
    else if (next === "f") out += "\f";
    else if (next === "(" || next === ")" || next === "\\") out += next;
    else if (/[0-7]/.test(next)) {
      let oct = next;
      for (let k = 0; k < 2 && /[0-7]/.test(raw[index + 1] ?? ""); k += 1) oct += raw[index + 1], (index += 1);
      out += String.fromCharCode(parseInt(oct, 8));
    } else if (next === "\n" || next === "\r") {
      if (next === "\r" && raw[index + 1] === "\n") index += 1;
    } else out += next;
  }
  return out;
}

function textFromContentStream(streamText) {
  const chunks = [];
  const op = /(\((?:\\.|[^\\()])*\)\s*Tj)|(\[(?:[^\[\]\\]|\\.)*\]\s*TJ)|(T\*)/g;
  let match;
  while ((match = op.exec(streamText)) !== null) {
    if (match[1]) {
      const literal = match[1].slice(1, match[1].lastIndexOf(")"));
      chunks.push(decodePdfString(literal));
    } else if (match[2]) {
      const array = match[2];
      let text = "";
      const str = /\((?:\\.|[^\\()])*\)/g;
      let part;
      while ((part = str.exec(array)) !== null) {
        text += decodePdfString(part[0].slice(1, -1));
      }
      chunks.push(text);
    } else if (match[3]) {
      chunks.push("\n");
    }
    const tail = streamText.slice(op.lastIndex, op.lastIndex + 4);
    if (/^\s*(Td|TD|ET)/.test(tail) && !chunks.join("").endsWith("\n")) chunks.push("\n");
  }
  return chunks.join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Built-in fallback: read uncompressed or FlateDecode content streams. */
export function builtinExtract(file) {
  const buffer = fs.readFileSync(file);
  const latin1 = buffer.toString("latin1");
  const pages = [];
  const streamRe = /stream\r?\n/g;
  let match;
  while ((match = streamRe.exec(latin1)) !== null) {
    const start = match.index + match[0].length;
    const end = latin1.indexOf("endstream", start);
    if (end < 0) break;
    streamRe.lastIndex = end + 9;
    const dict = latin1.slice(Math.max(0, match.index - 600), match.index);
    if (!/\/Subtype\s*\/Image/.test(dict)) {
      let raw = buffer.subarray(start, end);
      if (/\/FlateDecode/.test(dict)) {
        try {
          raw = zlib.inflateSync(raw);
        } catch {
          try {
            raw = zlib.inflateRawSync(raw);
          } catch {
            continue;
          }
        }
      }
      const content = raw.toString("latin1");
      if (!/BT[\s\S]*ET/.test(content)) continue;
      const text = textFromContentStream(content);
      if (text) pages.push(text);
    }
  }
  const merged = pages.filter(Boolean);
  return merged.length > 0 ? merged : [""];
}

function pageCountFromBytes(file) {
  const raw = fs.readFileSync(file).toString("latin1");
  const matches = raw.match(/\/Type\s*\/Page(?!s)\b/g);
  return matches ? matches.length : 0;
}

export function extractText(file) {
  const pdftotext = findBinary("pdftotext", "PDFTOTEXT_PATH");
  if (pdftotext) {
    const result = run(pdftotext, ["-layout", "-enc", "UTF-8", file, "-"]);
    if (result.status === 0) {
      const raw = result.stdout ?? "";
      const pages = raw.split("\f");
      if (pages.length > 1 && pages[pages.length - 1].trim() === "") pages.pop();
      return { pages, backend: "pdftotext" };
    }
  }
  return { pages: builtinExtract(file), backend: "builtin" };
}

function parseInfoOutput(stdout) {
  const fields = {};
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at <= 0) continue;
    const key = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (key) fields[key] = value;
  }
  return fields;
}

export function pdfInfo(file, stat) {
  const pdfinfo = findBinary("pdfinfo", "PDFINFO_PATH");
  if (pdfinfo) {
    const result = run(pdfinfo, [file]);
    if (result.status === 0) {
      const fields = parseInfoOutput(result.stdout);
      const metadata = {};
      for (const key of ["Title", "Subject", "Keywords", "Author", "Creator", "Producer", "CreationDate", "ModDate"]) {
        if (fields[key]) metadata[key.toLowerCase()] = fields[key];
      }
      const pages = Number.parseInt(fields.Pages ?? "", 10);
      return {
        backend: "pdfinfo",
        pages: Number.isFinite(pages) ? pages : pageCountFromBytes(file),
        version: fields["PDF version"] ?? null,
        encrypted: /^yes/i.test(fields.Encrypted ?? ""),
        page_size: fields["Page size"] ?? null,
        metadata,
      };
    }
  }
  const head = fs.readFileSync(file).subarray(0, 2048).toString("latin1");
  const versionMatch = head.match(/%PDF-(\d+\.\d+)/);
  const titleMatch = head.match(/\/Title\s*\(([^)]*)\)/);
  return {
    backend: "builtin",
    pages: pageCountFromBytes(file),
    version: versionMatch ? versionMatch[1] : null,
    encrypted: /\/Encrypt\b/.test(head),
    page_size: null,
    metadata: titleMatch ? { title: decodePdfString(titleMatch[1]) } : {},
  };
}

function sliceText(pages, selected, maxChars) {
  const limit = Math.max(1, Math.min(Number(maxChars) || MAX_CHARS, 2_000_000));
  let total = 0;
  let truncated = false;
  const out = [];
  for (const pageNumber of selected) {
    let text = pages[pageNumber - 1] ?? "";
    const remaining = limit - total;
    if (remaining <= 0) {
      truncated = true;
      out.push({ page: pageNumber, text: "" });
      continue;
    }
    if (text.length > remaining) {
      text = text.slice(0, remaining);
      truncated = true;
    }
    total += text.length;
    out.push({ page: pageNumber, text });
  }
  return { pages: out, chars: total, truncated };
}

async function toolPdfInfo(args) {
  const { file, stat } = resolveInput(args?.path);
  const info = pdfInfo(file, stat);
  return {
    ok: true,
    path: file,
    bytes: stat.size,
    pages: info.pages,
    version: info.version,
    encrypted: info.encrypted,
    page_size: info.page_size,
    metadata: info.metadata,
    backend: info.backend,
  };
}

async function toolPdfRead(args) {
  const { file, stat } = resolveInput(args?.path);
  const extracted = extractText(file);
  const total = extracted.pages.length;
  const selected = parsePages(args?.pages, total);
  const sliced = sliceText(extracted.pages, selected, args?.max_chars);
  return {
    ok: true,
    path: file,
    bytes: stat.size,
    page_count: total,
    pages: sliced.pages,
    chars: sliced.chars,
    truncated: sliced.truncated,
    backend: extracted.backend,
    ...(extracted.backend === "builtin"
      ? { warning: "poppler pdftotext not found; built-in fallback extracts simple content streams only" }
      : {}),
  };
}

async function toolPdfSearch(args) {
  const { file } = resolveInput(args?.path);
  const query = String(args?.query ?? "");
  if (!query) throw new Error("query is required");
  const caseSensitive = args?.case_sensitive === true;
  const limit = Math.max(1, Math.min(Number(args?.max_results) || 50, 500));
  const extracted = extractText(file);
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches = [];
  let count = 0;
  for (let pageIndex = 0; pageIndex < extracted.pages.length; pageIndex += 1) {
    const lines = extracted.pages[pageIndex].split(/\r?\n/);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex];
      const haystack = caseSensitive ? line : line.toLowerCase();
      const at = haystack.indexOf(needle);
      if (at < 0) continue;
      count += 1;
      if (matches.length < limit) {
        const start = Math.max(0, at - 60);
        const end = Math.min(line.length, at + query.length + 60);
        matches.push({
          page: pageIndex + 1,
          line: lineIndex + 1,
          column: at + 1,
          snippet: line.slice(start, end).trim(),
        });
      }
    }
  }
  return {
    ok: true,
    path: file,
    query,
    count,
    matches,
    truncated: count > matches.length,
    backend: extracted.backend,
  };
}

export const TOOLS = [
  {
    name: "pdf_info",
    description: "Read PDF metadata and page count (OS pdfinfo preferred, built-in binary fallback).",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Path to the PDF file" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "pdf_read",
    description: "Extract text from any PDF file, optionally a page range (e.g. 1-3,5) with a character cap.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to the PDF file" },
        pages: { type: "string", description: "Page selection: all, 2, or ranges like 1-3,5 (default all)" },
        max_chars: { type: "integer", description: "Maximum characters to return (default 400000)" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "pdf_search",
    description: "Search a PDF for text and return page/line matches with snippets.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to the PDF file" },
        query: { type: "string", description: "Text to search for" },
        case_sensitive: { type: "boolean", description: "Case-sensitive search (default false)" },
        max_results: { type: "integer", description: "Maximum matches to return (default 50)" },
      },
      required: ["path", "query"],
      additionalProperties: false,
    },
  },
];

const HANDLERS = {
  pdf_info: toolPdfInfo,
  pdf_read: toolPdfRead,
  pdf_search: toolPdfSearch,
};

export async function handleRpc(request) {
  const { id, method, params } = request ?? {};
  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "pdf-reader", version: VERSION },
      },
    };
  }
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/call") {
    const name = params?.name;
    const handler = HANDLERS[name];
    if (!handler) {
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: `Error: unknown tool ${JSON.stringify(name)}` }], isError: true },
      };
    }
    try {
      const result = await handler(params?.arguments ?? {});
      return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: `Error: ${String(error?.message ?? error)}` }], isError: true },
      };
    }
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
}

async function main() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  process.stderr.write(`pdf-reader MCP ${VERSION} (stdio, zero deps)\n`);
  let chain = Promise.resolve();
  rl.on("line", (line) => {
    const text = line.trim();
    if (!text) return;
    chain = chain.then(async () => {
      let request;
      try {
        request = JSON.parse(text);
      } catch {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n");
        return;
      }
      if (request.id === undefined || request.id === null) return;
      try {
        process.stdout.write(JSON.stringify(await handleRpc(request)) + "\n");
      } catch (error) {
        process.stdout.write(
          JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32603, message: String(error?.message ?? error) } }) + "\n",
        );
      }
    });
  });
  await new Promise((resolve) => rl.on("close", resolve));
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    process.stderr.write(`fatal: ${error?.stack ?? error}\n`);
    process.exit(1);
  });
}
