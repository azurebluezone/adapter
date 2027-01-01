#!/usr/bin/env node
// One-command main-branch updater + configurator for ZombieCoder OpenCode.
//
// Source rule: install from origin/main, never from a dirty checkout. The
// checkout is fast-forwarded or merged when safe; otherwise a clean archive is
// extracted to ~/.zombiecoder/source-cache. The target config is backed up, then
// plugin-owned agents/MCP/provider entries are replaced by the installer.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  BUNDLED_MCP,
  PERSONA_MARKER,
  buildInstallArgs,
  chooseTarget,
  extractCredentials,
  parseArgs,
  parseOpencodeVersion,
  planGitUpdate,
  resetPluginConfig,
  verifyInstallShape,
} from './update-install-lib.mjs';
import { ensureOwnerWritable } from './fs-permissions.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const HOME = os.homedir();
const CACHE_ROOT = path.join(HOME, '.zombiecoder', 'source-cache');
const LOG_ROOT = path.join(HOME, '.zombiecoder', 'install-logs');
const SOURCE_FILES = ['package.json', 'bin/install.mjs', 'bin/fs-permissions.mjs', 'bin/quick-install.mjs', 'src/roster.ts'];
const INSTALL_TIMEOUT_MS = 15 * 60 * 1000;
const NETWORK_TIMEOUT_MS = 2 * 60 * 1000;

let opts;
try {
  opts = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(`update-install: ${error.message}`);
  console.error('Run with --help for usage.');
  process.exit(2);
}

if (opts.help) {
  printUsage();
  process.exit(0);
}

const report = {
  startedAt: new Date().toISOString(),
  argv: redactArgv(process.argv.slice(2)),
  options: null,
  target: null,
  source: null,
  commit: null,
  backup: null,
  steps: [],
  attempts: [],
  warnings: [],
  errors: [],
  checks: [],
  opencode: null,
  ok: false,
};

let LOG_DIR = null;
let LOG_FILE = null;
let SENSITIVE = [];

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function initLog() {
  if (opts.dryRun || LOG_FILE) return;
  LOG_DIR = path.join(LOG_ROOT, stamp());
  fs.mkdirSync(LOG_DIR, { recursive: true });
  LOG_FILE = path.join(LOG_DIR, 'install.log');
}

function say(line = '') {
  console.log(line);
  if (LOG_FILE) {
    try { fs.appendFileSync(LOG_FILE, `${line}\n`); } catch { /* console is still useful */ }
  }
}

function warn(message) {
  report.warnings.push(message);
  say(`WARN ${message}`);
}

function step(name, detail = '') {
  report.steps.push({ name, detail, at: new Date().toISOString() });
  say(detail ? `== ${name} - ${detail}` : `== ${name}`);
}

function redactUrl(value) {
  if (typeof value !== 'string' || !value) return value;
  try {
    const url = new URL(value);
    if (url.username) url.username = '<redacted>';
    if (url.password) url.password = '<redacted>';
    for (const key of ['key', 'api_key', 'apikey', 'token', 'secret']) {
      if (url.searchParams.has(key)) url.searchParams.set(key, '<redacted>');
    }
    return url.toString();
  } catch {
    return value;
  }
}

function redactArgv(argv) {
  const out = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--provider-key') {
      out.push(token, '<redacted>');
      index += 1;
      continue;
    }
    if (token.startsWith('--provider-key=')) {
      out.push('--provider-key=<redacted>');
      continue;
    }
    if (token === '--provider-url') {
      out.push(token, redactUrl(argv[index + 1]));
      index += 1;
      continue;
    }
    if (token.startsWith('--provider-url=')) {
      out.push(`--provider-url=${redactUrl(token.slice('--provider-url='.length))}`);
      continue;
    }
    out.push(token);
  }
  return out;
}

function publicOptions(value) {
  const copy = { ...value };
  if (copy.providerKey) copy.providerKey = '<redacted>';
  if (copy.providerUrl) copy.providerUrl = redactUrl(copy.providerUrl);
  return copy;
}

function displayArgs(args, providerUrl) {
  return args.map((arg, index) =>
    providerUrl && arg === providerUrl && args[index - 1] === '--provider-url'
      ? '<provider-url>'
      : arg,
  );
}

function printUsage() {
  const usage = [
    'Usage: node bin/update-install.mjs [options]',
    '',
    'Default action:',
    '  fetch origin/main, update the checkout when safe, install a clean main',
    '  snapshot, back up and replace plugin-owned config, register all bundled MCP',
    '  servers, then audit the result.',
    '',
    'Source:',
    '  --dir <path>          checkout to update (default: this repository)',
    '  --source <path>       use an already extracted clean source tree',
    '  --repo <url>          clone/download URL (default: GitHub adapter repo)',
    '  --branch <name>       branch to install (default: main)',
    '  --ref <git-ref>       exact ref to install instead of origin/<branch>',
    '  --offline             no fetch/download; use the current checkout/HEAD',
    '',
    'Target:',
    '  --config-dir <path>   OpenCode config root (default: detected global root)',
    '  --keep-config         merge instead of replacing plugin-owned config',
    '  --retire-other        remove a generated loader from the other global root',
    '',
    'Install:',
    '  --opencode <mode>     auto | install | none (default: auto; install if missing)',
    '  --no-opencode         config only, never require the CLI',
    '  --no-mcp              do not register the bundled local MCP servers',
    '  --no-lsp              skip the LSP toolchain and lsp config',
    '  --fast                skip provider probing and model selection',
    '  --provider-url <url>  provider base URL (reuses the previous one by default)',
    '  --provider-id <id>    provider id to replace',
    '  --provider-key <key>  API key (prefer ZOMBIECODER_PROVIDER_KEY env)',
    '  --force               force reinstall of dependencies',
    '  --no-install          skip dependency install (smoke/config-only)',
    '',
    'Safety:',
    '  --yes                 accept a corrupt config backup/reset',
    '  --dry-run             print the plan; do not fetch, back up or write',
    '  --no-verify           skip the final installer audit',
    '  --strict              fail when the OpenCode CLI is still missing',
    '  --help                show this help',
  ];
  for (const line of usage) console.log(line);
}

function run(command, args, options = {}) {
  const started = Date.now();
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: 'utf8',
    timeout: options.timeoutMs ?? NETWORK_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    status: result.status,
    signal: result.signal,
    error: result.error,
    timedOut: result.error?.code === 'ETIMEDOUT',
    text: `${result.stdout ?? ''}${result.stderr ?? ''}`,
    ms: Date.now() - started,
  };
}

function redactText(text) {
  let out = String(text ?? '');
  for (const secret of SENSITIVE) {
    if (secret && secret.length > 2) out = out.split(secret).join('<redacted>');
  }
  return out;
}

function runLogged(command, args, options = {}) {
  const result = run(command, args, options);
  result.text = redactText(result.text);
  if (LOG_FILE && result.text) {
    try { fs.appendFileSync(LOG_FILE, result.text.endsWith('\n') ? result.text : `${result.text}\n`); } catch { /* ignore */ }
  }
  return result;
}

function tail(text, count = 12) {
  return String(text ?? '').trim().split(/\r?\n/).slice(-count).join('\n');
}

function exists(file) {
  try { fs.accessSync(file); return true; } catch { return false; }
}

function safeReadJson(file) {
  try {
    return { value: JSON.parse(fs.readFileSync(file, 'utf8')), error: null, missing: false };
  } catch (error) {
    if (error.code === 'ENOENT') return { value: {}, error: null, missing: true };
    return { value: null, error, missing: false };
  }
}

// Shared installs often symlink ~/.config/opencode/opencode.json to
// ~/.opencode/opencode.json. Renaming a temp file onto the link path would
// replace the symlink with a real file and fork the two config roots, so write
// through the link target instead.
function resolveWriteTarget(file) {
  try {
    if (fs.lstatSync(file).isSymbolicLink()) return fs.realpathSync(file);
  } catch {
    /* missing or dangling link: write the caller's path */
  }
  return file;
}

function writeJson(file, value, mode = 0o600) {
  const target = resolveWriteTarget(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode });
  fs.renameSync(temp, target);
  try { fs.chmodSync(target, mode); } catch { /* windows */ }
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function copyFile(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

function isSource(dir) {
  return SOURCE_FILES.every((relative) => exists(path.join(dir, relative)));
}

function findOnPath(name) {
  const paths = String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const extensions = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const directory of paths) {
    for (const extension of extensions) {
      const candidate = path.join(directory, `${name}${extension}`);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

function detectOpencode() {
  const candidates = [
    findOnPath('opencode'),
    path.join(HOME, '.opencode', 'bin', 'opencode'),
    '/usr/local/bin/opencode',
    '/usr/bin/opencode',
  ];
  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate) || !exists(candidate)) continue;
    seen.add(candidate);
    const result = run(candidate, ['--version'], { timeoutMs: 10000 });
    const parsed = parseOpencodeVersion(result.text);
    if (result.status === 0 && parsed && parsed.major >= 2) {
      return { path: candidate, version: parsed.version, major: parsed.major };
    }
  }
  return null;
}

function git(dir, args, timeoutMs = NETWORK_TIMEOUT_MS) {
  return runLogged('git', ['-C', dir, ...args], { timeoutMs });
}

function gitText(dir, args, timeoutMs = NETWORK_TIMEOUT_MS) {
  return git(dir, args, timeoutMs).text.trim();
}

// Update a clean checkout in place. Dirty/diverged trees are left untouched;
// the caller installs the remote commit from a clean archive instead.
function updateCheckout(checkout, branch) {
  const insideRepo = git(checkout, ['rev-parse', '--is-inside-work-tree'], 15000);
  if (insideRepo.status !== 0 || insideRepo.text.trim() !== 'true') {
    return { mode: 'not-git', remoteRef: 'HEAD', reason: 'not a git checkout' };
  }
  if (opts.offline) {
    return { mode: 'offline', remoteRef: 'HEAD', reason: 'offline mode' };
  }
  const fetch = git(checkout, ['fetch', '--prune', 'origin', branch]);
  if (fetch.status !== 0) {
    warn(`git fetch failed: ${tail(fetch.text, 4) || fetch.error?.message || 'unknown error'}`);
  }
  let remoteRef = `origin/${branch}`;
  if (git(checkout, ['rev-parse', '--verify', remoteRef], 15000).status !== 0) {
    remoteRef = 'HEAD';
  }
  const head = gitText(checkout, ['rev-parse', 'HEAD'], 15000);
  const remote = gitText(checkout, ['rev-parse', remoteRef], 15000);
  const base = head && remote ? gitText(checkout, ['merge-base', head, remote], 15000) : '';
  const dirty = git(checkout, ['status', '--porcelain'], 30000).text.trim().length > 0;
  const plan = planGitUpdate({ dirty, head, remote, base });
  if (plan.action === 'current' || plan.action === 'ahead') {
    return { mode: plan.action, remoteRef, head, remote, dirty, reason: plan.reason };
  }
  if (plan.action === 'fast-forward') {
    const merge = git(checkout, ['merge', '--ff-only', remoteRef]);
    if (merge.status === 0) return { mode: 'fast-forward', remoteRef, head, remote, dirty, reason: plan.reason };
    warn(`fast-forward failed: ${tail(merge.text, 4)}`);
    return { mode: 'archive-fallback', remoteRef, head, remote, dirty, reason: 'fast-forward failed' };
  }
  if (plan.action === 'merge') {
    const merge = git(checkout, ['merge', '--no-edit', remoteRef]);
    if (merge.status === 0) return { mode: 'merge', remoteRef, head, remote, dirty, reason: plan.reason };
    git(checkout, ['merge', '--abort'], 30000);
    warn(`merge conflict; local checkout preserved and clean archive used: ${tail(merge.text, 4)}`);
    return { mode: 'archive-fallback', remoteRef, head, remote, dirty, reason: 'merge conflict' };
  }
  if (plan.action === 'clean-source') {
    return { mode: 'archive-fallback', remoteRef, head, remote, dirty, reason: plan.reason };
  }
  return { mode: 'fresh-clone', remoteRef: 'HEAD', reason: plan.reason };
}

function pruneCache() {
  try {
    const dirs = fs.readdirSync(CACHE_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('source-'))
      .map((entry) => ({ name: entry.name, time: fs.statSync(path.join(CACHE_ROOT, entry.name)).mtimeMs }))
      .sort((left, right) => right.time - left.time);
    for (const entry of dirs.slice(3)) {
      fs.rmSync(path.join(CACHE_ROOT, entry.name), { recursive: true, force: true });
    }
  } catch { /* cache pruning is optional */ }
}

function materialize(checkout, ref) {
  const commit = gitText(checkout, ['rev-parse', ref], 15000);
  if (!commit) return null;
  const destination = path.join(CACHE_ROOT, `source-${commit.slice(0, 12)}`);
  if (isSource(destination)) return { source: destination, commit };
  fs.mkdirSync(CACHE_ROOT, { recursive: true });
  const tarFile = path.join(CACHE_ROOT, `${commit}.tar`);
  const archive = git(checkout, ['archive', '--format=tar', '--output', tarFile, commit], 180000);
  if (archive.status !== 0) {
    warn(`git archive failed: ${tail(archive.text, 4)}`);
    return null;
  }
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  const extract = run('tar', ['-xf', tarFile, '-C', destination], { timeoutMs: 180000 });
  fs.rmSync(tarFile, { force: true });
  if (extract.status !== 0 || !isSource(destination)) {
    warn(`archive extraction failed: ${tail(extract.text, 4)}`);
    fs.rmSync(destination, { recursive: true, force: true });
    return null;
  }
  pruneCache();
  return { source: destination, commit };
}

function archiveUrl() {
  const base = opts.repo.replace(/\.git$/i, '');
  if (/github\.com/i.test(base)) {
    const repoPath = base.replace(/^.*github\.com[\/:]/i, '');
    return `https://codeload.github.com/${repoPath}/tar.gz/refs/heads/${opts.branch}`;
  }
  return `${base}/archive/refs/heads/${opts.branch}.tar.gz`;
}

async function downloadSource() {
  const destination = path.join(CACHE_ROOT, `download-${opts.branch.replace(/[^A-Za-z0-9._-]/g, '_')}`);
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  const archive = path.join(CACHE_ROOT, 'source.tar.gz');
  const url = archiveUrl();
  say(`SOURCE download ${url}`);
  let downloaded = false;
  try {
    const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
    downloaded = true;
  } catch (error) {
    warn(`fetch download failed: ${error.message}`);
  }
  if (!downloaded && findOnPath('curl')) {
    const curl = run('curl', ['-fL', '--max-time', '120', '-o', archive, url]);
    downloaded = curl.status === 0;
    if (!downloaded) warn(`curl download failed: ${tail(curl.text, 3)}`);
  }
  if (!downloaded && findOnPath('wget')) {
    const wget = run('wget', ['-q', '-T', '120', '-O', archive, url]);
    downloaded = wget.status === 0;
    if (!downloaded) warn(`wget download failed: ${tail(wget.text, 3)}`);
  }
  if (!downloaded) {
    fs.rmSync(destination, { recursive: true, force: true });
    return null;
  }
  const extract = run('tar', ['-xzf', archive, '-C', destination, '--strip-components=1'], { timeoutMs: 180000 });
  fs.rmSync(archive, { force: true });
  if (extract.status !== 0 || !isSource(destination)) {
    warn(`downloaded archive extraction failed: ${tail(extract.text, 4)}`);
    fs.rmSync(destination, { recursive: true, force: true });
    return null;
  }
  return { source: destination, commit: 'download' };
}

function cloneSource() {
  if (!findOnPath('git')) return null;
  const destination = path.join(CACHE_ROOT, `clone-${opts.branch.replace(/[^A-Za-z0-9._-]/g, '_')}`);
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(CACHE_ROOT, { recursive: true });
  const clone = runLogged('git', ['clone', '--depth', '1', '--branch', opts.branch, opts.repo, destination], { timeoutMs: 180000 });
  if (clone.status !== 0) {
    warn(`git clone failed: ${tail(clone.text, 4)}`);
    return null;
  }
  return materialize(destination, 'HEAD');
}

async function syncSource() {
  const checkout = path.resolve(opts.dir || ROOT);
  if (opts.source) {
    const explicit = path.resolve(opts.source);
    if (!isSource(explicit)) throw new Error(`--source is not a complete ZombieCoder tree: ${explicit}`);
    return { source: explicit, commit: exists(path.join(explicit, '.git')) ? (gitText(explicit, ['rev-parse', 'HEAD'], 15000) || 'local') : 'local', mode: 'explicit' };
  }
  if (opts.offline) {
    if (isSource(checkout)) {
      const commit = exists(path.join(checkout, '.git')) ? gitText(checkout, ['rev-parse', 'HEAD'], 15000) : 'local';
      say(`SOURCE offline tree ${checkout}`);
      return { source: checkout, commit: commit || 'local', mode: 'offline-tree' };
    }
    throw new Error(`offline mode needs a complete source tree at ${checkout}`);
  }
  if (isSource(checkout)) {
    const update = updateCheckout(checkout, opts.branch);
    say(`SOURCE checkout ${update.mode} (${update.reason})`);
    if (update.mode === 'not-git') {
      warn(`${checkout} is not a git checkout; installing the current complete tree`);
      return { source: checkout, commit: 'local', mode: 'current-tree' };
    }
    const ref = opts.ref || update.remoteRef || 'HEAD';
    const clean = materialize(checkout, ref);
    if (clean) return { ...clean, mode: update.mode, ref };
    warn('clean archive unavailable; trying clone/download before using the current tree');
    const cloned = cloneSource();
    if (cloned) return { ...cloned, mode: 'clone-fallback' };
    const downloaded = await downloadSource();
    if (downloaded) return { ...downloaded, mode: 'download-fallback' };
    warn('clone/download unavailable; falling back to the current checkout tree');
    return { source: checkout, commit: gitText(checkout, ['rev-parse', 'HEAD'], 15000) || 'local', mode: 'current-tree' };
  }
  say(`SOURCE no checkout at ${checkout}; cloning ${opts.repo}`);
  const cloned = cloneSource();
  if (cloned) return { ...cloned, mode: 'clone' };
  const downloaded = await downloadSource();
  if (downloaded) return { ...downloaded, mode: 'download' };
  throw new Error('no usable source: clone and download both failed');
}

function backupTarget(target, configFile, zombieFile) {
  const backup = path.join(LOG_DIR, 'backup');
  fs.mkdirSync(backup, { recursive: true });
  const files = [
    configFile,
    zombieFile,
    path.join(target, 'zombiecoder', 'models.json'),
    path.join(target, 'zombiecoder', 'install-proof.json'),
    path.join(target, 'plugins', 'zombiecoder.ts'),
    path.join(target, 'plugins', 'zombiecoder', 'entry.ts'),
    path.join(target, 'plugins', 'package.json'),
  ];
  for (const file of files) {
    if (!exists(file) || !inside(target, file)) continue;
    const destination = path.join(backup, path.relative(target, file));
    copyFile(file, destination);
  }
  const agents = path.join(target, 'agents');
  if (exists(agents)) fs.cpSync(agents, path.join(backup, 'agents'), { recursive: true });
  report.backup = backup;
  return backup;
}

function removeGeneratedAgents(target) {
  const agents = path.join(target, 'agents');
  if (!exists(agents)) return 0;
  let removed = 0;
  for (const name of fs.readdirSync(agents)) {
    if (!name.endsWith('.md')) continue;
    const file = path.join(agents, name);
    let content = '';
    try { content = fs.readFileSync(file, 'utf8'); } catch { continue; }
    if (name === 'kobir.md' || content.includes(PERSONA_MARKER)) {
      fs.rmSync(file, { force: true });
      removed += 1;
    }
  }
  return removed;
}

function removeRuntimeState(target) {
  const files = [
    path.join(target, 'zombiecoder', 'config.json'),
    path.join(target, 'zombiecoder', 'models.json'),
    path.join(target, 'zombiecoder', 'install-proof.json'),
    path.join(target, 'zombiecoder', 'mcp.json'),
  ];
  for (const file of files) {
    if (exists(file) && inside(target, file)) fs.rmSync(file, { force: true });
  }
}

function markerRoot(root) {
  return exists(path.join(root, 'opencode.json')) || exists(path.join(root, 'zombiecoder', 'config.json'));
}

function otherRoot(target) {
  const legacy = path.join(HOME, '.opencode');
  const xdg = process.env.XDG_CONFIG_HOME || path.join(HOME, '.config');
  const canonical = path.join(xdg, 'opencode');
  // An explicit project/temp target must never trigger retirement of a real
  // global loader; only compare the two global roots with each other.
  if (target !== legacy && target !== canonical) return null;
  return [legacy, canonical].find((root) => root !== target && markerRoot(root)) || null;
}

function retireLoader(root) {
  const entry = path.join(root, 'plugins', 'zombiecoder.ts');
  if (!exists(entry)) return false;
  const content = fs.readFileSync(entry, 'utf8');
  if (!content.includes('GENERATED by zombiecoder-opencode')) {
    warn(`other root has a non-generated plugin entry; left untouched: ${entry}`);
    return false;
  }
  const backup = path.join(LOG_DIR, 'retired', path.basename(root));
  copyFile(entry, path.join(backup, 'zombiecoder.ts'));
  fs.rmSync(entry, { force: true });
  say(`RETIRED duplicate loader ${entry} (backup: ${backup})`);
  return true;
}

function printChecks(shape, entryOk, audit, installed, cliAfter) {
  say('');
  for (const check of shape.checks) {
    say(`${check.ok ? 'PASS' : 'FAIL'} ${check.name}${check.detail ? `: ${check.detail}` : ''}`);
  }
  say(`${entryOk ? 'PASS' : 'FAIL'} plugin.entrypoint`);
  if (audit) say(`${audit.status === 0 ? 'PASS' : 'FAIL'} audit-install`);
  say(`${installed ? 'PASS' : 'FAIL'} installer.exit`);
  say(`${cliAfter || opts.noOpencode ? 'PASS' : 'WARN'} opencode.cli: ${cliAfter ? cliAfter.version : 'not found'}`);
}

function dryRunPlan(target, config, zombie, credentials, cli) {
  const source = path.resolve(opts.source || opts.dir || ROOT);
  if (!isSource(source)) throw new Error(`dry-run source is incomplete: ${source}`);
  const reset = resetPluginConfig(config, { providerId: credentials.providerId });
  const mode = opts.noOpencode ? 'none' : (opts.opencode === 'auto' ? (cli ? 'auto' : 'install') : opts.opencode);
  const providerUrl = opts.fast ? null : (opts.providerUrl ?? (credentials.providerUrl || null));
  const providerId = opts.providerId ?? (credentials.providerId || null);
  const args = buildInstallArgs({
    source,
    target,
    attempt: 0,
    opencodeMode: mode,
    opts: { ...opts, providerUrl, providerId },
  });
  say(`PLAN target=${target}`);
  say(`PLAN source=${source}`);
  say(`PLAN existing=${exists(target)} keepConfig=${opts.keepConfig}`);
  say(`PLAN reset agents=${reset.removed.agents.length} mcp=${reset.removed.mcp.length} provider=${reset.removed.providers.length}`);
  if (!opts.keepConfig) say(`PLAN backup=${path.join(LOG_ROOT, '<timestamp>', 'backup')}`);
  say(`PLAN opencode=${mode}${cli ? ` (found ${cli.version})` : ' (will download)'}`);
  say(`PLAN install=${process.execPath} ${displayArgs(args, providerUrl).join(' ')}`);
  say('PLAN no fetch, backup or write performed');
}

async function main() {
  initLog();
  report.options = publicOptions(opts);
  step('preflight');
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (!Number.isFinite(nodeMajor) || nodeMajor < 20) {
    throw new Error(`Node.js 20+ is required (found ${process.versions.node})`);
  }
  say(`RUNTIME node ${process.versions.node} on ${process.platform}`);

  let cli = detectOpencode();
  report.opencode = cli ? { path: cli.path, version: cli.version } : null;
  if (cli) say(`FOUND opencode ${cli.version} at ${cli.path}`);
  else say('FOUND opencode: no V2 binary; install mode will try to download it');

  const target = chooseTarget({
    explicit: opts.configDir,
    home: HOME,
    xdgConfig: process.env.XDG_CONFIG_HOME,
    opencodePath: cli?.path,
    exists,
    realpath: (file) => {
      try { return fs.realpathSync(file); } catch { return null; }
    },
  });
  report.target = target;
  say(`TARGET ${target}`);

  const configFile = path.join(target, 'opencode.json');
  const jsoncFile = path.join(target, 'opencode.jsonc');
  const zombieFile = path.join(target, 'zombiecoder', 'config.json');
  if (exists(jsoncFile) && !exists(configFile)) {
    throw new Error(`refusing to replace ${jsoncFile}; convert it to opencode.json or pass --config-dir`);
  }
  if (exists(jsoncFile)) warn(`both opencode.jsonc and opencode.json exist in ${target}; jsonc is ignored by the installer`);

  const configRead = safeReadJson(configFile);
  if (configRead.error) {
    if (!opts.yes) {
      throw new Error(`cannot parse ${configFile}: ${configRead.error.message}; rerun with --yes to back it up and rebuild`);
    }
    warn(`corrupt ${configFile} will be backed up and replaced`);
  }
  const zombieRead = safeReadJson(zombieFile);
  if (zombieRead.error) warn(`cannot parse ${zombieFile}; plugin runtime config will be recreated`);
  let config = configRead.value ?? {};
  const zombie = zombieRead.value ?? {};
  const credentials = extractCredentials(config, zombie);

  if (opts.dryRun) {
    dryRunPlan(target, config, zombie, credentials, cli);
    return 0;
  }

  const other = otherRoot(target);
  if (other) {
    warn(`another global root exists: ${other}; only ${target} is updated`);
    if (opts.retireOther) retireLoader(other);
  }

  step('source');
  const sourceInfo = await syncSource();
  report.source = sourceInfo.source;
  report.commit = sourceInfo.commit;
  say(`SOURCE ready ${sourceInfo.source} (${sourceInfo.mode}, ${sourceInfo.commit})`);

  // The owner may have a read-only installed root (0555 dirs, 0400 files). Heal
  // missing owner permission bits before the config reset or the installer
  // writes, otherwise the atomic temp file fails with EACCES.
  const healed = ensureOwnerWritable(target);
  if (healed.changed > 0) {
    say(`HEAL owner write permissions restored on ${healed.changed} entries under ${target}`);
  }
  if (healed.errors.length > 0) {
    warn(`could not restore owner write permissions on ${healed.errors.length} entries under ${target}`);
  }

  if (!opts.keepConfig) {
    step('config reset', 'backup + replace plugin-owned entries');
    const reset = resetPluginConfig(config, { providerId: credentials.providerId });
    backupTarget(target, configFile, zombieFile);
    say(`BACKUP ${report.backup}`);
    writeJson(configFile, reset.config);
    removeRuntimeState(target);
    const removedAgents = removeGeneratedAgents(target);
    config = reset.config;
    report.reset = { ...reset.removed, agentFiles: removedAgents };
    say(`RESET agents=${reset.removed.agents.length} files=${removedAgents} mcp=${reset.removed.mcp.length} provider=${reset.removed.providers.length}`);
  } else {
    step('config merge', '--keep-config requested');
    fs.mkdirSync(target, { recursive: true });
  }

  const providerUrl = opts.fast ? null : (opts.providerUrl ?? (credentials.providerUrl || null));
  const providerId = opts.providerId ?? (credentials.providerId || null);
  // A key is only useful with a real provider URL. `none` is the installer's
  // explicit "no provider" value; do not carry the old secret into that state.
  const hasProvider = typeof providerUrl === 'string' && providerUrl.length > 0 && providerUrl !== 'none';
  const providerKey = hasProvider ? (opts.providerKey ?? (credentials.providerKey || null)) : null;
  SENSITIVE = [providerKey, providerUrl].filter((value) => typeof value === 'string' && value.length > 2 && value !== 'none');
  let opencodeMode = opts.noOpencode ? 'none' : (opts.opencode === 'auto' ? (cli ? 'auto' : 'install') : opts.opencode);
  let last = null;
  let usedAttempt = 0;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    usedAttempt = attempt;
    const args = buildInstallArgs({
      source: sourceInfo.source,
      target,
      attempt,
      opencodeMode,
      opts: { ...opts, providerUrl, providerId },
    });
    step('install', `attempt ${attempt + 1}/3, opencode=${opencodeMode}`);
    const displayedArgs = displayArgs(args, providerUrl);
    say(`RUN ${process.execPath} ${displayedArgs.join(' ')}`);
    const env = { ...process.env };
    if (providerKey) env.ZOMBIECODER_PROVIDER_KEY = providerKey;
    last = runLogged(process.execPath, args, { cwd: sourceInfo.source, env, timeoutMs: INSTALL_TIMEOUT_MS });
    report.attempts.push({
      attempt: attempt + 1,
      opencodeMode,
      status: last.status,
      signal: last.signal,
      timedOut: last.timedOut,
      ms: last.ms,
      args: displayedArgs,
      tail: tail(last.text, 10),
    });
    if (last.status === 0) break;
    if (last.status === 3) {
      warn('installer stopped for low disk space; free space and rerun');
      break;
    }
    if (attempt < 2) {
      say(`FAIL installer attempt ${attempt + 1} (exit ${last.status ?? 'timeout'}); trying a narrower fallback`);
    }
    if (attempt === 0 && opencodeMode === 'install' && !detectOpencode()) {
      opencodeMode = 'none';
      warn('OpenCode download failed; retrying config-only with --opencode none');
    }
  }

  step('verify');
  const afterConfig = safeReadJson(configFile);
  const afterZombie = safeReadJson(zombieFile);
  const expectedMcp = opts.noMcp ? [] : BUNDLED_MCP;
  const shape = verifyInstallShape({
    config: afterConfig.value ?? {},
    zombieConfig: afterZombie.value ?? {},
    expectedMcp,
  });
  const entrypoint = path.join(target, 'plugins', 'zombiecoder', 'entry.ts');
  let entryOk = exists(entrypoint) && fs.readFileSync(entrypoint, 'utf8').includes('GENERATED by zombiecoder-opencode');
  if (!entryOk) shape.problems.push('plugins/zombiecoder/entry.ts is missing or not generated');
  const manifest = safeReadJson(path.join(target, 'plugins', 'package.json'));
  const manifestOk =
    Boolean(manifest.value) &&
    (manifest.value.name === 'zombiecoder-local-plugin' || manifest.value.name === 'zombiecoder-local-plugin-next') &&
    manifest.value.exports?.['.'] === './zombiecoder/entry.ts';
  if (!manifestOk) {
    entryOk = false;
    shape.problems.push('plugins/package.json does not export ./zombiecoder/entry.ts');
  }
  const pluginDir = path.resolve(target, 'plugins');
  const registered =
    Array.isArray(afterConfig.value?.plugins) &&
    afterConfig.value.plugins.some((item) => typeof item === 'string' && path.resolve(target, item) === pluginDir);
  if (!registered) {
    entryOk = false;
    shape.problems.push('opencode.json plugins does not register the plugins directory');
  }
  const servers = afterConfig.value?.mcp?.servers ?? {};
  for (const name of expectedMcp) {
    const command = servers[name]?.command;
    const commandFile = Array.isArray(command) ? command[command.length - 1] : '';
    if (commandFile && !exists(commandFile)) {
      shape.problems.push(`mcp.${name} command file is missing: ${commandFile}`);
    }
  }
  shape.ok = shape.problems.length === 0;

  let audit = null;
  const auditScript = path.join(sourceInfo.source, 'scripts', 'audit-install.mjs');
  const skipAudit = opts.noVerify || opts.noLsp || usedAttempt >= 2;
  if (!skipAudit && exists(auditScript)) {
    step('audit');
    const args = ['--experimental-strip-types', auditScript, '--config', target, '--install', target];
    if (!opts.noMcp) args.push('--require-mcp');
    const result = runLogged(process.execPath, args, { cwd: sourceInfo.source, timeoutMs: 90000 });
    audit = { status: result.status, timedOut: result.timedOut, text: tail(result.text, 12) };
    if (result.status !== 0) {
      say(`FAIL audit: ${audit.text}`);
    }
  } else {
    warn(skipAudit ? 'audit skipped (degraded or --no-verify)' : 'audit script missing');
  }

  const cliAfter = detectOpencode();
  report.opencode = cliAfter ? { path: cliAfter.path, version: cliAfter.version } : null;
  report.checks = shape.checks;
  report.audit = audit;
  report.shape = { ok: shape.ok, problems: shape.problems };
  const installed = last?.status === 0;
  const cliOk = Boolean(cliAfter) || opts.noOpencode || !opts.strict;
  const ok = installed && shape.ok && (audit ? audit.status === 0 : true) && cliOk;
  report.ok = ok;
  report.finishedAt = new Date().toISOString();
  printChecks(shape, entryOk, audit, installed, cliAfter);
  if (!opts.noMcp && !opts.noLsp) {
    say(`MCP ${BUNDLED_MCP.filter((name) => shape.checks.some((check) => check.name === `mcp.${name}` && check.ok)).join(', ') || 'none'}`);
  }
  for (const problem of shape.problems) say(`PROBLEM ${problem}`);
  for (const message of report.warnings) say(`WARN ${message}`);
  say('');
  say(`RESULT ${ok ? 'PASS' : 'FAIL'}`);
  say(`TARGET ${target}`);
  say(`SOURCE ${sourceInfo.commit} (${sourceInfo.mode})`);
  if (report.backup) say(`BACKUP ${report.backup}`);
  if (LOG_FILE) say(`LOG ${LOG_FILE}`);
  writeJson(path.join(LOG_DIR, 'report.json'), report);
  return ok ? 0 : 1;
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((error) => {
    report.ok = false;
    report.finishedAt = new Date().toISOString();
    report.errors.push(error.message);
    say(`FAIL ${error.message}`);
    if (LOG_DIR) {
      try { writeJson(path.join(LOG_DIR, 'report.json'), report); } catch { /* ignore */ }
    }
    process.exitCode = 1;
  });
