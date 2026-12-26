// Owner-write self-heal for installed config roots.
//
// A copied or unpacked install root can arrive with owner write/execute bits
// missing (for example 0555 directories and 0400 files). The process runs as
// that owner, so POSIX permission checks deny creating an atomic temp file in
// the directory even when group bits look writable. Restore only owner
// read/write (files) and read/write/execute (directories), preserving the
// existing group/other bits. Symlinks are never followed: a link can point
// outside the install root.

import fs from 'node:fs';
import path from 'node:path';

const FILE_BITS = 0o600;
const DIR_BITS = 0o700;

function recordError(errors, file, error) {
  errors.push({ path: file, code: String(error?.code ?? error?.message ?? error) });
}

/**
 * Restore missing owner permission bits under `root` before a write.
 * Missing roots are ignored (normal creation handles them); no-op when every
 * entry already has the owner bits. Best effort: failures are returned, never
 * thrown, so the real write error still reaches the caller with context.
 */
export function ensureOwnerWritable(root) {
  const start = path.resolve(String(root ?? ''));
  const result = { root: start, scanned: 0, changed: 0, errors: [] };

  let rootStat;
  try {
    rootStat = fs.lstatSync(start);
  } catch (error) {
    if (error?.code !== 'ENOENT') recordError(result.errors, start, error);
    return result;
  }
  if (rootStat.isSymbolicLink()) return result;

  const heal = (entryPath, stat) => {
    if (stat.isSymbolicLink()) return;
    result.scanned += 1;
    if (stat.isDirectory()) {
      const current = stat.mode & 0o777;
      if ((current & DIR_BITS) !== DIR_BITS) {
        try {
          fs.chmodSync(entryPath, current | DIR_BITS);
          result.changed += 1;
        } catch (error) {
          recordError(result.errors, entryPath, error);
          return;
        }
      }
      let entries;
      try {
        entries = fs.readdirSync(entryPath, { withFileTypes: true });
      } catch (error) {
        recordError(result.errors, entryPath, error);
        return;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) {
          result.scanned += 1;
          continue;
        }
        const full = path.join(entryPath, entry.name);
        let childStat;
        try {
          childStat = fs.lstatSync(full);
        } catch (error) {
          recordError(result.errors, full, error);
          continue;
        }
        heal(full, childStat);
      }
      return;
    }
    if (!stat.isFile()) return;
    const current = stat.mode & 0o777;
    if ((current & FILE_BITS) !== FILE_BITS) {
      try {
        fs.chmodSync(entryPath, current | FILE_BITS);
        result.changed += 1;
      } catch (error) {
        recordError(result.errors, entryPath, error);
      }
    }
  };

  heal(start, rootStat);
  return result;
}
