import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureOwnerWritable } from "../bin/fs-permissions.mjs";

function forceWritable(dir: string): void {
  try {
    fs.chmodSync(dir, 0o755);
  } catch {
    // best effort cleanup
  }
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) forceWritable(full);
    else {
      try {
        fs.chmodSync(full, 0o644);
      } catch {
        // best effort cleanup
      }
    }
  }
}

test(
  "ensureOwnerWritable self-heals read-only owned roots and skips symlinks",
  { skip: process.platform === "win32" },
  () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "zc-fs-permissions-"));
    const root = path.join(parent, "root");
    const plugins = path.join(root, "plugins");
    const nested = path.join(plugins, "zombiecoder");
    const config = path.join(root, "opencode.json");
    const script = path.join(nested, "plugin.ts");
    const outside = path.join(parent, "outside");
    const outsideFile = path.join(outside, "secret.txt");
    const fileLink = path.join(root, "outside-file-link");
    const dirLink = path.join(root, "outside-dir-link");
    try {
      fs.mkdirSync(nested, { recursive: true });
      fs.mkdirSync(outside, { recursive: true });
      fs.writeFileSync(config, "{}\n", "utf8");
      fs.writeFileSync(script, "export {};\n", "utf8");
      fs.writeFileSync(outsideFile, "outside\n", "utf8");
      fs.symlinkSync(outsideFile, fileLink);
      fs.symlinkSync(outside, dirLink);

      fs.chmodSync(config, 0o400);
      fs.chmodSync(script, 0o444);
      fs.chmodSync(outsideFile, 0o444);
      fs.chmodSync(outside, 0o555);
      fs.chmodSync(nested, 0o555);
      fs.chmodSync(plugins, 0o555);
      fs.chmodSync(root, 0o555);

      const result = ensureOwnerWritable(root);
      assert.deepEqual(result.errors, []);
      assert.ok(result.changed >= 5, `expected at least 5 healed entries, got ${result.changed}`);
      for (const dir of [root, plugins, nested]) {
        assert.equal(fs.statSync(dir).mode & 0o700, 0o700, `${dir} lacks owner rwx`);
      }
      assert.equal(fs.statSync(config).mode & 0o777, 0o600, "config file owner bits");
      assert.equal(fs.statSync(script).mode & 0o777, 0o644, "runtime file owner bits");
      assert.equal(fs.lstatSync(fileLink).isSymbolicLink(), true, "file symlink must survive");
      assert.equal(fs.lstatSync(dirLink).isSymbolicLink(), true, "dir symlink must survive");
      assert.equal(fs.statSync(outsideFile).mode & 0o777, 0o444, "symlink target mode changed");
      assert.equal(fs.statSync(outside).mode & 0o777, 0o555, "symlink target dir mode changed");

      const again = ensureOwnerWritable(root);
      assert.equal(again.changed, 0, "second run must be idempotent");
      assert.deepEqual(again.errors, []);
    } finally {
      forceWritable(parent);
      fs.chmodSync(outside, 0o755);
      fs.rmSync(parent, { recursive: true, force: true });
    }
  },
);

test("ensureOwnerWritable leaves a missing root for normal creation", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "zc-fs-missing-"));
  const missing = path.join(parent, "does-not-exist");
  try {
    const result = ensureOwnerWritable(missing);
    assert.equal(result.changed, 0);
    assert.equal(result.scanned, 0);
    assert.deepEqual(result.errors, []);
    assert.equal(fs.existsSync(missing), false, "helper must not create the root");
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
