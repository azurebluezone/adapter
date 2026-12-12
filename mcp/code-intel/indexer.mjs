#!/usr/bin/env node
/**
 * code-intel Phase 1: bounded scanner, sha256, incremental SQLite graph and a
 * syntactic TypeScript/JavaScript parser.
 *
 * Rules:
 * - Read-only on the target project. Only paths, names, line numbers and hashes
 *   are stored; source text is never written to the database.
 * - Deterministic: the graph hash is sha256 over sorted (path, file hash,
 *   parser version), so the same tree and parser produce the same hash.
 * - No network, no external server.
 *
 * Phase 1 precision is syntactic. It resolves imports, top-level declarations,
 * class/interface members and identifier references that map to those symbols.
 * Dynamic calls, string-based registration, dependency injection and routes are
 * out of scope until a later phase.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

export const VERSION = "0.1.0";
export const SCHEMA_VERSION = "1";
export const PARSER_NAME = "typescript";
export const PRECISION = "syntactic";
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
  const markers = ["package.json", ".git", ".zombiecoder"];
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
      const language = CODE_EXTENSIONS.get(extension);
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

function loadTypeScript(root) {
  try {
    const require = createRequire(path.join(root, "package.json"));
    const ts = require("typescript");
    if (!ts || typeof ts.createSourceFile !== "function" || typeof ts.version !== "string") {
      throw new Error("not a TypeScript module");
    }
    return ts;
  } catch {
    throw new CodeIntelError(
      "PARSER_MISSING",
      `TypeScript parser is not resolvable from ${root}`,
      "Install typescript in the target project (npm install --save-dev typescript) or index a project that has it.",
    );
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

function parseFile(ts, file) {
  const result = { nodes: [], imports: [], references: [], localByName: new Map(), importMap: new Map(), error: file.error ?? null };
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
  return result;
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
  const ts = loadTypeScript(projectRoot);
  const parserVersion = ts.version;
  const { db, dbPath } = openStore(projectRoot);
  const startedAt = Date.now();
  try {
    db.exec("BEGIN");
    const existingRows = db.prepare("SELECT path, hash FROM files").all();
    const existing = new Map(existingRows.map((row) => [row.path, row.hash]));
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
    if (force) {
      reparse = [...current.keys()];
    } else {
      const seed = [...new Set([...added, ...changed, ...removed])];
      const importers = new Set();
      if (seed.length > 0) {
        const seedIds = [];
        for (const group of chunks(seed, 400)) {
          const rows = db
            .prepare(`SELECT id FROM nodes WHERE type='file' AND file IN (${placeholders(group.length)})`)
            .all(...group);
          for (const row of rows) seedIds.push(Number(row.id));
        }
        for (const group of chunks(seedIds, 400)) {
          const rows = db
            .prepare(`SELECT DISTINCT file FROM edges WHERE kind='imports' AND dst IN (${placeholders(group.length)})`)
            .all(...group);
          for (const row of rows) importers.add(row.file);
        }
      }
      reparse = [
        ...new Set([...added, ...changed, ...[...importers].filter((rel) => current.has(rel))]),
      ];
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
      upsertFile.run(
        file.rel,
        file.hash,
        file.size,
        file.mtime_ms,
        file.language,
        PARSER_NAME,
        parserVersion,
        file.error ?? null,
      );
    }

    const insertNode = db.prepare(
      "INSERT INTO nodes(type, name, name_path, file, line, end_line, extra) VALUES(?, ?, ?, ?, ?, ?, ?)",
    );
    const insertEdge = db.prepare(
      "INSERT INTO edges(src, dst, kind, file, line) VALUES(?, ?, ?, ?, ?)",
    );
    const fileIds = new Map();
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

    for (const rel of reparse) {
      const result = parsed.get(rel);
      if (!result?.fileId) continue;
      for (const imported of result.imports) {
        const targetRel = resolveImport(projectRoot, rel, imported.module);
        if (!targetRel || !current.has(targetRel)) continue;
        const targetId = fileIdFor(targetRel);
        if (targetId === null) continue;
        addEdge(result.fileId, targetId, "imports", rel, imported.line);
      }
      for (const reference of result.references) {
        let targetId = null;
        if (reference.namespace) {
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
        addEdge(
          result.fileId,
          targetId,
          reference.call ? "calls" : "references",
          rel,
          reference.line,
        );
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
  return {
    stale: changed.length + added.length + removed.length > 0,
    changed: changed.sort(),
    added: added.sort(),
    removed: removed.sort(),
    scanned: current.size,
    truncated: scan.truncated,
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
             AND e.kind IN ('references', 'calls')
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
               AND e.kind IN ('references', 'calls', 'imports')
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
      graph_hash: meta.graph_hash ?? null,
      indexed_at: meta.indexed_at ?? null,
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
