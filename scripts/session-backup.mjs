#!/usr/bin/env node
// Read-only backup of OpenCode sessions for one project directory.
//
// OpenCode owns its session store (~/.local/share/opencode/opencode.db).
// This script never writes to that database: it opens it readOnly (the
// node:sqlite equivalent of SQLite's mode=ro), sets PRAGMA query_only, exports
// the rows for one project_id, redacts obvious secrets, and writes a portable
// JSON snapshot under the adapter repo (gitignored) or an explicit --out dir.
//
// The snapshot is a copy, not a second source of truth. Deleting the working
// directory never deletes the OpenCode session; this script only keeps a
// portable backup for review, a personal share, or a later handoff.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

function readOption(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const dbPath = path.resolve(readOption("--db", path.join(os.homedir(), ".local/share/opencode/opencode.db")));
const projectDir = path.resolve(readOption("--project", process.cwd()));
const outDir = path.resolve(readOption("--out", path.join(process.cwd(), "sessions")));
const exportAll = process.argv.includes("--all");

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /ghp_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /Bearer\s+[A-Za-z0-9._-]{16,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /(?:password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["']?[^"'\s,}]{6,}/gi,
];

function redact(value) {
  let text = typeof value === "string" ? value : JSON.stringify(value);
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, "[REDACTED]");
  return text;
}

function safeJson(value) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(redact(value));
  } catch {
    return redact(value);
  }
}

if (!fs.existsSync(dbPath)) {
  console.error(`session-backup: database not found: ${dbPath}`);
  process.exit(2);
}

const db = new DatabaseSync(dbPath, { readOnly: true });
db.exec("PRAGMA query_only = ON;");

let project = db.prepare("SELECT id, worktree, name FROM project WHERE worktree = ?").get(projectDir);
if (!project) {
  const mapped = db.prepare("SELECT project_id FROM project_directory WHERE directory = ?").get(projectDir);
  if (mapped) {
    project = db.prepare("SELECT id, worktree, name FROM project WHERE id = ?").get(mapped.project_id);
  }
}
if (!project && !exportAll) {
  console.error(`session-backup: no project row for ${projectDir}; use --all to export every session`);
  db.close();
  process.exit(3);
}

const sessions = exportAll
  ? db.prepare("SELECT * FROM session_v2 ORDER BY time_created").all()
  : db.prepare("SELECT * FROM session_v2 WHERE project_id = ? ORDER BY time_created").all(project.id);
const messageStmt = db.prepare("SELECT * FROM session_message WHERE session_id = ? ORDER BY seq");
const partStmt = db.prepare("SELECT * FROM session_part WHERE session_id = ? ORDER BY ordinal");

let messageCount = 0;
let partCount = 0;
const exported = sessions.map((session) => {
  const messages = messageStmt.all(session.id).map((row) => ({ ...row, data: safeJson(row.data) }));
  const parts = partStmt.all(session.id).map((row) => ({ ...row, data: safeJson(row.data) }));
  messageCount += messages.length;
  partCount += parts.length;
  return { session: { ...session, metadata: safeJson(session.metadata) }, messages, parts };
});
db.close();

fs.mkdirSync(outDir, { recursive: true });
const manifest = {
  version: 1,
  generatedAt: new Date().toISOString(),
  database: dbPath,
  readOnly: true,
  project: project ? { id: project.id, directory: project.worktree, name: project.name } : null,
  counts: { sessions: exported.length, messages: messageCount, parts: partCount },
  note: "Read-only snapshot. OpenCode owns the session store; this file never writes to it.",
};
fs.writeFileSync(path.join(outDir, "sessions.json"), `${JSON.stringify(exported, null, 2)}\n`, "utf8");
fs.writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
console.log(`SESSION_BACKUP_OK sessions=${exported.length} messages=${messageCount} parts=${partCount} out=${outDir}`);
