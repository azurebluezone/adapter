// One plugin, one load path.
//
// OpenCode auto-discovers plugins under <config>/plugins/ (top-level .ts files
// and package directories). The self-contained ~/.opencode root is also a
// project config root for any cwd under $HOME, so a top-level plugins/*.ts is
// auto-discovered there while the same plugin is loaded from the global
// opencode.json `plugins` key from every other cwd — the same plugin ID twice
// ("Duplicate plugin ID"). The installer therefore registers the plugins/
// package directory in `plugins` and keeps the generated entrypoint nested at
// plugins/zombiecoder/entry.ts where the top-level scan cannot see it. These
// tests run the real installer and count the loader targets the documented
// discovery rules resolve, so a regression cannot reintroduce two paths.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INSTALLER = path.join(ROOT, "bin", "install.mjs");

type InstallResult = { status: number | null; stdout: string; stderr: string };

function runInstaller(args: string[], env: Record<string, string | null> = {}): Promise<InstallResult> {
  return new Promise((resolve, reject) => {
    const childEnv: Record<string, string | undefined> = {
      ...process.env,
      ZOMBIECODER_BASELINE_MODEL: "opencode/big-pickle",
    };
    for (const [key, value] of Object.entries(env)) {
      if (value === null) delete childEnv[key];
      else childEnv[key] = value;
    }
    const isolatedArgs = args.some(
      (arg) => arg === "--no-opencode" || arg.startsWith("--opencode"),
    )
      ? args
      : [...args, "--opencode", "none"];
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", INSTALLER, ...isolatedArgs],
      { cwd: ROOT, env: childEnv },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function packageServerEntry(dir: string): string | null {
  const manifestFile = path.join(dir, "package.json");
  if (fs.existsSync(manifestFile)) {
    let pkg: { exports?: unknown; module?: string; main?: string } | null = null;
    try {
      pkg = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    } catch {
      pkg = null;
    }
    const exp = pkg?.exports;
    let target: string | null = null;
    if (typeof exp === "string") target = exp;
    else if (exp && typeof exp === "object") {
      const dot = (exp as Record<string, unknown>)["."] ?? exp;
      if (typeof dot === "string") target = dot;
      else if (dot && typeof dot === "object") {
        for (const key of ["import", "default", "node", "bun"]) {
          const value = (dot as Record<string, unknown>)[key];
          if (typeof value === "string") {
            target = value;
            break;
          }
        }
        if (!target) {
          target =
            (Object.values(dot as Record<string, unknown>).find(
              (value) => typeof value === "string",
            ) as string | undefined) ?? null;
        }
      }
    }
    if (!target && typeof pkg?.module === "string") target = pkg.module;
    if (!target && typeof pkg?.main === "string") target = pkg.main;
    if (typeof target === "string") {
      const resolved = path.resolve(dir, target);
      if (fs.existsSync(resolved)) return resolved;
    }
  }
  for (const name of ["index.ts", "index.tsx", "index.js"]) {
    const full = path.join(dir, name);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

function pluginEntrypoint(target: string): string | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(target);
  } catch {
    return null;
  }
  if (stat.isFile()) return path.resolve(target);
  if (stat.isDirectory()) return packageServerEntry(target);
  return null;
}

/**
 * Reproduce OpenCode's documented local plugin resolution for one config root:
 *   1. direct .ts/.js files and immediate package directories in <root>/plugins/;
 *   2. local paths listed in opencode.json's plugins array.
 * Returns the entrypoint each source resolves to.
 */
function resolvedPluginEntrypoints(configDir: string, config: any): string[] {
  const entrypoints: string[] = [];
  const discoveryRoot = fs.existsSync(path.join(configDir, "opencode.json"))
    ? configDir
    : path.dirname(configDir);
  const pluginsDir = path.join(discoveryRoot, "plugins");
  if (fs.existsSync(pluginsDir)) {
    for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
      const full = path.join(pluginsDir, entry.name);
      if (entry.isFile() && /\.(?:ts|js)$/.test(entry.name)) {
        entrypoints.push(path.resolve(full));
      } else if (entry.isDirectory()) {
        const resolved = packageServerEntry(full);
        if (resolved) entrypoints.push(resolved);
      }
    }
  }
  for (const entry of Array.isArray(config.plugins) ? config.plugins : []) {
    const raw =
      typeof entry === "string"
        ? entry
        : entry && typeof entry === "object" && typeof entry.package === "string"
          ? entry.package
          : null;
    if (!raw) continue;
    if (!raw.startsWith(".") && !path.isAbsolute(raw)) continue;
    const resolved = pluginEntrypoint(path.resolve(discoveryRoot, raw));
    if (resolved) entrypoints.push(resolved);
  }
  return entrypoints.map((file) => {
    try {
      return fs.realpathSync(file);
    } catch {
      return path.resolve(file);
    }
  });
}

const INSTALL_ARGS = (configDir: string) => [
  "--config-dir",
  configDir,
  "--yes",
  "--no-install",
  "--no-lsp",
  "--no-mcp-check",
  "--provider-url",
  "none",
];

test("fresh install leaves exactly one discovery path for the generated plugin", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-single-plugin-"));
  const configDir = path.join(parent, ".opencode");
  const env = {
    HOME: parent,
    XDG_CONFIG_HOME: path.join(parent, ".config"),
    EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL: null,
  };
  try {
    const result = await runInstaller(INSTALL_ARGS(configDir), env);
    assert.equal(result.status, 0, String(result.stderr || result.stdout || ""));
    const config = JSON.parse(fs.readFileSync(path.join(configDir, "opencode.json"), "utf8"));
    const pluginDir = path.resolve(configDir, "plugins");
    const loader = path.join(pluginDir, "zombiecoder", "entry.ts");
    assert.ok(fs.existsSync(loader), "generated nested loader must exist");
    assert.equal(
      fs.existsSync(path.join(pluginDir, "zombiecoder.ts")),
      false,
      "top-level plugins/zombiecoder.ts would be auto-discovered a second time",
    );
    const topLevelPluginFiles = fs
      .readdirSync(pluginDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(?:ts|js)$/.test(entry.name))
      .map((entry) => entry.name);
    assert.deepEqual(topLevelPluginFiles, [], "native plugins/ scan must find no second loader");
    assert.deepEqual(
      config.plugins,
      [pluginDir],
      "opencode.json must register the plugins package directory once (needed outside $HOME)",
    );
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, "package.json"), "utf8"));
    assert.equal(manifest.exports["."], "./zombiecoder/entry.ts");
    const resolved = resolvedPluginEntrypoints(configDir, config);
    const loaderReal = fs.realpathSync(loader);
    const hits = resolved.filter((file) => file === loaderReal);
    assert.equal(hits.length, 1, `expected one plugin source, got ${hits.length}: ${resolved.join(", ")}`);
    assert.equal(resolved.length, 1, `expected exactly one discovery target, got: ${resolved.join(", ")}`);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("reinstall retires a legacy top-level loader and keeps one own entry plus owner entries", async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-single-plugin-migrate-"));
  const configDir = path.join(parent, ".opencode");
  const env = {
    HOME: parent,
    XDG_CONFIG_HOME: path.join(parent, ".config"),
    EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL: null,
  };
  try {
    const first = await runInstaller(INSTALL_ARGS(configDir), env);
    assert.equal(first.status, 0, String(first.stderr || first.stdout || ""));

    const configFile = path.join(configDir, "opencode.json");
    const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
    const pluginDir = path.resolve(configDir, "plugins");
    const loader = path.join(pluginDir, "zombiecoder", "entry.ts");
    const legacyTopLevel = path.join(pluginDir, "zombiecoder.ts");
    fs.writeFileSync(
      legacyTopLevel,
      '// GENERATED by zombiecoder-opencode — do not hand edit.\nexport { default } from "./zombiecoder/plugin.ts";\n',
    );
    const ownerEntry = { package: "./owner-other-plugin", options: { keep: true } };
    config.plugins = [
      pluginDir,
      loader,
      legacyTopLevel,
      "./plugins",
      pluginDir,
      ownerEntry,
    ];
    fs.writeFileSync(configFile, JSON.stringify(config, null, 2) + "\n");

    const second = await runInstaller(INSTALL_ARGS(configDir), env);
    assert.equal(second.status, 0, String(second.stderr || second.stdout || ""));
    assert.match(second.stdout, /retired plugins\/zombiecoder\.ts/);
    const updated = JSON.parse(fs.readFileSync(configFile, "utf8"));
    assert.deepEqual(
      updated.plugins,
      [ownerEntry, pluginDir],
      "all own registrations collapse to one plugins/ entry while the owner's plugin entry stays",
    );
    assert.equal(
      fs.existsSync(legacyTopLevel),
      false,
      "generated top-level loader must be retired so native scan cannot load it twice",
    );
    const backups = fs.readdirSync(path.join(configDir, ".backups"));
    assert.ok(
      backups.some((name) => name.startsWith("legacy-top-level-") && fs.existsSync(path.join(configDir, ".backups", name, "zombiecoder.ts"))),
      "retirement must back up the generated top-level loader",
    );
    const resolved = resolvedPluginEntrypoints(configDir, updated);
    const hits = resolved.filter((file) => file === fs.realpathSync(loader));
    assert.equal(hits.length, 1, `expected one plugin source after reinstall, got ${hits.length}`);
    assert.equal(resolved.length, 1, `expected exactly one discovery target after reinstall, got: ${resolved.join(", ")}`);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
