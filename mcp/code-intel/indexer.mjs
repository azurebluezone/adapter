#!/usr/bin/env node
/**
 * code-intel Phases 1-4: bounded scanner, sha256, incremental SQLite graph,
 * syntactic TypeScript/JavaScript parsing and a convention-aware Laravel/PHP
 * layer with Mermaid map/flow/callgraph output, CLI queries and a static HTML
 * report.
 *
 * Rules:
 * - Read-only on the target project. Only paths, names, line numbers and hashes
 *   are stored; source text is never written to the database.
 * - Deterministic: the graph hash is sha256 over sorted (path, file hash,
 *   parser version), so the same tree and parser produce the same hash.
 * - No network, no external server.
 *
 * The precision is syntactic plus convention. PHP adds namespaces/classes/
 * methods, PSR-4 imports, Laravel routes (including `prefix(...)->group(...)`,
 * middleware chains and resources), Eloquent relationships and table names.
 * Phase 4 adds Blade views, JS fetch/axios route requests, config/env usage
 * edges and middleware/table/view flow layers. Dynamic dispatch,
 * service-container binding and Blade component classes remain out of scope.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import {
  PHP_PARSER_VERSION,
  detectPhpProject,
  parsePhp,
  resolveClassPath,
  resolvePhpClassFqn,
  shortName,
} from "./php.mjs";
import {
  BLADE_PARSER_VERSION,
  bladeViewName,
  bladeViewPath,
  parseBlade,
} from "./blade.mjs";

export const VERSION = "0.5.1";
export const SCHEMA_VERSION = "1";
export const JS_FALLBACK_PARSER_VERSION = "2";
export const PARSER_NAME = "typescript+js-fallback+php+blade";
export const PRECISION = "syntactic+convention";
export const DB_RELATIVE = path.join(".zombiecoder", "code-intel", "graph.sqlite");
export const MAX_FILES = 5000;
export const MAX_FILE_BYTES = 1024 * 1024;

const CODE_EXTENSIONS = new Map([
  [".ts", "typescript"],
  [".tsx", "typescript"],
  [".mts", "typescript"],
  [".cts", "typescript"],
  [".js", "javascript"],
  [".jsx", "javascript"],
  [".mjs", "javascript"],
  [".cjs", "javascript"],
  [".php", "php"],
]);

const IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  ".zombiecoder",
  ".opencode",
  ".cache",
  ".next",
  ".nuxt",
  "dist",
  "build",
  "out",
  "out-test",
  "coverage",
  ".venv",
  "venv",
  "target",
  "vendor",
  ".idea",
  ".vscode",
  "tmp",
  "temp",
  "sessions",
]);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  language TEXT NOT NULL,
  parser TEXT NOT NULL,
  parser_version TEXT NOT NULL,
  error TEXT
);
CREATE TABLE IF NOT EXISTS nodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  name_path TEXT NOT NULL,
  file TEXT NOT NULL,
  line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  extra TEXT
);
CREATE INDEX IF NOT EXISTS idx_nodes_name ON nodes(name);
CREATE INDEX IF NOT EXISTS idx_nodes_file ON nodes(file);
CREATE TABLE IF NOT EXISTS edges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  src INTEGER NOT NULL,
  dst INTEGER NOT NULL,
  kind TEXT NOT NULL,
  file TEXT NOT NULL,
  line INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_edges_dst ON edges(dst);
CREATE INDEX IF NOT EXISTS idx_edges_src ON edges(src);
CREATE INDEX IF NOT EXISTS idx_edges_file ON edges(file);
`;

export class CodeIntelError extends Error {
  constructor(code, message, hint) {
    super(message);
    this.name = "CodeIntelError";
    this.code = code;
    this.hint = hint;
  }
}

export function toErrorPayload(error) {
  if (error instanceof CodeIntelError) {
    return {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        ...(error.hint ? { hint: error.hint } : {}),
      },
    };
  }
  return { ok: false, error: { code: "INTERNAL", message: String(error?.message ?? error) } };
}

function loadSqlite() {
  try {
    const require = createRequire(import.meta.url);
    const sqlite = require("node:sqlite");
    if (!sqlite?.DatabaseSync) throw new Error("DatabaseSync missing");
    return sqlite.DatabaseSync;
  } catch {
    throw new CodeIntelError(
      "SQLITE_UNAVAILABLE",
      "node:sqlite is not available in this Node.js runtime",
      "Use Node.js >=22.13 or >=23.4, where node:sqlite is unflagged.",
    );
  }
}

export function resolveRoot(input) {
  const raw = String(input || process.env.ZOMBIECODER_PROJECT_ROOT || process.cwd()).trim();
  let real;
  try {
    real = fs.realpathSync(path.resolve(raw));
  } catch {
    throw new CodeIntelError("ROOT_INVALID", `root does not exist: ${path.resolve(raw)}`);
  }
  if (!fs.statSync(real).isDirectory()) {
    throw new CodeIntelError("ROOT_INVALID", `root is not a directory: ${real}`);
  }
  const home = (() => {
    try {
      return fs.realpathSync(os.homedir());
    } catch {
      return os.homedir();
    }
  })();
  const normalized = real.split(path.sep).join("/");
  if (real === home || real === path.parse(real).root) {
    throw new CodeIntelError("ROOT_REFUSED", "refusing to index the home directory or filesystem root");
  }
  if (/(^|\/)\.config\/opencode$/.test(normalized) || /(^|\/)\.opencode$/.test(normalized)) {
    throw new CodeIntelError("ROOT_REFUSED", "refusing to index the OpenCode install root");
  }
  const markers = ["package.json", "composer.json", "artisan", ".git", ".zombiecoder"];
  if (!markers.some((marker) => fs.existsSync(path.join(real, marker)))) {
    throw new CodeIntelError(
      "ROOT_INVALID",
      `root has no project marker (${markers.join(", ")}): ${real}`,
    );
  }
  return real;
}

function databasePath(root) {
  return path.join(root, DB_RELATIVE);
}

function openStore(root) {
  const DatabaseSync = loadSqlite();
  const dbPath = databasePath(root);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare("PRAGMA journal_mode = WAL").get();
  } catch {
    // WAL is an optimization, not a correctness requirement.
  }
  db.exec(SCHEMA);
  return { db, dbPath };
}

function openExistingStore(root) {
  const dbPath = databasePath(root);
  if (!fs.existsSync(dbPath)) return { db: null, dbPath };
  const DatabaseSync = loadSqlite();
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare("PRAGMA journal_mode = WAL").get();
  } catch {
    // ignore
  }
  return { db, dbPath };
}

function readMeta(db) {
  const rows = db.prepare("SELECT key, value FROM meta").all();
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

function setMeta(db, key, value) {
  db.prepare(
    "INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, String(value));
}

function countRows(db, table) {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
  return Number(row.n);
}

function chunks(items, size) {
  const out = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

function placeholders(n) {
  return Array.from({ length: n }, () => "?").join(",");
}

function asBool(value) {
  return value === true || value === "true" || value === 1 || value === "1";
}

function asInt(value, fallback, min, max) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new CodeIntelError("BAD_ARGUMENT", `expected an integer between ${min} and ${max}`);
  }
  return number;
}

export function scanProject(root, { maxFiles = MAX_FILES } = {}) {
  const files = [];
  let truncated = false;
  const stack = [root];
  const seenDirs = new Set();
  while (stack.length > 0 && !truncated) {
    const dir = stack.pop();
    let realDir;
    try {
      realDir = fs.realpathSync(dir);
    } catch {
      continue;
    }
    if (seenDirs.has(realDir)) continue;
    seenDirs.add(realDir);
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) {
        truncated = true;
        break;
      }
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const extension = path.extname(entry.name).toLowerCase();
      const lowerName = entry.name.toLowerCase();
      const language = lowerName.endsWith(".blade.php") ? "blade" : CODE_EXTENSIONS.get(extension);
      if (!language) continue;
      if (entry.name.endsWith(".min.js")) continue;
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (stat.size > MAX_FILE_BYTES) {
        // Hashing a huge file would make the index slow; record a stable
        // size/mtime fingerprint and mark the file as skipped.
        files.push({
          rel: path.relative(root, full).split(path.sep).join("/"),
          abs: full,
          language,
          size: stat.size,
          mtime_ms: Math.round(stat.mtimeMs),
          hash: createHash("sha256").update(`too-large:${stat.size}:${Math.round(stat.mtimeMs)}`).digest("hex"),
          error: "FILE_TOO_LARGE",
        });
        continue;
      }
      const buffer = fs.readFileSync(full);
      files.push({
        rel: path.relative(root, full).split(path.sep).join("/"),
        abs: full,
        language,
        size: stat.size,
        mtime_ms: Math.round(stat.mtimeMs),
        hash: createHash("sha256").update(buffer).digest("hex"),
        error: null,
      });
    }
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return { files, truncated };
}

export function scanCurrent(root, maxFiles = MAX_FILES) {
  return scanProject(root, { maxFiles });
}

/**
 * TypeScript is optional in Phase 2. A Laravel or plain PHP project has no
 * node_modules, and refusing to index it would be a dead end. When the compiler
 * is absent, the dependency-free JS/TS scanner below records top-level
 * declarations, class methods and imports; PHP and Blade files keep their
 * dedicated parsers.
 */
function tryLoadTypeScript(root) {
  try {
    const require = createRequire(path.join(root, "package.json"));
    const ts = require("typescript");
    if (!ts || typeof ts.createSourceFile !== "function" || typeof ts.version !== "string") {
      return null;
    }
    return ts;
  } catch {
    return null;
  }
}

function scriptKind(ts, rel) {
  if (rel.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (rel.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (rel.endsWith(".js") || rel.endsWith(".mjs") || rel.endsWith(".cjs")) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function lineOf(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function endLineOf(sourceFile, node) {
  const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
  return Math.max(end, lineOf(sourceFile, node));
}

function hasExport(ts, node) {
  const modifiers = node.modifiers;
  return Boolean(
    modifiers && modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword),
  );
}

function collectDeclarations(ts, sourceFile) {
  const nodes = [];
  const localByName = new Map();

  const add = (name, type, node, namePath, exported) => {
    const entry = {
      type,
      name,
      name_path: namePath,
      line: lineOf(sourceFile, node),
      end_line: endLineOf(sourceFile, node),
      extra: { exported: Boolean(exported), kind: ts.SyntaxKind[node.kind] },
    };
    nodes.push(entry);
    if (!localByName.has(name)) localByName.set(name, entry);
    return entry;
  };

  const visit = (node, scope) => {
    if (ts.isFunctionDeclaration(node)) {
      const name = node.name?.text ?? "default";
      const namePath = scope ? `${scope}.${name}` : name;
      add(name, "function", node, namePath, hasExport(ts, node));
      if (node.body) visit(node.body, namePath);
      return;
    }
    if (ts.isClassDeclaration(node)) {
      const name = node.name?.text ?? "default";
      const namePath = scope ? `${scope}.${name}` : name;
      add(name, "class", node, namePath, hasExport(ts, node));
      for (const member of node.members) {
        if (ts.isConstructorDeclaration(member)) {
          add("constructor", "constructor", member, `${namePath}.constructor`, false);
          if (member.body) visit(member.body, `${namePath}.constructor`);
        } else if (
          (ts.isMethodDeclaration(member) ||
            ts.isGetAccessorDeclaration(member) ||
            ts.isSetAccessorDeclaration(member)) &&
          member.name &&
          ts.isIdentifier(member.name)
        ) {
          const memberPath = `${namePath}.${member.name.text}`;
          add(member.name.text, "method", member, memberPath, false);
          if (member.body) visit(member.body, memberPath);
        } else if (
          (ts.isPropertyDeclaration(member) || ts.isPropertySignature(member)) &&
          member.name &&
          ts.isIdentifier(member.name)
        ) {
          add(member.name.text, "property", member, `${namePath}.${member.name.text}`, false);
        }
      }
      return;
    }
    if (ts.isInterfaceDeclaration(node)) {
      const name = node.name.text;
      const namePath = scope ? `${scope}.${name}` : name;
      add(name, "interface", node, namePath, hasExport(ts, node));
      for (const member of node.members) {
        if (
          (ts.isPropertySignature(member) || ts.isMethodSignature(member)) &&
          member.name &&
          ts.isIdentifier(member.name)
        ) {
          add(
            member.name.text,
            ts.isMethodSignature(member) ? "method" : "property",
            member,
            `${namePath}.${member.name.text}`,
            false,
          );
        }
      }
      return;
    }
    if (ts.isTypeAliasDeclaration(node)) {
      const name = node.name.text;
      add(name, "type", node, scope ? `${scope}.${name}` : name, hasExport(ts, node));
      return;
    }
    if (ts.isEnumDeclaration(node)) {
      const name = node.name.text;
      const namePath = scope ? `${scope}.${name}` : name;
      add(name, "enum", node, namePath, hasExport(ts, node));
      for (const member of node.members) {
        if (ts.isIdentifier(member.name)) {
          add(member.name.text, "enum_member", member, `${namePath}.${member.name.text}`, false);
        }
      }
      return;
    }
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) continue;
        const name = declaration.name.text;
        const isFunction =
          declaration.initializer &&
          (ts.isArrowFunction(declaration.initializer) ||
            ts.isFunctionExpression(declaration.initializer));
        const namePath = scope ? `${scope}.${name}` : name;
        add(name, isFunction ? "function" : "variable", declaration, namePath, hasExport(ts, node));
        if (isFunction && declaration.initializer.body) {
          visit(declaration.initializer.body, namePath);
        }
      }
      return;
    }
    if (ts.isModuleDeclaration(node) && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      add(name, "namespace", node, scope ? `${scope}.${name}` : name, hasExport(ts, node));
      return;
    }
    if (ts.isExportAssignment(node)) {
      add("default", "export", node, scope ? `${scope}.default` : "default", true);
      return;
    }
    ts.forEachChild(node, (child) => visit(child, scope));
  };

  for (const statement of sourceFile.statements) visit(statement, "");
  return { nodes, localByName };
}

function collectImports(ts, sourceFile) {
  const imports = [];
  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (!statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const module = statement.moduleSpecifier.text;
      const line = lineOf(sourceFile, statement);
      const bindings = [];
      const clause = statement.importClause;
      if (clause) {
        if (clause.name) bindings.push({ local: clause.name.text, imported: "default", kind: "default" });
        const named = clause.namedBindings;
        if (named) {
          if (ts.isNamespaceImport(named)) {
            bindings.push({ local: named.name.text, imported: "*", kind: "namespace" });
          } else if (ts.isNamedImports(named)) {
            for (const element of named.elements) {
              bindings.push({
                local: element.name.text,
                imported: element.propertyName?.text ?? element.name.text,
                kind: "named",
              });
            }
          }
        }
      }
      imports.push({ module, line, bindings });
      continue;
    }
    if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      const bindings = [];
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          bindings.push({
            local: element.propertyName?.text ?? element.name.text,
            imported: element.name.text,
            kind: "reexport",
          });
        }
      }
      if (bindings.length > 0) {
        imports.push({
          module: statement.moduleSpecifier.text,
          line: lineOf(sourceFile, statement),
          bindings,
          reexport: true,
        });
      }
    }
  }
  return imports;
}

function isCallLike(ts, node) {
  let current = node;
  if (ts.isPropertyAccessExpression(current.parent) && current.parent.name === current) {
    current = current.parent;
  }
  const parent = current.parent;
  return Boolean(
    parent &&
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.expression === current,
  );
}

function isReferenceIdentifier(ts, node) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isQualifiedName(parent) && parent.right === node) return false;
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) {
    return false;
  }
  if (ts.isExportSpecifier(parent) || ts.isImportEqualsDeclaration(parent)) return false;
  if (ts.isLabeledStatement(parent) && parent.label === node) return false;
  if (ts.isBreakOrContinueStatement(parent) && parent.label === node) return false;
  if (ts.isTypeParameterDeclaration(parent) && parent.name === node) return false;
  if (ts.isJsxAttribute(parent) && parent.name === node) return false;
  const namedParents = [
    ts.isFunctionDeclaration,
    ts.isClassDeclaration,
    ts.isInterfaceDeclaration,
    ts.isTypeAliasDeclaration,
    ts.isEnumDeclaration,
    ts.isEnumMember,
    ts.isVariableDeclaration,
    ts.isParameter,
    ts.isBindingElement,
    ts.isPropertyDeclaration,
    ts.isPropertySignature,
    ts.isMethodDeclaration,
    ts.isMethodSignature,
    ts.isGetAccessorDeclaration,
    ts.isSetAccessorDeclaration,
    ts.isConstructorDeclaration,
  ];
  if (namedParents.some((check) => check(parent)) && parent.name === node) return false;
  return true;
}

function collectReferences(ts, sourceFile, importMap, localByName) {
  const references = [];
  const seen = new Set();

  const add = (name, line, call, namespace) => {
    const key = `${name}:${line}:${call ? "call" : "ref"}:${namespace ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    references.push({ name, line, call, namespace: namespace ?? null });
  };

  const visit = (node) => {
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      if (parent && ts.isPropertyAccessExpression(parent) && parent.name === node) {
        const expression = parent.expression;
        if (ts.isIdentifier(expression) && importMap.get(expression.text)?.kind === "namespace") {
          add(node.text, lineOf(sourceFile, node), isCallLike(ts, parent), expression.text);
        }
        return;
      }
      if (
        (importMap.has(node.text) || localByName.has(node.text)) &&
        isReferenceIdentifier(ts, node)
      ) {
        add(node.text, lineOf(sourceFile, node), isCallLike(ts, node), null);
      }
      return;
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return references;
}

function maskCodeForScan(text) {
  return String(text ?? "")
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (match) => " ".repeat(match.length));
}

/**
 * Find literal browser HTTP calls (`fetch`, axios, jQuery) and Laravel route
 * name references in JavaScript/TypeScript. Only same-origin paths are kept:
 * external URLs cannot be mapped to a project route without guessing.
 */
function lineIndexFor(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\n") starts.push(index + 1);
  }
  return (position) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (starts[mid] <= position) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
}

/**
 * Return the index just past the closing paren of a call whose opening paren
 * is at `openIndex`. Strings are skipped so a paren inside a literal cannot
 * end the scan early. This keeps one call's options from leaking into the next
 * statement's `method:` literal.
 */
function callArgumentsEnd(text, openIndex) {
  let depth = 0;
  let index = openIndex;
  while (index < text.length) {
    const char = text[index];
    if (char === '"' || char === "'" || char === "`") {
      const quote = char;
      index += 1;
      while (index < text.length) {
        if (text[index] === "\\") {
          index += 2;
          continue;
        }
        if (text[index] === quote) break;
        index += 1;
      }
    } else if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
    index += 1;
  }
  return Math.min(text.length, openIndex + 400);
}

function collectWebCalls(text, lineFor) {
  const masked = maskCodeForScan(text);
  const httpCalls = [];
  const routeRefs = [];
  const seenCalls = new Set();
  const seenRoutes = new Set();
  const addCall = (method, rawPath, position) => {
    const pathValue = String(rawPath ?? "").trim();
    if (!pathValue.startsWith("/") || pathValue.startsWith("//")) return;
    // A template literal with interpolation is runtime data, not a static path.
    if (pathValue.includes("${")) return;
    const clean = pathValue.split("?")[0].split("#")[0];
    if (!clean) return;
    const line = lineFor(position);
    const key = `${method.toUpperCase()} ${clean}:${line}`;
    if (seenCalls.has(key)) return;
    seenCalls.add(key);
    httpCalls.push({ method: method.toUpperCase(), path: clean, line });
  };

  let match;
  const fetchRe = /\bfetch\s*\(\s*(['"`])([^'"`]+)\1/g;
  while ((match = fetchRe.exec(masked)) !== null) {
    const openIndex = masked.indexOf("(", match.index);
    const argumentsEnd = openIndex === -1 ? fetchRe.lastIndex : callArgumentsEnd(masked, openIndex);
    const tail = masked.slice(fetchRe.lastIndex, argumentsEnd);
    const methodMatch = /method\s*:\s*(['"`])([A-Za-z]+)\1/i.exec(tail);
    addCall(methodMatch ? methodMatch[2] : "GET", match[2], match.index);
  }
  const axiosRe = /\baxios\.(get|post|put|patch|delete|head|options)\s*\(\s*(['"`])([^'"`]+)\2/g;
  while ((match = axiosRe.exec(masked)) !== null) addCall(match[1], match[3], match.index);
  const jqueryRe = /\$\.(get|post|getJSON)\s*\(\s*(['"`])([^'"`]+)\2/g;
  while ((match = jqueryRe.exec(masked)) !== null) {
    addCall(match[1].toLowerCase() === "getjson" ? "GET" : match[1], match[3], match.index);
  }
  const ajaxRe =
    /\$\.ajax\s*\(\s*\{[^}]*?url\s*:\s*(['"`])([^'"`]+)\1[^}]*?(?:method|type)\s*:\s*(['"`])([A-Za-z]+)\3/gs;
  while ((match = ajaxRe.exec(masked)) !== null) addCall(match[4], match[2], match.index);

  const routeRe = /\broute\s*\(\s*(['"`])([^'"`]+)\1/g;
  while ((match = routeRe.exec(masked)) !== null) {
    const name = match[2].trim();
    if (!name || name.includes("${")) continue;
    const line = lineFor(match.index);
    const key = `${name}:${line}`;
    if (seenRoutes.has(key)) continue;
    seenRoutes.add(key);
    routeRefs.push({ name, line });
  }
  return { httpCalls, routeRefs };
}

function parseTypeScriptFile(ts, file) {
  const result = {
    nodes: [],
    imports: [],
    references: [],
    routes: [],
    relations: [],
    httpCalls: [],
    routeRefs: [],
    localByName: new Map(),
    importMap: new Map(),
    parser: "typescript",
    error: file.error ?? null,
  };
  if (file.error) return result;
  let text;
  try {
    text = fs.readFileSync(file.abs, "utf8");
  } catch {
    result.error = "READ_ERROR";
    return result;
  }
  let sourceFile;
  try {
    sourceFile = ts.createSourceFile(file.rel, text, ts.ScriptTarget.Latest, true, scriptKind(ts, file.rel));
  } catch (error) {
    result.error = `PARSE_ERROR: ${String(error?.message ?? error)}`;
    return result;
  }
  const declarations = collectDeclarations(ts, sourceFile);
  result.nodes = declarations.nodes;
  result.localByName = declarations.localByName;
  result.imports = collectImports(ts, sourceFile);
  for (const imported of result.imports) {
    for (const binding of imported.bindings) {
      result.importMap.set(binding.local, {
        module: imported.module,
        imported: binding.imported,
        kind: binding.kind,
        line: imported.line,
      });
    }
  }
  result.references = collectReferences(ts, sourceFile, result.importMap, result.localByName);
  const web = collectWebCalls(
    text,
    (position) => sourceFile.getLineAndCharacterOfPosition(position).line + 1,
  );
  result.httpCalls = web.httpCalls;
  result.routeRefs = web.routeRefs;
  return result;
}

// Dependency-free JS/TS fallback.
//
// The installed code-intel server runs from `npm install --omit=dev`, so the
// target project usually has no local `typescript` package (a Laravel app is
// the common case). Refusing to index JS/TS made `where("previewFile")` return
// "found: false" even when the function existed in the file. This scanner masks
// comments, strings and regex literals, then records top-level declarations,
// class methods, imports and references to names the file declares or imports.
// It never guesses types, dynamic dispatch or runtime values.
const REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);

// A "/" starts a regex literal only where a value can start: after an operator,
// opening bracket or a keyword. After an identifier, digit, ")" or "]" it is a
// division, so a normal expression is never masked.
function regexCanStartAfter(out) {
  let index = out.length - 1;
  while (index >= 0 && /\s/.test(out[index])) index -= 1;
  if (index < 0) return true;
  const previous = out[index];
  if (/[\w$]/.test(previous)) {
    let start = index;
    while (start >= 0 && /[\w$]/.test(out[start])) start -= 1;
    return REGEX_PREFIX_KEYWORDS.has(out.slice(start + 1, index + 1));
  }
  return /[([{,;:=!&|?~^<>]/.test(previous);
}

// Returns the index just past the closing "/" and flags, or -1 when the literal
// does not terminate on the same line (then it was a division, not a regex).
function regexLiteralEnd(text, start) {
  let index = start + 1;
  let inClass = false;
  while (index < text.length) {
    const char = text[index];
    if (char === "\n" || char === "\r") return -1;
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) {
      index += 1;
      while (index < text.length && /[a-z]/i.test(text[index])) index += 1;
      return index;
    }
    index += 1;
  }
  return -1;
}

function maskJsForScan(text) {
  let out = "";
  let index = 0;
  const length = text.length;
  while (index < length) {
    const char = text[index];
    const next = text[index + 1];
    if (char === "/" && next === "/") {
      while (index < length && text[index] !== "\n") {
        out += " ";
        index += 1;
      }
      continue;
    }
    if (char === "/" && next === "*") {
      out += "  ";
      index += 2;
      while (index < length && !(text[index] === "*" && text[index + 1] === "/")) {
        out += text[index] === "\n" ? "\n" : " ";
        index += 1;
      }
      if (index < length) {
        out += "  ";
        index += 2;
      }
      continue;
    }
    if (char === "/" && regexCanStartAfter(out)) {
      const end = regexLiteralEnd(text, index);
      if (end > index) {
        for (let cursor = index; cursor < end; cursor += 1) out += " ";
        index = end;
        continue;
      }
    }
    if (char === '"' || char === "'" || char === "`") {
      const quote = char;
      out += " ";
      index += 1;
      while (index < length) {
        if (text[index] === "\\") {
          out += "  ";
          index += 2;
          continue;
        }
        if (text[index] === quote) {
          out += " ";
          index += 1;
          break;
        }
        // A normal string cannot span lines. If it has not closed by the end of
        // the line, the opening quote was data (for example inside a regex or
        // a misdetected literal); stop masking at the newline so one stray
        // quote can never hide the rest of the file.
        if (quote !== "`" && text[index] === "\n") break;
        out += text[index] === "\n" ? "\n" : " ";
        index += 1;
      }
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

function matchBrace(text, openIndex) {
  if (openIndex < 0) return -1;
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    const char = text[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function parseJsImportClause(raw) {
  const clause = String(raw ?? "").trim();
  const bindings = [];
  const defaultMatch = /^([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(clause);
  if (defaultMatch) bindings.push({ local: defaultMatch[1], imported: "default", kind: "default" });
  const namespace = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(clause);
  if (namespace) bindings.push({ local: namespace[1], imported: "*", kind: "namespace" });
  const named = /\{([\s\S]*?)\}/.exec(clause);
  if (named) {
    for (const part of named[1].split(",")) {
      const piece = part.trim();
      if (!piece) continue;
      const match = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(piece);
      if (!match) continue;
      bindings.push({ local: match[2] || match[1], imported: match[1], kind: "named" });
    }
  }
  return bindings;
}

function parseJavaScriptFallback(file) {
  const result = {
    nodes: [],
    imports: [],
    references: [],
    routes: [],
    relations: [],
    httpCalls: [],
    routeRefs: [],
    localByName: new Map(),
    importMap: new Map(),
    parser: "js-fallback",
    error: file.error ?? null,
  };
  if (file.error) return result;
  let text;
  try {
    text = fs.readFileSync(file.abs, "utf8");
  } catch {
    result.error = "READ_ERROR";
    return result;
  }
  const masked = maskJsForScan(text);
  const lineFor = lineIndexFor(masked);
  const declarationNames = new Set();
  const addNode = (name, type, nameIndex, kind, exported, scope = "") => {
    const brace = masked.indexOf("{", nameIndex);
    const segment = brace >= 0 ? masked.slice(nameIndex, brace) : "";
    const close =
      brace >= 0 && !segment.includes(";") && brace - nameIndex < 4000
        ? matchBrace(masked, brace)
        : -1;
    const node = {
      type,
      name,
      name_path: scope ? `${scope}.${name}` : name,
      line: lineFor(nameIndex),
      end_line: close >= 0 ? lineFor(close) : lineFor(nameIndex),
      extra: { exported: Boolean(exported), kind },
    };
    result.nodes.push(node);
    if (!result.localByName.has(name)) result.localByName.set(name, node);
    declarationNames.add(nameIndex);
    return node;
  };

  const classRanges = [];
  const classRe = /^[ \t]*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/gm;
  let match;
  while ((match = classRe.exec(masked)) !== null) {
    const name = match[1];
    const nameIndex = match.index + match[0].lastIndexOf(name);
    addNode(name, "class", nameIndex, "ClassDeclaration", /export\b/.test(match[0]));
    const brace = masked.indexOf("{", nameIndex);
    const close = brace >= 0 ? matchBrace(masked, brace) : -1;
    if (brace >= 0 && close > brace) classRanges.push({ name, start: brace + 1, end: close });
  }

  const functionRe = /^[ \t]*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/gm;
  while ((match = functionRe.exec(masked)) !== null) {
    const name = match[1];
    addNode(
      name,
      "function",
      match.index + match[0].lastIndexOf(name),
      "FunctionDeclaration",
      /export\b/.test(match[0]),
    );
  }

  const interfaceRe = /^[ \t]*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/gm;
  while ((match = interfaceRe.exec(masked)) !== null) {
    const name = match[1];
    addNode(
      name,
      "interface",
      match.index + match[0].lastIndexOf(name),
      "InterfaceDeclaration",
      /export\b/.test(match[0]),
    );
  }

  const typeRe = /^[ \t]*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/gm;
  while ((match = typeRe.exec(masked)) !== null) {
    const name = match[1];
    addNode(
      name,
      "type",
      match.index + match[0].lastIndexOf(name),
      "TypeAliasDeclaration",
      /export\b/.test(match[0]),
    );
  }

  const variableRe = /^[ \t]*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/gm;
  while ((match = variableRe.exec(masked)) !== null) {
    const name = match[1];
    const nameIndex = match.index + match[0].lastIndexOf(name);
    const tail = masked.slice(variableRe.lastIndex, variableRe.lastIndex + 160);
    const isFunction =
      /^\s*(?:async\s+)?(?:function\b|(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>)/.test(tail);
    addNode(
      name,
      isFunction ? "function" : "variable",
      nameIndex,
      isFunction ? "FunctionExpression" : "VariableDeclaration",
      /export\b/.test(match[0]),
    );
  }

  const keywordMethods = new Set([
    "if", "for", "while", "switch", "catch", "function", "return", "typeof",
    "new", "do", "else", "try", "with", "await", "yield",
  ]);
  for (const range of classRanges) {
    const body = masked.slice(range.start, range.end);
    const methodRe =
      /^[ \t]*(?:(?:async|static|get|set|public|private|protected|readonly|override)\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm;
    while ((match = methodRe.exec(body)) !== null) {
      const name = match[1];
      if (keywordMethods.has(name)) continue;
      const type = name === "constructor" ? "constructor" : "method";
      addNode(
        name,
        type,
        range.start + match.index + match[0].lastIndexOf(name),
        name === "constructor" ? "ConstructorDeclaration" : "MethodDeclaration",
        false,
        range.name,
      );
    }
    const propertyFnRe =
      /^[ \t]*(?:static\s+)?([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/gm;
    while ((match = propertyFnRe.exec(body)) !== null) {
      const name = match[1];
      addNode(
        name,
        "method",
        range.start + match.index + match[0].lastIndexOf(name),
        "ArrowFunction",
        false,
        range.name,
      );
    }
  }

  const importRanges = [];
  const importFromRe = /\bimport\s+([^;'"]+?)\s+from\s+(['"])([^'"]+)\2/g;
  while ((match = importFromRe.exec(text)) !== null) {
    const line = lineFor(match.index);
    const bindings = parseJsImportClause(match[1]);
    result.imports.push({ module: match[3], line, bindings });
    for (const binding of bindings) {
      result.importMap.set(binding.local, {
        module: match[3],
        imported: binding.imported,
        kind: binding.kind,
        line,
      });
    }
    importRanges.push([match.index, match.index + match[0].length]);
  }
  const sideEffectRe = /\bimport\s+(['"])([^'"]+)\1/g;
  while ((match = sideEffectRe.exec(text)) !== null) {
    const line = lineFor(match.index);
    result.imports.push({ module: match[2], line, bindings: [] });
    importRanges.push([match.index, match.index + match[0].length]);
  }
  const requireRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*(['"])([^'"]+)\2\s*\)/g;
  while ((match = requireRe.exec(text)) !== null) {
    const line = lineFor(match.index);
    const binding = { local: match[1], imported: "default", kind: "default" };
    result.imports.push({ module: match[3], line, bindings: [binding] });
    result.importMap.set(binding.local, {
      module: match[3],
      imported: "default",
      kind: "default",
      line,
    });
    importRanges.push([match.index, match.index + match[0].length]);
  }
  const requireDestructureRe =
    /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\s*\(\s*(['"])([^'"]+)\2\s*\)/g;
  while ((match = requireDestructureRe.exec(text)) !== null) {
    const line = lineFor(match.index);
    const bindings = [];
    for (const part of match[1].split(",")) {
      const piece = part.trim();
      if (!piece) continue;
      const alias = /^([A-Za-z_$][\w$]*)(?:\s*:\s*([A-Za-z_$][\w$]*))?$/.exec(piece);
      if (!alias) continue;
      bindings.push({ local: alias[2] || alias[1], imported: alias[1], kind: "named" });
    }
    if (bindings.length) {
      result.imports.push({ module: match[3], line, bindings });
      for (const binding of bindings) {
        result.importMap.set(binding.local, {
          module: match[3],
          imported: binding.imported,
          kind: binding.kind,
          line,
        });
      }
    }
    importRanges.push([match.index, match.index + match[0].length]);
  }
  const exportFromRe = /\bexport\s+(?:\*|\{([^}]*)\})\s+from\s+(['"])([^'"]+)\2/g;
  while ((match = exportFromRe.exec(text)) !== null) {
    const line = lineFor(match.index);
    const bindings = [];
    if (match[1]) {
      for (const part of match[1].split(",")) {
        const piece = part.trim();
        if (!piece) continue;
        const alias = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(piece);
        if (!alias) continue;
        bindings.push({ local: alias[2] || alias[1], imported: alias[1], kind: "reexport" });
      }
    }
    result.imports.push({ module: match[3], line, bindings, reexport: true });
    importRanges.push([match.index, match.index + match[0].length]);
  }

  const seen = new Set();
  const tokenRe = /[A-Za-z_$][\w$]*/g;
  const inImportRange = (index) => importRanges.some(([start, end]) => index >= start && index < end);
  while ((match = tokenRe.exec(masked)) !== null) {
    const name = match[0];
    if (declarationNames.has(match.index) || inImportRange(match.index)) continue;
    if (!result.importMap.has(name) && !result.localByName.has(name)) continue;
    let before = match.index - 1;
    while (before >= 0 && /\s/.test(masked[before])) before -= 1;
    if (before >= 0 && masked[before] === ".") continue;
    let after = tokenRe.lastIndex;
    while (after < masked.length && /\s/.test(masked[after])) after += 1;
    if (masked[after] === ":") continue;
    const call = masked[after] === "(";
    const line = lineFor(match.index);
    const key = `${name}:${line}:${call ? "call" : "ref"}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.references.push({ name, line, call, namespace: null });
    if (result.references.length >= 4000) break;
  }

  const web = collectWebCalls(text, lineFor);
  result.httpCalls = web.httpCalls;
  result.routeRefs = web.routeRefs;
  result.nodes.sort((a, b) => a.line - b.line || a.name_path.localeCompare(b.name_path));
  return result;
}

function emptyParse(parser, error) {
  return {
    nodes: [],
    imports: [],
    references: [],
    routes: [],
    relations: [],
    views: [],
    configs: [],
    envs: [],
    routeRefs: [],
    httpCalls: [],
    importMap: new Map(),
    localClasses: new Set(),
    localByName: new Map(),
    parser,
    error,
  };
}

function parseFile(ts, file) {
  if (file.language === "php") {
    if (file.error) return emptyParse("php", file.error);
    let text;
    try {
      text = fs.readFileSync(file.abs, "utf8");
    } catch {
      return emptyParse("php", "READ_ERROR");
    }
    return parsePhp(file.rel, text);
  }
  if (file.language === "blade") {
    if (file.error) return emptyParse("blade", file.error);
    let text;
    try {
      text = fs.readFileSync(file.abs, "utf8");
    } catch {
      return emptyParse("blade", "READ_ERROR");
    }
    try {
      return parseBlade(file.rel, text);
    } catch (error) {
      return emptyParse("blade", `BLADE_PARSE_ERROR: ${String(error?.message ?? error)}`);
    }
  }
  if (!ts) return parseJavaScriptFallback(file);
  return parseTypeScriptFile(ts, file);
}

function computeGraphHash(files, parserVersion) {
  const digest = createHash("sha256");
  for (const file of [...files].sort((a, b) => a.rel.localeCompare(b.rel))) {
    digest.update(file.rel);
    digest.update("\0");
    digest.update(file.hash);
    digest.update("\0");
    digest.update(parserVersion);
    digest.update("\n");
  }
  return digest.digest("hex");
}

function snakeCase(value) {
  return String(value ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase();
}

/** Laravel's default table name for a model class, without guessing a schema. */
function pluralTable(className) {
  const snake = snakeCase(className);
  if (!snake) return null;
  if (snake.endsWith("y") && !/[aeiou]y$/.test(snake)) return `${snake.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/.test(snake)) return `${snake}es`;
  return `${snake}s`;
}

function normalizeUri(uri) {
  const value = String(uri ?? "")
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
  return value.startsWith("/") ? value : `/${value}`;
}

function uriSegments(uri) {
  return normalizeUri(uri).split("/").filter(Boolean);
}

/** Match `/users/{id}` against `/users/42`; literal segments must be equal. */
function uriMatches(routeUri, requestPath) {
  const route = uriSegments(routeUri);
  const request = uriSegments(requestPath);
  if (route.length !== request.length) return false;
  for (let index = 0; index < route.length; index += 1) {
    const segment = route[index];
    if (/^\{.*\}$/.test(segment) || segment === "*") continue;
    if (segment !== request[index]) return false;
  }
  return true;
}

function deleteFilesData(db, rels) {
  if (rels.length === 0) return;
  const nodeIds = [];
  for (const group of chunks(rels, 400)) {
    const marks = placeholders(group.length);
    const rows = db.prepare(`SELECT id FROM nodes WHERE file IN (${marks})`).all(...group);
    for (const row of rows) nodeIds.push(Number(row.id));
    db.prepare(`DELETE FROM edges WHERE file IN (${marks})`).run(...group);
  }
  for (const group of chunks(nodeIds, 400)) {
    const marks = placeholders(group.length);
    db.prepare(`DELETE FROM edges WHERE src IN (${marks}) OR dst IN (${marks})`).run(...group, ...group);
  }
  for (const group of chunks(rels, 400)) {
    const marks = placeholders(group.length);
    db.prepare(`DELETE FROM nodes WHERE file IN (${marks})`).run(...group);
    db.prepare(`DELETE FROM files WHERE path IN (${marks})`).run(...group);
  }
}

function resolveImport(root, fromRel, specifier) {
  if (!specifier || (!specifier.startsWith(".") && !specifier.startsWith("/"))) return null;
  const base = path.resolve(path.dirname(path.join(root, fromRel)), specifier);
  const candidates = [];
  if (path.extname(base)) candidates.push(base);
  for (const extension of CODE_EXTENSIONS.keys()) candidates.push(base + extension);
  for (const extension of CODE_EXTENSIONS.keys()) candidates.push(path.join(base, "index" + extension));
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) {
        return path.relative(root, candidate).split(path.sep).join("/");
      }
    } catch {
      // try the next candidate
    }
  }
  return null;
}

export function indexProject({ root, force = false, maxFiles = MAX_FILES } = {}) {
  const projectRoot = resolveRoot(root);
  const scan = scanCurrent(projectRoot, maxFiles);
  const ts = tryLoadTypeScript(projectRoot);
  const phpInfo = detectPhpProject(projectRoot);
  const parserVersion = `${ts?.version ?? `js-fallback-${JS_FALLBACK_PARSER_VERSION}`}+php-${PHP_PARSER_VERSION}+blade-${BLADE_PARSER_VERSION}`;

  // A Laravel app can live below the indexed root (monorepo, fixture, package
  // test). Resolve PSR-4 from the nearest composer.json/artisan ancestor so
  // route actions and model references still map to real files.
  const appRootCache = new Map();
  const phpInfoCache = new Map([[projectRoot, phpInfo]]);
  const findPhpAppRoot = (rel) => {
    const dir = path.dirname(path.join(projectRoot, rel));
    if (appRootCache.has(dir)) return appRootCache.get(dir);
    let current = dir;
    let found = projectRoot;
    for (;;) {
      if (
        fs.existsSync(path.join(current, "composer.json")) ||
        fs.existsSync(path.join(current, "artisan"))
      ) {
        found = current;
        break;
      }
      if (current === projectRoot) break;
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    appRootCache.set(dir, found);
    return found;
  };
  const phpInfoFor = (appRoot) => {
    if (!phpInfoCache.has(appRoot)) phpInfoCache.set(appRoot, detectPhpProject(appRoot));
    return phpInfoCache.get(appRoot);
  };
  const resolvePhpTargetRel = (fromRel, fqn) => {
    const appRoot = findPhpAppRoot(fromRel);
    const classRel = resolveClassPath(appRoot, phpInfoFor(appRoot).psr4, fqn);
    if (!classRel) return null;
    const prefix = path.relative(projectRoot, appRoot).split(path.sep).join("/");
    return prefix ? `${prefix}/${classRel}` : classRel;
  };
  const { db, dbPath } = openStore(projectRoot);
  const startedAt = Date.now();
  try {
    db.exec("BEGIN");
    const existingRows = db.prepare("SELECT path, hash FROM files").all();
    const existing = new Map(existingRows.map((row) => [row.path, row.hash]));
    const priorMeta = readMeta(db);
    // A parser upgrade changes how files are read, so an unchanged hash is not
    // proof that the stored nodes are current. Reparse everything once when the
    // recorded parser version differs from the running one.
    const parserChanged =
      Boolean(priorMeta.parser_version) && priorMeta.parser_version !== parserVersion;
    const current = new Map(scan.files.map((file) => [file.rel, file]));
    const added = [];
    const changed = [];
    const removed = [];
    for (const file of scan.files) {
      if (!existing.has(file.rel)) added.push(file.rel);
      else if (existing.get(file.rel) !== file.hash) changed.push(file.rel);
    }
    for (const rel of existing.keys()) if (!current.has(rel)) removed.push(rel);

    let reparse;
    if (force || parserChanged) {
      reparse = [...current.keys()];
    } else {
      const seed = [...new Set([...added, ...changed, ...removed])];
      const reparseSet = new Set([...seed]);
      if (seed.length > 0) {
        // A file's nodes get deleted and re-inserted with new ids. Every edge
        // that pointed at one of those nodes is deleted by deleteFilesData, so
        // the file that declared the edge must be re-parsed too or its edge is
        // lost. Expand to a bounded fixed point: model -> controller ->
        // routes/web.php -> JS/Blade route references.
        const pending = new Set(seed);
        for (let round = 0; round < 5 && pending.size > 0; round += 1) {
          const ids = [];
          for (const group of chunks([...pending], 400)) {
            const rows = db
              .prepare(
                `SELECT id FROM nodes WHERE file IN (${placeholders(group.length)})`,
              )
              .all(...group);
            for (const row of rows) ids.push(Number(row.id));
          }
          const dependentFiles = new Set();
          for (const group of chunks(ids, 400)) {
            const rows = db
              .prepare(
                `SELECT DISTINCT file FROM edges WHERE dst IN (${placeholders(group.length)})`,
              )
              .all(...group);
            for (const row of rows) {
              if (row.file && current.has(row.file) && !reparseSet.has(row.file)) {
                dependentFiles.add(row.file);
              }
            }
          }
          if (dependentFiles.size === 0) break;
          pending.clear();
          for (const rel of dependentFiles) {
            reparseSet.add(rel);
            pending.add(rel);
          }
        }
      }
      reparse = [...reparseSet];
    }
    reparse.sort();
    const deleteRels = force
      ? [...existing.keys()]
      : [...new Set([...reparse, ...removed])].sort();
    if (deleteRels.length > 0) deleteFilesData(db, deleteRels);

    const parsed = new Map();
    for (const rel of reparse) {
      const file = current.get(rel);
      if (!file) continue;
      parsed.set(rel, parseFile(ts, file));
    }

    const upsertFile = db.prepare(`
      INSERT INTO files(path, hash, size, mtime_ms, language, parser, parser_version, error)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        hash = excluded.hash,
        size = excluded.size,
        mtime_ms = excluded.mtime_ms,
        language = excluded.language,
        parser = excluded.parser,
        parser_version = excluded.parser_version,
        error = excluded.error
    `);
    for (const file of scan.files) {
      const parserError = file.error ?? null;
      const parserName =
        file.language === "php"
          ? "php"
          : file.language === "blade"
            ? "blade"
            : ts
              ? "typescript"
              : "js-fallback";
      upsertFile.run(
        file.rel,
        file.hash,
        file.size,
        file.mtime_ms,
        file.language,
        parserName,
        parserVersion,
        parserError,
      );
    }

    const insertNode = db.prepare(
      "INSERT INTO nodes(type, name, name_path, file, line, end_line, extra) VALUES(?, ?, ?, ?, ?, ?, ?)",
    );
    const insertEdge = db.prepare(
      "INSERT INTO edges(src, dst, kind, file, line) VALUES(?, ?, ?, ?, ?)",
    );
    const fileIds = new Map();
    const phpRouteNodes = [];
    for (const rel of reparse) {
      const result = parsed.get(rel);
      if (!result) continue;
      const fileId = Number(
        insertNode
          .run(
            "file",
            rel,
            rel,
            rel,
            0,
            0,
            JSON.stringify({ kind: "file", language: current.get(rel)?.language ?? "unknown" }),
          )
          .lastInsertRowid,
      );
      fileIds.set(rel, fileId);
      result.fileId = fileId;
      result.nodeIdByName = new Map();
      result.nodeIdByPath = new Map();
      for (const node of result.nodes) {
        const id = Number(
          insertNode
            .run(
              node.type,
              node.name,
              node.name_path,
              rel,
              node.line,
              node.end_line,
              JSON.stringify(node.extra),
            )
            .lastInsertRowid,
        );
        if (!result.nodeIdByName.has(node.name)) result.nodeIdByName.set(node.name, id);
        if (!result.nodeIdByPath.has(node.name_path)) result.nodeIdByPath.set(node.name_path, id);
      }
      for (const route of result.routes ?? []) {
        const id = Number(
          insertNode
            .run(
              "route",
              route.nodeName,
              route.namePath,
              rel,
              route.line,
              route.line,
              JSON.stringify({
                kind: "route",
                method: route.method,
                uri: route.uri,
                name: route.name,
                action: route.action,
                resource: route.resource,
              }),
            )
            .lastInsertRowid,
        );
        phpRouteNodes.push({ rel, route, id, result });
      }
    }

    const edgeSeen = new Set();
    const addEdge = (src, dst, kind, file, line) => {
      const key = `${src}:${dst}:${kind}:${file}:${line}`;
      if (edgeSeen.has(key)) return;
      edgeSeen.add(key);
      insertEdge.run(src, dst, kind, file, line);
    };

    const fileIdFor = (rel) => {
      if (fileIds.has(rel)) return fileIds.get(rel);
      const row = db.prepare("SELECT id FROM nodes WHERE type='file' AND file=? LIMIT 1").get(rel);
      const id = row ? Number(row.id) : null;
      if (id !== null) fileIds.set(rel, id);
      return id;
    };

    const symbolIdFor = (file, name) => {
      const result = parsed.get(file);
      if (result?.nodeIdByName?.has(name)) return result.nodeIdByName.get(name);
      const row = db
        .prepare(
          "SELECT id FROM nodes WHERE file=? AND type!='file' AND (name=? OR name_path=?) ORDER BY line LIMIT 1",
        )
        .get(file, name, name);
      return row ? Number(row.id) : null;
    };

    const symbolIdByPathFor = (file, namePath) => {
      const result = parsed.get(file);
      if (result?.nodeIdByPath?.has(namePath)) return result.nodeIdByPath.get(namePath);
      const row = db
        .prepare("SELECT id FROM nodes WHERE file=? AND name_path=? ORDER BY line LIMIT 1")
        .get(file, namePath);
      return row ? Number(row.id) : null;
    };

    const syntheticNodes = new Map();
    const ensureNode = (type, namePath, file, line, extra) => {
      const key = `${type}\0${namePath}\0${file}`;
      if (syntheticNodes.has(key)) return syntheticNodes.get(key);
      const row = db
        .prepare("SELECT id FROM nodes WHERE type=? AND name_path=? AND file=? ORDER BY line LIMIT 1")
        .get(type, namePath, file);
      const id = row
        ? Number(row.id)
        : Number(
            insertNode
              .run(type, namePath, namePath, file, line, line, JSON.stringify(extra))
              .lastInsertRowid,
          );
      syntheticNodes.set(key, id);
      return id;
    };

    const viewIdFor = (name) => {
      const rel = bladeViewPath(name);
      if (!rel || !current.has(rel)) return null;
      const result = parsed.get(rel);
      if (result?.nodeIdByName?.has(name)) return result.nodeIdByName.get(name);
      const row = db
        .prepare("SELECT id FROM nodes WHERE type='view' AND file=? ORDER BY line LIMIT 1")
        .get(rel);
      return row ? Number(row.id) : null;
    };

    const routeIndex = new Map();
    for (const row of db.prepare("SELECT id, extra FROM nodes WHERE type='route'").all()) {
      let extra = {};
      try {
        extra = JSON.parse(row.extra || "{}");
      } catch {
        // keep the empty object
      }
      routeIndex.set(Number(row.id), {
        id: Number(row.id),
        method: extra.method ?? "",
        uri: extra.uri ?? "",
        name: extra.name ?? null,
      });
    }
    for (const { route, id } of phpRouteNodes) {
      routeIndex.set(id, { id, method: route.method, uri: route.uri, name: route.name });
    }
    const routeRows = [...routeIndex.values()].sort(
      (a, b) => a.uri.localeCompare(b.uri) || a.id - b.id,
    );
    const findRoute = (method, requestPath) => {
      const wanted = String(method ?? "GET").toUpperCase();
      for (const route of routeRows) {
        if (route.method !== "ANY" && route.method !== "RESOURCE" && route.method !== wanted) continue;
        if (uriMatches(route.uri, requestPath)) return route.id;
      }
      return null;
    };
    const findRouteByUri = (requestPath) => {
      for (const route of routeRows) {
        if (uriMatches(route.uri, requestPath)) return route.id;
      }
      return null;
    };
    const routeIdByName = (name) => {
      for (const route of routeRows) if (route.name === name) return route.id;
      return null;
    };

    for (const rel of reparse) {
      const result = parsed.get(rel);
      if (!result?.fileId) continue;
      for (const imported of result.imports) {
        // TypeScript/JavaScript imports are relative specifiers. PHP imports
        // are fully-qualified class names resolved through composer PSR-4.
        const targetRel =
          imported.module !== undefined
            ? resolveImport(projectRoot, rel, imported.module)
            : imported.fqn
              ? resolvePhpTargetRel(rel, imported.fqn)
              : null;
        if (!targetRel || !current.has(targetRel)) continue;
        const targetId = fileIdFor(targetRel);
        if (targetId === null) continue;
        addEdge(result.fileId, targetId, "imports", rel, imported.line);
      }
      for (const reference of result.references) {
        let targetId = null;
        if (reference.fqn) {
          const targetRel = resolvePhpTargetRel(rel, reference.fqn);
          if (targetRel && current.has(targetRel)) {
            targetId = symbolIdFor(targetRel, shortName(reference.fqn)) ?? fileIdFor(targetRel);
          }
        } else if (reference.namespace) {
          const imported = result.importMap.get(reference.namespace);
          if (imported) {
            const targetRel = resolveImport(projectRoot, rel, imported.module);
            if (targetRel && current.has(targetRel)) {
              targetId = symbolIdFor(targetRel, reference.name) ?? fileIdFor(targetRel);
            }
          }
        } else if (result.importMap.has(reference.name)) {
          const imported = result.importMap.get(reference.name);
          const targetRel = resolveImport(projectRoot, rel, imported.module);
          if (targetRel && current.has(targetRel)) {
            targetId = symbolIdFor(targetRel, imported.imported) ?? fileIdFor(targetRel);
          }
        } else if (result.localByName.has(reference.name)) {
          targetId = result.nodeIdByName.get(reference.name) ?? null;
        }
        if (targetId === null) continue;
        const kind = reference.call ? "calls" : "references";
        addEdge(result.fileId, targetId, kind, rel, reference.line);
        const ownerId = reference.fromClass
          ? result.nodeIdByName.get(reference.fromClass) ?? null
          : null;
        if (ownerId !== null) addEdge(ownerId, targetId, kind, rel, reference.line);
      }
    }

    // Laravel routes: route node -> controller class/method. The action class
    // is resolved with the routes file's own `use` map plus composer PSR-4.
    for (const { rel, route, id, result } of phpRouteNodes) {
      if (!route.action || route.action.kind === "closure" || route.action.kind === "unresolved") continue;
      const fqn = resolvePhpClassFqn(result, route.action.class);
      if (!fqn) continue;
      const targetRel = resolvePhpTargetRel(rel, fqn);
      if (!targetRel || !current.has(targetRel)) continue;
      const targetId = route.action.method
        ? symbolIdByPathFor(targetRel, `${shortName(fqn)}::${route.action.method}`) ??
          symbolIdFor(targetRel, shortName(fqn))
        : symbolIdFor(targetRel, shortName(fqn));
      if (targetId === null) continue;
      addEdge(id, targetId, "routes", rel, route.line);
    }

    // Eloquent relationships: model class -> related model class.
    for (const rel of reparse) {
      const result = parsed.get(rel);
      if (!result?.fileId) continue;
      for (const relation of result.relations ?? []) {
        const fqn = resolvePhpClassFqn(result, relation.target);
        if (!fqn) continue;
        const targetRel = resolvePhpTargetRel(rel, fqn);
        if (!targetRel || !current.has(targetRel)) continue;
        const sourceId = result.nodeIdByName.get(relation.sourceClass) ?? null;
        const targetId = symbolIdFor(targetRel, shortName(fqn));
        if (sourceId === null || targetId === null) continue;
        addEdge(sourceId, targetId, "relates", rel, relation.line);
      }
    }

    // Phase 4: views, config/env keys, tables, middleware and browser HTTP
    // calls. Every edge points at a real file:line; an unresolved target is
    // skipped instead of guessed.
    for (const rel of reparse) {
      const result = parsed.get(rel);
      if (!result?.fileId) continue;
      const isBlade = current.get(rel)?.language === "blade";
      const baseId = isBlade
        ? result.nodeIdByName?.get(bladeViewName(rel)) ?? result.fileId
        : result.fileId;
      const ownerId = (fromClass, line) => {
        if (typeof line === "number") {
          let best = null;
          for (const node of result.nodes) {
            if (node.type !== "method" && node.type !== "function") continue;
            if (line < node.line || line > node.end_line) continue;
            if (!best || node.line >= best.line) best = node;
          }
          if (best) {
            const id = result.nodeIdByPath?.get(best.name_path);
            if (id !== undefined) return id;
          }
        }
        return fromClass ? result.nodeIdByName?.get(fromClass) ?? baseId : baseId;
      };

      for (const view of result.views ?? []) {
        const targetId = viewIdFor(view.name);
        if (targetId === null) continue;
        addEdge(ownerId(view.fromClass, view.line), targetId, "view_renders", rel, view.line);
      }
      for (const key of result.configKeys ?? []) {
        ensureNode("config", key.key, rel, key.line, { kind: "config", defined: true });
      }
      for (const ref of result.configs ?? []) {
        const targetId = ensureNode("config", ref.key, rel, ref.line, {
          kind: "config",
          usage: true,
        });
        addEdge(ownerId(ref.fromClass, ref.line), targetId, "config_uses", rel, ref.line);
      }
      for (const ref of result.envs ?? []) {
        const targetId = ensureNode("env", ref.name, rel, ref.line, { kind: "env", usage: true });
        addEdge(ownerId(ref.fromClass, ref.line), targetId, "env_uses", rel, ref.line);
      }
      for (const ref of result.routeRefs ?? []) {
        const targetId = routeIdByName(ref.name);
        if (targetId === null) continue;
        addEdge(ownerId(ref.fromClass, ref.line), targetId, "route_ref", rel, ref.line);
      }
      for (const ref of result.urlRefs ?? []) {
        const targetId = findRouteByUri(ref.path);
        if (targetId === null) continue;
        addEdge(baseId, targetId, "view_route", rel, ref.line);
      }
      for (const include of result.includes ?? []) {
        const targetId = viewIdFor(include.name);
        if (targetId === null) continue;
        addEdge(baseId, targetId, "view_includes", rel, include.line);
      }
      for (const call of result.httpCalls ?? []) {
        const callId = ensureNode(
          "http_call",
          `HTTP ${call.method} ${call.path}`,
          rel,
          call.line,
          {
            kind: "http_call",
            method: call.method,
            path: call.path,
          },
        );
        addEdge(baseId, callId, "calls", rel, call.line);
        const targetId = findRoute(call.method, call.path);
        if (targetId !== null) addEdge(callId, targetId, "requests", rel, call.line);
      }
    }

    // Model table names: explicit `$table` first, Laravel convention otherwise.
    for (const rel of reparse) {
      const result = parsed.get(rel);
      if (!result?.fileId) continue;
      if (!/(^|\/)app\/Models\//.test(rel) && !/(^|\/)Models\//.test(rel)) continue;
      for (const node of result.nodes) {
        if (node.type !== "class") continue;
        const sourceId = result.nodeIdByName?.get(node.name);
        if (!sourceId) continue;
        const tableName = node.extra?.table || pluralTable(node.name);
        if (!tableName) continue;
        const tableId = ensureNode("table", tableName, rel, node.line, {
          kind: "table",
          model: node.name,
        });
        addEdge(sourceId, tableId, "uses_table", rel, node.line);
      }
    }

    // Route middleware aliases/classes, one node per route file + name.
    for (const { rel, route, id } of phpRouteNodes) {
      for (const middleware of route.middleware ?? []) {
        const middlewareId = ensureNode("middleware", middleware, rel, route.line, {
          kind: "middleware",
          alias: middleware,
        });
        addEdge(id, middlewareId, "middleware", rel, route.line);
      }
    }

    const graphHash = computeGraphHash(scan.files, parserVersion);
    const errors = [];
    for (const [rel, result] of parsed) {
      if (result.error) errors.push({ file: rel, error: result.error });
    }
    for (const file of scan.files) {
      if (file.error && !errors.some((item) => item.file === file.rel)) {
        errors.push({ file: file.rel, error: file.error });
      }
    }
    setMeta(db, "schema_version", SCHEMA_VERSION);
    setMeta(db, "parser", PARSER_NAME);
    setMeta(db, "parser_version", parserVersion);
    setMeta(db, "precision", PRECISION);
    setMeta(db, "graph_hash", graphHash);
    setMeta(db, "indexed_at", new Date().toISOString());
    setMeta(db, "root", projectRoot);
    db.exec("COMMIT");
    return {
      ok: true,
      root: projectRoot,
      db: dbPath,
      graph_hash: graphHash,
      files: {
        scanned: scan.files.length,
        added: added.length,
        changed: changed.length,
        removed: removed.length,
        reparsed: reparse.length,
        errors: errors.length,
        truncated: scan.truncated,
      },
      error_samples: errors.slice(0, 20),
      nodes: countRows(db, "nodes"),
      edges: countRows(db, "edges"),
      parser: PARSER_NAME,
      parser_version: parserVersion,
      precision: PRECISION,
      indexed_at: new Date().toISOString(),
      elapsed_ms: Date.now() - startedAt,
    };
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw error;
  } finally {
    db.close();
  }
}

function staleFromDb(db, root) {
  const scan = scanCurrent(root, MAX_FILES);
  const rows = db.prepare("SELECT path, hash FROM files").all();
  const indexed = new Map(rows.map((row) => [row.path, row.hash]));
  const current = new Map(scan.files.map((file) => [file.rel, file.hash]));
  const changed = [];
  const added = [];
  const removed = [];
  for (const [rel, hash] of current) {
    if (!indexed.has(rel)) added.push(rel);
    else if (indexed.get(rel) !== hash) changed.push(rel);
  }
  for (const rel of indexed.keys()) if (!current.has(rel)) removed.push(rel);
  const stale = changed.length + added.length + removed.length > 0;
  const affected = changed.length + added.length + removed.length;
  return {
    stale,
    changed: changed.sort(),
    added: added.sort(),
    removed: removed.sort(),
    scanned: current.size,
    truncated: scan.truncated,
    warning: stale
      ? `Graph is stale: ${affected} file(s) changed, added or removed since the last index. Run index before trusting this answer.`
      : null,
  };
}

export function whereSymbol(root, symbol, { limit = 200 } = {}) {
  const projectRoot = resolveRoot(root);
  const name = String(symbol ?? "").trim();
  if (!name) throw new CodeIntelError("SYMBOL_REQUIRED", "symbol is required");
  const { db } = openExistingStore(projectRoot);
  if (!db) {
    throw new CodeIntelError("INDEX_MISSING", "no code-intel index found", "Run the index tool first.");
  }
  try {
    const meta = readMeta(db);
    const definitions = db
      .prepare(
        `SELECT id, type, name, name_path, file, line, end_line, extra
         FROM nodes
         WHERE type != 'file' AND (name = ? OR name_path = ?)
         ORDER BY file, line
         LIMIT 20`,
      )
      .all(name, name);
    const stale = staleFromDb(db, projectRoot);
    if (definitions.length === 0) {
      return {
        ok: true,
        found: false,
        symbol: name,
        graph_hash: meta.graph_hash ?? null,
        precision: meta.precision ?? PRECISION,
        stale,
        note: "No definition in the indexed graph. The symbol may be external, dynamic, or the graph may be truncated.",
      };
    }
    const ids = definitions.map((row) => Number(row.id));
    const references = [];
    for (const group of chunks(ids, 400)) {
      const rows = db
        .prepare(
          `SELECT e.kind, e.file, e.line
           FROM edges e
           WHERE e.dst IN (${placeholders(group.length)})
             AND e.kind IN (
               'references', 'calls', 'routes', 'view_renders', 'view_includes',
               'view_route', 'route_ref', 'config_uses', 'env_uses', 'uses_table',
               'middleware', 'requests'
             )
           ORDER BY e.file, e.line
           LIMIT ?`,
        )
        .all(...group, limit);
      references.push(...rows);
    }
    const seen = new Set();
    const unique = [];
    for (const row of references) {
      const key = `${row.file}:${row.line}:${row.kind}`;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push({ file: row.file, line: Number(row.line), kind: row.kind });
    }
    unique.sort(
      (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.kind.localeCompare(b.kind),
    );
    return {
      ok: true,
      found: true,
      symbol: name,
      definitions: definitions.map((row) => {
        let extra = {};
        try {
          extra = JSON.parse(row.extra || "{}");
        } catch {
          // keep an empty extra object
        }
        return {
          file: row.file,
          line: Number(row.line),
          end_line: Number(row.end_line),
          type: row.type,
          name_path: row.name_path,
          exported: Boolean(extra.exported),
        };
      }),
      references: unique,
      graph_hash: meta.graph_hash ?? null,
      precision: meta.precision ?? PRECISION,
      stale,
    };
  } finally {
    db.close();
  }
}

export function impactSymbol(root, symbol, { depth = 1, limit = 500 } = {}) {
  const projectRoot = resolveRoot(root);
  const name = String(symbol ?? "").trim();
  if (!name) throw new CodeIntelError("SYMBOL_REQUIRED", "symbol is required");
  const maxDepth = asInt(depth, 1, 1, 5);
  const maxResults = asInt(limit, 500, 1, 2000);
  const { db } = openExistingStore(projectRoot);
  if (!db) {
    throw new CodeIntelError("INDEX_MISSING", "no code-intel index found", "Run the index tool first.");
  }
  try {
    const meta = readMeta(db);
    const definitions = db
      .prepare(
        `SELECT id, file, line FROM nodes
         WHERE type != 'file' AND (name = ? OR name_path = ?)
         ORDER BY file, line
         LIMIT 20`,
      )
      .all(name, name);
    const stale = staleFromDb(db, projectRoot);
    if (definitions.length === 0) {
      return {
        ok: true,
        found: false,
        symbol: name,
        graph_hash: meta.graph_hash ?? null,
        precision: meta.precision ?? PRECISION,
        stale,
        note: "No definition in the indexed graph. The symbol may be external, dynamic, or the graph may be truncated.",
      };
    }
    let frontier = definitions.map((row) => Number(row.id));
    const seen = new Set(frontier);
    const results = [];
    for (let currentDepth = 1; currentDepth <= maxDepth && results.length < maxResults; currentDepth += 1) {
      const edges = [];
      for (const group of chunks(frontier, 400)) {
        const rows = db
          .prepare(
            `SELECT e.src, e.kind, e.file, e.line, n.type AS src_type, n.name AS src_name
             FROM edges e
             JOIN nodes n ON n.id = e.src
             WHERE e.dst IN (${placeholders(group.length)})
               AND e.kind IN (
                 'references', 'calls', 'imports', 'routes', 'view_renders',
                 'view_includes', 'view_route', 'route_ref', 'config_uses',
                 'env_uses', 'uses_table', 'middleware', 'requests'
               )
             ORDER BY e.file, e.line`,
          )
          .all(...group);
        edges.push(...rows);
      }
      const next = [];
      for (const edge of edges) {
        const source = Number(edge.src);
        if (seen.has(source)) continue;
        seen.add(source);
        next.push(source);
        results.push({
          file: edge.file,
          line: Number(edge.line),
          kind: edge.kind,
          depth: currentDepth,
          symbol: edge.src_name,
          source_type: edge.src_type,
        });
        if (results.length >= maxResults) break;
      }
      frontier = next;
      if (frontier.length === 0) break;
    }
    const unique = [];
    const seenResult = new Set();
    for (const item of results) {
      const key = `${item.file}:${item.line}:${item.kind}:${item.depth}`;
      if (seenResult.has(key)) continue;
      seenResult.add(key);
      unique.push(item);
    }
    unique.sort(
      (a, b) =>
        a.depth - b.depth ||
        a.file.localeCompare(b.file) ||
        a.line - b.line ||
        a.kind.localeCompare(b.kind),
    );
    return {
      ok: true,
      found: true,
      symbol: name,
      depth: maxDepth,
      results: unique,
      files: [...new Set(unique.map((item) => item.file))].sort(),
      graph_hash: meta.graph_hash ?? null,
      precision: meta.precision ?? PRECISION,
      stale,
    };
  } finally {
    db.close();
  }
}

export function staleProject(root) {
  const projectRoot = resolveRoot(root);
  const { db, dbPath } = openExistingStore(projectRoot);
  if (!db) {
    return {
      ok: true,
      indexed: false,
      stale: true,
      root: projectRoot,
      db: dbPath,
      changed: [],
      added: [],
      removed: [],
      note: "No index yet. Run index first.",
    };
  }
  try {
    const meta = readMeta(db);
    return {
      ok: true,
      indexed: true,
      root: projectRoot,
      db: dbPath,
      graph_hash: meta.graph_hash ?? null,
      ...staleFromDb(db, projectRoot),
    };
  } finally {
    db.close();
  }
}

export function statusProject(root) {
  const projectRoot = resolveRoot(root);
  const { db, dbPath } = openExistingStore(projectRoot);
  if (!db) {
    return {
      ok: true,
      indexed: false,
      root: projectRoot,
      db: dbPath,
      precision: PRECISION,
      note: "No index yet. Run index first.",
    };
  }
  try {
    const meta = readMeta(db);
    return {
      ok: true,
      indexed: true,
      root: projectRoot,
      db: dbPath,
      schema_version: meta.schema_version ?? null,
      parser: meta.parser ?? null,
      parser_version: meta.parser_version ?? null,
      precision: meta.precision ?? PRECISION,
      files: countRows(db, "files"),
      nodes: countRows(db, "nodes"),
      edges: countRows(db, "edges"),
      by_type: db
        .prepare("SELECT type, COUNT(*) AS count FROM nodes GROUP BY type ORDER BY type")
        .all(),
      edge_kinds: db
        .prepare("SELECT kind, COUNT(*) AS count FROM edges GROUP BY kind ORDER BY kind")
        .all(),
      languages: db
        .prepare("SELECT language, COUNT(*) AS count FROM files GROUP BY language ORDER BY language")
        .all(),
      graph_hash: meta.graph_hash ?? null,
      indexed_at: meta.indexed_at ?? null,
    };
  } finally {
    db.close();
  }
}

export function graphReport(root, { limit = 800 } = {}) {
  const projectRoot = resolveRoot(root);
  const maxRows = asInt(limit, 800, 1, 5000);
  const status = statusProject(projectRoot);
  if (!status.indexed) return { ok: true, indexed: false, status };
  const { db } = openExistingStore(projectRoot);
  if (!db) return { ok: true, indexed: false, status };
  try {
    const nodes = db
      .prepare(
        `SELECT type, name, name_path, file, line
         FROM nodes WHERE type != 'file'
         ORDER BY type, file, line
         LIMIT ?`,
      )
      .all(maxRows);
    const routeRows = db
      .prepare(
        `SELECT id, name, name_path, file, line, extra
         FROM nodes WHERE type = 'route'
         ORDER BY file, line
         LIMIT ?`,
      )
      .all(maxRows);
    const countWhere = (sql, ...params) =>
      Number(db.prepare(sql).get(...params)?.count ?? 0);
    const layers = {
      routes: countWhere("SELECT COUNT(*) AS count FROM nodes WHERE type='route'"),
      middleware: countWhere("SELECT COUNT(*) AS count FROM nodes WHERE type='middleware'"),
      controllers: countWhere(
        "SELECT COUNT(*) AS count FROM nodes WHERE type='class' AND file LIKE ?",
        "%app/Http/Controllers/%",
      ),
      models: countWhere(
        "SELECT COUNT(*) AS count FROM nodes WHERE type='class' AND file LIKE ?",
        "%app/Models/%",
      ),
      tables: countWhere("SELECT COUNT(*) AS count FROM nodes WHERE type='table'"),
      views: countWhere("SELECT COUNT(*) AS count FROM nodes WHERE type='view'"),
      configs: countWhere("SELECT COUNT(*) AS count FROM nodes WHERE type='config'"),
      envs: countWhere("SELECT COUNT(*) AS count FROM nodes WHERE type='env'"),
      http_calls: countWhere("SELECT COUNT(*) AS count FROM nodes WHERE type='http_call'"),
    };
    const routeIds = routeRows.map((row) => Number(row.id));
    const routeTargets = [];
    for (const group of chunks(routeIds, 400)) {
      const rows = db
        .prepare(
          `SELECT e.src AS route_id, e.kind, n.type, n.name, n.name_path, n.file, n.line
           FROM edges e
           JOIN nodes n ON n.id = e.dst
           WHERE e.src IN (${placeholders(group.length)})
             AND e.kind IN ('routes', 'middleware')
           ORDER BY e.src, e.kind, n.file, n.line`,
        )
        .all(...group);
      routeTargets.push(...rows);
    }
    return {
      ok: true,
      indexed: true,
      status,
      layers,
      nodes,
      routes: routeRows.map((row) => ({
        ...row,
        extra: parseNodeExtra(row.extra),
        targets: routeTargets
          .filter((target) => Number(target.route_id) === Number(row.id))
          .map((target) => ({
            kind: target.kind,
            type: target.type,
            name: target.name,
            name_path: target.name_path,
            file: target.file,
            line: Number(target.line),
          })),
      })),
      flow: flowProject(projectRoot, { maxNodes: 160, maxEdges: 400 }),
      map: mapProject(projectRoot, { maxNodes: 120, maxEdges: 300 }),
    };
  } finally {
    db.close();
  }
}

const MERMAID_LABEL_LIMIT = 72;

/**
 * Mermaid labels are generated, never copied raw: quotes, brackets, braces,
 * pipes, semicolons, backticks and newlines are removed before the label is
 * placed inside a quoted node. This keeps a hostile route name or file path
 * from breaking the diagram.
 */
function mermaidLabel(value) {
  const raw = String(value ?? "")
    .normalize("NFC")
    .replace(/[\r\n\t]+/g, " ");
  const cleaned = raw
    .replace(/[^\p{L}\p{M}\p{N} _./:@-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, MERMAID_LABEL_LIMIT) || "node";
}

function parseNodeExtra(value) {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function mapProject(root, { maxNodes = 80, maxEdges = 200, domain = "" } = {}) {
  const projectRoot = resolveRoot(root);
  const maxNodeCount = asInt(maxNodes, 80, 1, 300);
  const maxEdgeCount = asInt(maxEdges, 200, 1, 1000);
  const cleanDomain = String(domain ?? "").trim();
  const { db } = openExistingStore(projectRoot);
  if (!db) {
    throw new CodeIntelError("INDEX_MISSING", "no code-intel index found", "Run the index tool first.");
  }
  try {
    const meta = readMeta(db);

    if (cleanDomain) {
      const like = `%${cleanDomain}%`;
      const rows = db
        .prepare(
          `SELECT id, type, name, name_path, file, line
           FROM nodes
           WHERE type != 'file' AND (name LIKE ? OR name_path LIKE ? OR file LIKE ?)
           ORDER BY type, file, line, name
           LIMIT ?`,
        )
        .all(like, like, like, maxNodeCount + 1);
      const truncated = rows.length > maxNodeCount;
      const nodes = rows.slice(0, maxNodeCount);
      const ids = new Map(nodes.map((node, index) => [Number(node.id), `d${index}`]));
      const nodeIds = [...ids.keys()];
      let edgeRows = [];
      if (nodeIds.length > 0) {
        const marks = placeholders(nodeIds.length);
        edgeRows = db
          .prepare(
            `SELECT src, dst, kind FROM edges
             WHERE src IN (${marks}) AND dst IN (${marks})
             ORDER BY kind, src, dst
             LIMIT ?`,
          )
          .all(...nodeIds, ...nodeIds, maxEdgeCount + 1);
      }
      const truncatedEdges = edgeRows.length > maxEdgeCount;
      const edges = edgeRows.slice(0, maxEdgeCount);
      const lines = ["flowchart LR"];
      if (nodes.length === 0) {
        lines.push(`  empty["No symbols for domain ${mermaidLabel(cleanDomain)}"]`);
      } else {
        for (const node of nodes) {
          lines.push(`  ${ids.get(Number(node.id))}["${mermaidLabel(node.name_path || node.name)}"]`);
        }
        for (const edge of edges) {
          lines.push(
            `  ${ids.get(Number(edge.src))} -->|${mermaidLabel(edge.kind)}| ${ids.get(Number(edge.dst))}`,
          );
        }
      }
      return {
        ok: true,
        format: "mermaid",
        kind: "context-map",
        domain: cleanDomain,
        diagram: lines.join("\n"),
        nodes: nodes.length,
        edges: edges.length,
        truncated: { nodes: truncated, edges: truncatedEdges },
        graph_hash: meta.graph_hash ?? null,
        precision: meta.precision ?? PRECISION,
        stale: staleFromDb(db, projectRoot),
      };
    }

    const fileRows = db
      .prepare("SELECT path, language FROM files ORDER BY path LIMIT ?")
      .all(maxNodeCount + 1);
    const truncatedNodes = fileRows.length > maxNodeCount;
    const files = fileRows.slice(0, maxNodeCount);
    const ids = new Map(files.map((file, index) => [file.path, `f${index}`]));
    const paths = files.map((file) => file.path);
    let edgeRows = [];
    if (paths.length > 0) {
      const marks = placeholders(paths.length);
      edgeRows = db
        .prepare(
          `SELECT s.file AS src, d.file AS dst, MIN(e.line) AS line
           FROM edges e
           JOIN nodes s ON s.id = e.src
           JOIN nodes d ON d.id = e.dst
           WHERE e.kind IN ('imports', 'view_includes')
             AND s.file IN (${marks}) AND d.file IN (${marks}) AND s.file != d.file
           GROUP BY s.file, d.file
           ORDER BY s.file, d.file
           LIMIT ?`,
        )
        .all(...paths, ...paths, maxEdgeCount + 1);
    }
    const truncatedEdges = edgeRows.length > maxEdgeCount;
    const edges = edgeRows.slice(0, maxEdgeCount);
    const lines = ["flowchart LR"];
    if (files.length === 0) {
      lines.push('  empty["No indexed files"]');
    } else {
      for (const file of files) {
        lines.push(`  ${ids.get(file.path)}["${mermaidLabel(file.path)}"]`);
      }
      for (const edge of edges) {
        lines.push(`  ${ids.get(edge.src)} --> ${ids.get(edge.dst)}`);
      }
    }
    return {
      ok: true,
      format: "mermaid",
      kind: "file-map",
      diagram: lines.join("\n"),
      nodes: files.length,
      edges: edges.length,
      truncated: { nodes: truncatedNodes, edges: truncatedEdges },
      graph_hash: meta.graph_hash ?? null,
      precision: meta.precision ?? PRECISION,
      stale: staleFromDb(db, projectRoot),
    };
  } finally {
    db.close();
  }
}

export function flowProject(root, { maxNodes = 120, maxEdges = 300, route = "" } = {}) {
  const projectRoot = resolveRoot(root);
  const maxNodeCount = asInt(maxNodes, 120, 1, 400);
  const maxEdgeCount = asInt(maxEdges, 300, 1, 1200);
  const routeFilter = String(route ?? "").trim();
  const { db } = openExistingStore(projectRoot);
  if (!db) {
    throw new CodeIntelError("INDEX_MISSING", "no code-intel index found", "Run the index tool first.");
  }
  try {
    const meta = readMeta(db);
    const routeLimit = Math.min(maxNodeCount, 60);
    let candidates = db
      .prepare(
        "SELECT id, name, name_path, file, line, extra FROM nodes WHERE type='route' ORDER BY file, line, name LIMIT ?",
      )
      .all(routeFilter ? 5000 : routeLimit + 1);
    if (routeFilter) {
      const wanted = routeFilter.toLowerCase();
      candidates = candidates.filter((row) => {
        const extra = parseNodeExtra(row.extra);
        const label = `${extra.method ?? ""} ${extra.uri ?? ""}`.trim().toLowerCase();
        return (
          String(row.name ?? "").toLowerCase() === wanted ||
          String(row.name_path ?? "").toLowerCase() === wanted ||
          label === wanted
        );
      });
      if (candidates.length === 0) {
        return {
          ok: true,
          format: "mermaid",
          kind: "route-flow",
          route: routeFilter,
          diagram: `flowchart LR\n  empty["No route matching ${mermaidLabel(routeFilter)}"]`,
          routes: 0,
          nodes: 0,
          edges: 0,
          truncated: { routes: false, nodes: false, edges: false },
          graph_hash: meta.graph_hash ?? null,
          precision: meta.precision ?? PRECISION,
          stale: staleFromDb(db, projectRoot),
          note: "No indexed route matches. Try `where` for the route name or METHOD /uri.",
        };
      }
    }
    const routeRows = candidates;
    let truncatedNodes = routeRows.length > routeLimit;
    let truncatedEdges = false;
    const routes = routeRows.slice(0, routeLimit);
    if (routes.length === 0) {
      return {
        ok: true,
        format: "mermaid",
        kind: "route-flow",
        diagram: 'flowchart LR\n  empty["No routes indexed"]',
        routes: 0,
        nodes: 0,
        edges: 0,
        truncated: { routes: false, nodes: false, edges: false },
        graph_hash: meta.graph_hash ?? null,
        precision: meta.precision ?? PRECISION,
        stale: staleFromDb(db, projectRoot),
        note: "No Laravel routes in the graph. Index a Laravel project, or use map for the file graph.",
      };
    }

    const mermaidIds = new Map();
    const nodeList = [];
    const edgeList = [];
    const edgeSeen = new Set();
    const addNode = (row, label) => {
      const dbId = Number(row.id);
      if (mermaidIds.has(dbId)) return mermaidIds.get(dbId);
      if (nodeList.length >= maxNodeCount) {
        truncatedNodes = true;
        return null;
      }
      const mermaidId = `n${nodeList.length}`;
      mermaidIds.set(dbId, mermaidId);
      nodeList.push({ mermaidId, label: mermaidLabel(label) });
      return mermaidId;
    };
    const addEdge = (src, dst, label) => {
      if (!src || !dst || src === dst) return;
      const key = `${src}:${dst}:${label}`;
      if (edgeSeen.has(key)) return;
      if (edgeList.length >= maxEdgeCount) {
        truncatedEdges = true;
        return;
      }
      edgeSeen.add(key);
      edgeList.push({ src, dst, label });
    };

    const routeIds = routes.map((route) => Number(route.id));
    const targetsByRoute = new Map();
    for (const group of chunks(routeIds, 200)) {
      const rows = db
        .prepare(
          `SELECT e.src AS route_id, e.dst AS id, n.type, n.name, n.name_path, n.file, n.line
           FROM edges e
           JOIN nodes n ON n.id = e.dst
           WHERE e.kind = 'routes' AND e.src IN (${placeholders(group.length)})
           ORDER BY e.src, n.file, n.line`,
        )
        .all(...group);
      for (const row of rows) {
        const key = Number(row.route_id);
        if (!targetsByRoute.has(key)) targetsByRoute.set(key, []);
        targetsByRoute.get(key).push(row);
      }
    }

    const middlewareByRoute = new Map();
    for (const group of chunks(routeIds, 200)) {
      const rows = db
        .prepare(
          `SELECT e.src AS route_id, e.dst AS id, n.type, n.name, n.name_path, n.file, n.line
           FROM edges e
           JOIN nodes n ON n.id = e.dst
           WHERE e.kind = 'middleware' AND e.src IN (${placeholders(group.length)})
           ORDER BY e.src, n.file, n.line`,
        )
        .all(...group);
      for (const row of rows) {
        const key = Number(row.route_id);
        if (!middlewareByRoute.has(key)) middlewareByRoute.set(key, []);
        middlewareByRoute.get(key).push(row);
      }
    }

    const modelCache = new Map();
    const modelsForFile = (file) => {
      if (modelCache.has(file)) return modelCache.get(file);
      const fileRow = db.prepare("SELECT id FROM nodes WHERE type='file' AND file=? LIMIT 1").get(file);
      const rows = fileRow
        ? db
            .prepare(
              `SELECT e.dst AS id, n.type, n.name, n.name_path, n.file, n.line
               FROM edges e
               JOIN nodes n ON n.id = e.dst
               WHERE e.src = ? AND e.kind IN ('calls', 'references') AND n.type = 'class'
               ORDER BY n.file, n.line`,
            )
            .all(Number(fileRow.id))
        : [];
      modelCache.set(file, rows);
      return rows;
    };

    const isControllerLayer = (file) => /(^|\/)Http\//.test(String(file ?? ""));

    const modelIds = new Set();
    const targetIds = new Set();
    const viewIds = new Set();
    for (const route of routes) {
      const extra = parseNodeExtra(route.extra);
      const routeLabel = extra.method ? `${extra.method} ${extra.uri ?? ""}`.trim() : route.name;
      const routeMermaid = addNode(route, routeLabel);
      if (!routeMermaid) continue;
      for (const middleware of middlewareByRoute.get(Number(route.id)) ?? []) {
        const middlewareMermaid = addNode(middleware, middleware.name_path || middleware.name);
        if (!middlewareMermaid) continue;
        addEdge(routeMermaid, middlewareMermaid, "middleware");
      }
      for (const target of targetsByRoute.get(Number(route.id)) ?? []) {
        const targetMermaid = addNode(target, target.name_path || target.name);
        if (!targetMermaid) continue;
        targetIds.add(Number(target.id));
        addEdge(routeMermaid, targetMermaid, "route");
        for (const model of modelsForFile(target.file)) {
          if (isControllerLayer(model.file)) continue;
          const modelMermaid = addNode(model, model.name_path || model.name);
          if (!modelMermaid) continue;
          modelIds.add(Number(model.id));
          addEdge(targetMermaid, modelMermaid, "uses");
        }
      }
    }

    // Model-to-model Eloquent relationships, once per model pair.
    for (const group of chunks([...modelIds], 200)) {
      const rows = db
        .prepare(
          `SELECT e.src, e.dst AS id, n.type, n.name, n.name_path, n.file, n.line
           FROM edges e
           JOIN nodes n ON n.id = e.dst
           WHERE e.kind = 'relates' AND e.src IN (${placeholders(group.length)})
           ORDER BY e.src, n.file, n.line`,
        )
        .all(...group);
      for (const row of rows) {
        const src = mermaidIds.get(Number(row.src));
        const dst = addNode(row, row.name_path || row.name);
        if (!src || !dst) continue;
        addEdge(src, dst, "relates");
      }
    }

    // Controller -> Blade view and view -> include edges.
    for (const group of chunks([...targetIds], 200)) {
      const rows = db
        .prepare(
          `SELECT e.src, e.dst AS id, n.type, n.name, n.name_path, n.file, n.line
           FROM edges e
           JOIN nodes n ON n.id = e.dst
           WHERE e.kind = 'view_renders' AND e.src IN (${placeholders(group.length)})
           ORDER BY e.src, n.file, n.line`,
        )
        .all(...group);
      for (const row of rows) {
        const src = mermaidIds.get(Number(row.src));
        const dst = addNode(row, row.name_path || row.name);
        if (!src || !dst) continue;
        viewIds.add(Number(row.id));
        addEdge(src, dst, "view");
      }
    }
    for (const group of chunks([...viewIds], 200)) {
      const rows = db
        .prepare(
          `SELECT e.src, e.dst AS id, n.type, n.name, n.name_path, n.file, n.line
           FROM edges e
           JOIN nodes n ON n.id = e.dst
           WHERE e.kind = 'view_includes' AND e.src IN (${placeholders(group.length)})
           ORDER BY e.src, n.file, n.line`,
        )
        .all(...group);
      for (const row of rows) {
        const src = mermaidIds.get(Number(row.src));
        const dst = addNode(row, row.name_path || row.name);
        if (!src || !dst) continue;
        viewIds.add(Number(row.id));
        addEdge(src, dst, "includes");
      }
    }

    // Model -> table edges.
    for (const group of chunks([...modelIds], 200)) {
      const rows = db
        .prepare(
          `SELECT e.src, e.dst AS id, n.type, n.name, n.name_path, n.file, n.line
           FROM edges e
           JOIN nodes n ON n.id = e.dst
           WHERE e.kind = 'uses_table' AND e.src IN (${placeholders(group.length)})
           ORDER BY e.src, n.file, n.line`,
        )
        .all(...group);
      for (const row of rows) {
        const src = mermaidIds.get(Number(row.src));
        const dst = addNode(row, row.name_path || row.name);
        if (!src || !dst) continue;
        addEdge(src, dst, "table");
      }
    }

    const lines = ["flowchart LR"];
    for (const node of nodeList) lines.push(`  ${node.mermaidId}["${node.label}"]`);
    for (const edge of edgeList) {
      lines.push(`  ${edge.src} -->|${edge.label}| ${edge.dst}`);
    }
    return {
      ok: true,
      format: "mermaid",
      kind: "route-flow",
      route: routeFilter || null,
      diagram: lines.join("\n"),
      routes: routes.length,
      nodes: nodeList.length,
      edges: edgeList.length,
      truncated: {
        routes: routeRows.length > routeLimit,
        nodes: truncatedNodes,
        edges: truncatedEdges,
      },
      graph_hash: meta.graph_hash ?? null,
      precision: meta.precision ?? PRECISION,
      stale: staleFromDb(db, projectRoot),
    };
  } finally {
    db.close();
  }
}

const CALL_GRAPH_KINDS = [
  "calls",
  "references",
  "imports",
  "routes",
  "requests",
  "view_renders",
  "view_includes",
  "view_route",
  "route_ref",
  "uses_table",
  "config_uses",
  "env_uses",
  "middleware",
  "relates",
];

export function callGraphProject(
  root,
  { symbol, depth = 2, maxNodes = 80, maxEdges = 200 } = {},
) {
  const projectRoot = resolveRoot(root);
  const name = String(symbol ?? "").trim();
  if (!name) throw new CodeIntelError("SYMBOL_REQUIRED", "symbol is required");
  const maxDepth = asInt(depth, 2, 1, 4);
  const maxNodeCount = asInt(maxNodes, 80, 1, 200);
  const maxEdgeCount = asInt(maxEdges, 200, 1, 500);
  const { db } = openExistingStore(projectRoot);
  if (!db) {
    throw new CodeIntelError("INDEX_MISSING", "no code-intel index found", "Run the index tool first.");
  }
  try {
    const meta = readMeta(db);
    const stale = staleFromDb(db, projectRoot);
    const definitions = db
      .prepare(
        `SELECT id, type, name, name_path, file, line
         FROM nodes
         WHERE type != 'file' AND (name = ? OR name_path = ?)
         ORDER BY file, line
         LIMIT 20`,
      )
      .all(name, name);
    if (definitions.length === 0) {
      return {
        ok: true,
        found: false,
        symbol: name,
        graph_hash: meta.graph_hash ?? null,
        precision: meta.precision ?? PRECISION,
        stale,
        note: "No definition in the indexed graph. The symbol may be external, dynamic, or the graph may be truncated.",
      };
    }

    const mermaidIds = new Map();
    const nodeList = [];
    const edgeList = [];
    const edgeSeen = new Set();
    let truncatedNodes = false;
    let truncatedEdges = false;
    const addNode = (row, label) => {
      const id = Number(row.id);
      if (mermaidIds.has(id)) return mermaidIds.get(id);
      if (nodeList.length >= maxNodeCount) {
        truncatedNodes = true;
        return null;
      }
      const mermaidId = `c${nodeList.length}`;
      mermaidIds.set(id, mermaidId);
      nodeList.push({ mermaidId, label: mermaidLabel(label) });
      return mermaidId;
    };
    const addEdge = (src, dst, label) => {
      if (!src || !dst || src === dst) return;
      const key = `${src}:${dst}:${label}`;
      if (edgeSeen.has(key)) return;
      if (edgeList.length >= maxEdgeCount) {
        truncatedEdges = true;
        return;
      }
      edgeSeen.add(key);
      edgeList.push({ src, dst, label });
    };

    const nodeInfo = new Map(definitions.map((row) => [Number(row.id), row]));
    const labelFor = (id) => {
      const numeric = Number(id);
      const cached = nodeInfo.get(numeric);
      if (cached) return cached.name_path || cached.name;
      const row = db
        .prepare("SELECT id, type, name, name_path, file, line FROM nodes WHERE id = ?")
        .get(numeric);
      if (!row) return String(numeric);
      nodeInfo.set(numeric, row);
      return row.name_path || row.name;
    };
    for (const row of definitions) addNode(row, row.name_path || row.name);
    let frontier = definitions.map((row) => Number(row.id));
    const seen = new Set(frontier);
    const kindMarks = placeholders(CALL_GRAPH_KINDS.length);

    for (let currentDepth = 1; currentDepth <= maxDepth; currentDepth += 1) {
      const next = [];
      for (const group of chunks(frontier, 200)) {
        const marks = placeholders(group.length);
        const forward = db
          .prepare(
            `SELECT e.src AS src, e.dst AS dst, e.kind,
                    n.id AS other_id, n.type, n.name, n.name_path, n.file, n.line
             FROM edges e
             JOIN nodes n ON n.id = e.dst
             WHERE e.src IN (${marks}) AND e.kind IN (${kindMarks})
             ORDER BY e.kind, n.file, n.line`,
          )
          .all(...group, ...CALL_GRAPH_KINDS);
        const reverse = db
          .prepare(
            `SELECT e.src AS src, e.dst AS dst, e.kind,
                    n.id AS other_id, n.type, n.name, n.name_path, n.file, n.line
             FROM edges e
             JOIN nodes n ON n.id = e.src
             WHERE e.dst IN (${marks}) AND e.kind IN (${kindMarks})
             ORDER BY e.kind, n.file, n.line`,
          )
          .all(...group, ...CALL_GRAPH_KINDS);
        for (const row of [...forward, ...reverse]) {
          const src = addNode({ id: Number(row.src) }, labelFor(row.src));
          const dst = addNode({ id: Number(row.dst) }, labelFor(row.dst));
          addEdge(src, dst, row.kind);
          const otherId = Number(row.other_id);
          if (!seen.has(otherId)) {
            seen.add(otherId);
            next.push(otherId);
          }
        }
      }
      frontier = next;
      if (frontier.length === 0) break;
    }

    const lines = ["flowchart LR"];
    for (const node of nodeList) lines.push(`  ${node.mermaidId}["${node.label}"]`);
    for (const edge of edgeList) {
      lines.push(`  ${edge.src} -->|${edge.label}| ${edge.dst}`);
    }
    return {
      ok: true,
      found: true,
      symbol: name,
      depth: maxDepth,
      format: "mermaid",
      kind: "call-graph",
      diagram: lines.join("\n"),
      nodes: nodeList.length,
      edges: edgeList.length,
      truncated: { nodes: truncatedNodes, edges: truncatedEdges },
      graph_hash: meta.graph_hash ?? null,
      precision: meta.precision ?? PRECISION,
      stale,
    };
  } finally {
    db.close();
  }
}

const ROOT_SCHEMA = {
  type: "string",
  description: "Project root. Defaults to ZOMBIECODER_PROJECT_ROOT or the server working directory.",
};

export const TOOL_DEFINITIONS = [
  {
    name: "index",
    description:
      "Build or refresh the local code graph. Hashes every source file, parses changed files and their direct importers, and stores node/edge evidence in SQLite. Read-only on source.",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_SCHEMA,
        force: { type: "boolean", description: "Reparse every file instead of using the incremental path." },
        max_files: { type: "integer", minimum: 1, maximum: 50000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "where",
    description:
      "Find a symbol definition (file:line) and the references/calls that point at it. Unknown symbols return found:false, never a guess.",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Exact symbol name or name_path." },
        root: ROOT_SCHEMA,
        limit: { type: "integer", minimum: 1, maximum: 1000 },
      },
      required: ["symbol"],
      additionalProperties: false,
    },
  },
  {
    name: "impact",
    description:
      "List the reverse-edge blast radius of a symbol (references, calls and direct importers), depth-limited and file:line tagged.",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Exact symbol name or name_path." },
        root: ROOT_SCHEMA,
        depth: { type: "integer", minimum: 1, maximum: 5 },
        limit: { type: "integer", minimum: 1, maximum: 2000 },
      },
      required: ["symbol"],
      additionalProperties: false,
    },
  },
  {
    name: "map",
    description:
      "Render a deterministic Mermaid map. Without domain: indexed source files and resolved imports/view includes. With domain: a bounded context map of matching symbols and their edges. Labels are sanitized for Mermaid.",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_SCHEMA,
        domain: { type: "string", description: "Optional symbol/file filter for a context map." },
        max_nodes: { type: "integer", minimum: 1, maximum: 300 },
        max_edges: { type: "integer", minimum: 1, maximum: 1000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "flow",
    description:
      "Render a deterministic Mermaid route flow for Laravel/PHP: route -> middleware -> controller -> referenced model -> table -> view, including prefix groups, middleware chains and resources. An optional route filter accepts a name or METHOD /uri.",
    inputSchema: {
      type: "object",
      properties: {
        root: ROOT_SCHEMA,
        route: {
          type: "string",
          description: "Optional route name or 'METHOD /uri' filter.",
        },
        max_nodes: { type: "integer", minimum: 1, maximum: 400 },
        max_edges: { type: "integer", minimum: 1, maximum: 1200 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "callgraph",
    description:
      "Render a deterministic Mermaid call graph around a symbol: forward calls/routes/views/tables plus reverse callers, depth-limited and file:line backed.",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Exact symbol name or name_path." },
        root: ROOT_SCHEMA,
        depth: { type: "integer", minimum: 2, maximum: 4 },
        max_nodes: { type: "integer", minimum: 1, maximum: 200 },
        max_edges: { type: "integer", minimum: 1, maximum: 500 },
      },
      required: ["symbol"],
      additionalProperties: false,
    },
  },
  {
    name: "stale",
    description: "Report files changed, added or removed since the last index by comparing sha256 hashes.",
    inputSchema: {
      type: "object",
      properties: { root: ROOT_SCHEMA },
      additionalProperties: false,
    },
  },
  {
    name: "status",
    description: "Show the indexed root, database path, parser version, counts, graph hash and index time.",
    inputSchema: {
      type: "object",
      properties: { root: ROOT_SCHEMA },
      additionalProperties: false,
    },
  },
];

export const TOOL_NAMES = TOOL_DEFINITIONS.map((tool) => tool.name);

function requireSymbol(args) {
  const symbol = typeof args.symbol === "string" ? args.symbol.trim() : "";
  if (!symbol) {
    throw new CodeIntelError("SYMBOL_REQUIRED", "symbol is required and must be a non-empty string");
  }
  return symbol;
}

export async function runTool(name, args = {}) {
  const root = args.root;
  if (root !== undefined && typeof root !== "string") {
    throw new CodeIntelError("BAD_ARGUMENT", "root must be a string");
  }
  switch (name) {
    case "index":
      return indexProject({
        root,
        force: asBool(args.force),
        maxFiles: asInt(args.max_files, MAX_FILES, 1, 50000),
      });
    case "where":
      return whereSymbol(root, requireSymbol(args), {
        limit: asInt(args.limit, 200, 1, 1000),
      });
    case "impact":
      return impactSymbol(root, requireSymbol(args), {
        depth: asInt(args.depth, 1, 1, 5),
        limit: asInt(args.limit, 500, 1, 2000),
      });
    case "map":
      return mapProject(root, {
        domain: typeof args.domain === "string" ? args.domain : "",
        maxNodes: asInt(args.max_nodes, 80, 1, 300),
        maxEdges: asInt(args.max_edges, 200, 1, 1000),
      });
    case "flow":
      return flowProject(root, {
        route: typeof args.route === "string" ? args.route : "",
        maxNodes: asInt(args.max_nodes, 120, 1, 400),
        maxEdges: asInt(args.max_edges, 300, 1, 1200),
      });
    case "callgraph":
      return callGraphProject(root, {
        symbol: requireSymbol(args),
        depth: asInt(args.depth, 2, 1, 4),
        maxNodes: asInt(args.max_nodes, 80, 1, 200),
        maxEdges: asInt(args.max_edges, 200, 1, 500),
      });
    case "stale":
      return staleProject(root);
    case "status":
      return statusProject(root);
    default:
      throw new CodeIntelError(
        "UNKNOWN_TOOL",
        `unknown tool ${JSON.stringify(name)}`,
        `Use one of: ${TOOL_NAMES.join(", ")}`,
      );
  }
}
