import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  BUNDLED_MCP,
  buildInstallArgs,
  chooseTarget,
  parseArgs,
  planGitUpdate,
  resetPluginConfig,
  verifyInstallShape,
} from '../bin/update-install-lib.mjs';

const ROOT = process.cwd();

function completeConfig(): any {
  const config: any = {
    agents: {},
    mcp: { servers: {} },
    permissions: [
      { action: 'goal_contract.open', resource: '*', effect: 'ask' },
      { action: 'goal_contract.close', resource: '*', effect: 'ask' },
    ],
  };
  for (let index = 0; index < 10; index += 1) config.agents[`agent-${index}`] = {};
  for (const name of BUNDLED_MCP) config.mcp.servers[name] = { type: 'local', command: ['node', `/tmp/${name}.mjs`] };
  return config;
}

test('parseArgs keeps defaults and rejects unknown flags', () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.branch, 'main');
  assert.equal(defaults.opencode, 'auto');
  assert.equal(defaults.dryRun, false);
  const parsed = parseArgs(['--config-dir', '/tmp/zc', '--keep-config', '--no-mcp', '--yes']);
  assert.equal(parsed.configDir, '/tmp/zc');
  assert.equal(parsed.keepConfig, true);
  assert.equal(parsed.noMcp, true);
  assert.equal(parsed.yes, true);
  assert.throws(() => parseArgs(['--unknown']), /unknown option/);
  assert.throws(() => parseArgs(['--config-dir']), /needs a value/);
});

test('planGitUpdate never resets a dirty or conflicted tree', () => {
  assert.equal(planGitUpdate({ dirty: true, head: 'a', remote: 'b', base: 'a' }).action, 'clean-source');
  assert.equal(planGitUpdate({ dirty: false, head: 'a', remote: 'a', base: 'a' }).action, 'current');
  assert.equal(planGitUpdate({ dirty: false, head: 'a', remote: 'b', base: 'a' }).action, 'fast-forward');
  assert.equal(planGitUpdate({ dirty: false, head: 'b', remote: 'a', base: 'a' }).action, 'ahead');
  assert.equal(planGitUpdate({ dirty: false, head: 'b', remote: 'c', base: 'a' }).action, 'merge');
  assert.equal(planGitUpdate({}).action, 'fresh-clone');
});

test('resetPluginConfig removes generated state but keeps user state', () => {
  const config = {
    agents: {
      manu: { system: '## ZombieCoder Shared Rules (bound by plugin — do not remove)' },
      mine: { system: 'my own agent' },
      kobir: { system: 'legacy' },
    },
    mcp: {
      servers: {
        cdp: { type: 'local' },
        'image-brand': { type: 'local' },
        'public-api': { type: 'local' },
        zombiecoder: { type: 'remote' },
        mine: { type: 'remote', url: 'https://example.test' },
      },
      old: { type: 'local' },
    },
    permissions: [{ action: 'shell', resource: '*', effect: 'ask' }],
    providers: { zc: { settings: { baseURL: 'https://gateway.test' } }, keep: {} },
    model: 'zc/model',
    small_model: 'zc/small',
    default_agent: 'manu',
  };
  const { config: next, removed } = resetPluginConfig(config, { providerId: 'zc' });
  assert.deepEqual(Object.keys(next.agents).sort(), ['mine']);
  assert.deepEqual(removed.agents.sort(), ['kobir', 'manu']);
  assert.deepEqual(Object.keys(next.mcp.servers).sort(), ['mine', 'old']);
  assert.deepEqual(removed.mcp.sort(), ['cdp', 'image-brand', 'public-api', 'zombiecoder']);
  assert.deepEqual(Object.keys(next.providers), ['keep']);
  assert.equal(next.model, undefined);
  assert.equal(next.small_model, undefined);
  assert.equal(next.default_agent, undefined);
  assert.deepEqual(next.permissions, config.permissions);
});
test('reset removes managed ids without a marker and stale model refs', () => {
  const config: any = {
    agents: {
      zombiecoder: { system: 'old config without the current marker' },
      mine: { system: 'my own agent' },
    },
    mcp: {
      servers: { cdp: { type: 'local' }, mine: { type: 'remote' } },
      timeout: 5000,
    },
    providers: {},
    model: 'gone/model',
    small_model: 'gone/small',
  };
  const { config: next, removed } = resetPluginConfig(config, { providerId: 'gone' });
  assert.deepEqual(Object.keys(next.agents), ['mine']);
  assert.deepEqual(removed.agents, ['zombiecoder']);
  assert.deepEqual(Object.keys(next.mcp.servers), ['mine']);
  assert.equal(next.mcp.timeout, 5000);
  assert.equal(next.model, undefined);
  assert.equal(next.small_model, undefined);
});

test('verifyInstallShape requires agents, all bundled MCP and mcpAllow', () => {
  const config = completeConfig();
  const zombie = { mcpAllow: [...BUNDLED_MCP] };
  const good = verifyInstallShape({ config, zombieConfig: zombie });
  assert.equal(good.ok, true, good.problems.join('; '));
  const noMcp: any = completeConfig();
  delete noMcp.mcp.servers['public-api'];
  const bad = verifyInstallShape({ config: noMcp, zombieConfig: { mcpAllow: ['cdp'] } });
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.some((problem) => problem.includes('public-api')));
  assert.ok(bad.problems.some((problem) => problem.includes('mcpAllow')));
  const disabled = verifyInstallShape({ config, zombieConfig: {}, expectedMcp: [] });
  assert.equal(disabled.ok, true);
});

test('chooseTarget follows the active CLI and prefers the canonical root by default', () => {
  const home = '/home/u';
  const xdgConfig = '/home/u/.config';
  const legacy = path.join(home, '.opencode');
  const canonical = path.join(xdgConfig, 'opencode');
  const both = new Set([path.join(legacy, 'opencode.json'), path.join(canonical, 'opencode.json')]);
  const exists = (file: string) => both.has(file);
  assert.equal(chooseTarget({ explicit: '/tmp/x', home, xdgConfig, exists }).endsWith('/tmp/x'), true);
  assert.equal(chooseTarget({ home, xdgConfig, opencodePath: path.join(legacy, 'bin', 'opencode'), exists }), canonical);
  assert.equal(chooseTarget({ home, xdgConfig, opencodePath: '/usr/bin/opencode', exists }), canonical);
  const legacyOnly = (file: string) => both.has(file) && file.startsWith(legacy);
  assert.equal(chooseTarget({ home, xdgConfig, opencodePath: '/usr/bin/opencode', exists: legacyOnly }), legacy);
  const realpath = (file: string) =>
    file === path.join(canonical, 'opencode.json') ? path.join(legacy, 'opencode.json') : file;
  assert.equal(
    chooseTarget({ home, xdgConfig, opencodePath: '/usr/bin/opencode', exists, realpath }),
    legacy,
  );
  const realOther = () => '/home/u/other/opencode.json';
  assert.equal(
    chooseTarget({ home, xdgConfig, opencodePath: '/usr/bin/opencode', exists, realpath: realOther }),
    canonical,
  );
});

test('buildInstallArgs degrades only after a failed attempt', () => {
  const base = {
    source: '/src',
    target: '/cfg',
    opts: { providerUrl: 'https://gateway.test', providerId: 'zc' },
    opencodeMode: 'install',
  };
  const first = buildInstallArgs({ ...base, attempt: 0 });
  assert.ok(first.includes('--opencode'));
  assert.ok(!first.includes('--no-probe-tools'));
  assert.ok(first.includes('--provider-url'));
  assert.ok(!first.some((arg) => arg.includes('secret')));
  const third = buildInstallArgs({ ...base, attempt: 2 });
  assert.ok(third.includes('--no-probe-tools'));
  assert.ok(third.includes('--no-mcp-check'));
  assert.ok(third.includes('--no-lsp'));
});

test('updater dry-run does not create the target or a log', () => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-update-dry-'));
  try {
    const result = spawnSync(process.execPath, [
      path.join(ROOT, 'bin', 'update-install.mjs'),
      '--dry-run', '--offline', '--dir', ROOT, '--config-dir', target,
      '--no-opencode', '--no-verify',
    ], { encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`PLAN target=${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(result.stdout, /PLAN no fetch, backup or write performed/);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test(
  'updater writes through a symlinked canonical config and keeps one legacy root',
  { skip: process.platform === 'win32' },
  () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-update-symlink-'));
    const legacy = path.join(home, '.opencode');
    const canonical = path.join(home, '.config', 'opencode');
    const legacyConfig = path.join(legacy, 'opencode.json');
    const canonicalConfig = path.join(canonical, 'opencode.json');
    try {
      fs.mkdirSync(legacy, { recursive: true });
      fs.mkdirSync(canonical, { recursive: true });
      fs.writeFileSync(
        legacyConfig,
        `${JSON.stringify({
          agents: {},
          mcp: { servers: {} },
          permissions: [
            { action: 'goal_contract.open', resource: '*', effect: 'ask' },
            { action: 'goal_contract.close', resource: '*', effect: 'ask' },
          ],
        }, null, 2)}\n`,
        'utf8',
      );
      fs.symlinkSync(legacyConfig, canonicalConfig);
      const env = {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, '.config'),
      };
      const result = spawnSync(
        process.execPath,
        [
          path.join(ROOT, 'bin', 'update-install.mjs'),
          '--offline',
          '--dir', ROOT,
          '--no-opencode',
          '--no-mcp',
          '--no-lsp',
          '--no-install',
          '--no-verify',
          '--fast',
          '--yes',
        ],
        { encoding: 'utf8', timeout: 120000, env },
      );
      assert.equal(
        result.status,
        0,
        `updater failed\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
      );
      assert.match(result.stdout, new RegExp(`TARGET .*${legacy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      assert.equal(fs.lstatSync(canonicalConfig).isSymbolicLink(), true, 'canonical symlink was replaced');
      assert.equal(fs.realpathSync(canonicalConfig), legacyConfig);
      assert.ok(
        fs.existsSync(path.join(legacy, 'plugins', 'zombiecoder', 'entry.ts')),
        'nested entrypoint missing at the legacy root',
      );
      assert.equal(fs.existsSync(path.join(canonical, 'plugins')), false, 'canonical root was forked');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  },
);

test(
  'updater self-heals a read-only config root and passes offline',
  { skip: process.platform === 'win32' },
  () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-update-readonly-'));
    const target = path.join(home, '.opencode');
    const configFile = path.join(target, 'opencode.json');
    try {
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(
        configFile,
        `${JSON.stringify({
          agents: {},
          mcp: { servers: {} },
          permissions: [
            { action: 'goal_contract.open', resource: '*', effect: 'ask' },
            { action: 'goal_contract.close', resource: '*', effect: 'ask' },
          ],
        }, null, 2)}\n`,
        'utf8',
      );
      fs.chmodSync(configFile, 0o400);
      fs.chmodSync(target, 0o555);
      const env = {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, '.config'),
      };
      const result = spawnSync(
        process.execPath,
        [
          path.join(ROOT, 'bin', 'update-install.mjs'),
          '--offline',
          '--dir', ROOT,
          '--config-dir', target,
          '--no-opencode',
          '--no-mcp',
          '--no-lsp',
          '--no-install',
          '--no-verify',
          '--fast',
          '--yes',
        ],
        { encoding: 'utf8', timeout: 120000, env },
      );
      assert.equal(
        result.status,
        0,
        `updater failed\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
      );
      assert.match(result.stdout, /HEAL owner write permissions restored on \d+ entries/);
      assert.match(result.stdout, /RESULT PASS/);
      const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      assert.ok(Object.keys(config.agents ?? {}).length >= 10, 'installed agent entries missing');
      assert.ok(
        config.permissions.some(
          (rule: any) => rule?.action === 'goal_contract.open' && rule?.effect === 'ask',
        ),
        'goal_contract permission lost',
      );
      assert.ok(
        fs.existsSync(path.join(target, 'plugins', 'zombiecoder', 'entry.ts')),
        'plugin entrypoint missing after heal',
      );
      const manifest = JSON.parse(fs.readFileSync(path.join(target, 'plugins', 'package.json'), 'utf8'));
      assert.equal(manifest.exports?.['.'], './zombiecoder/entry.ts');
      assert.equal(fs.statSync(target).mode & 0o300, 0o300, 'target dir owner wx missing');
    } finally {
      try {
        fs.chmodSync(target, 0o755);
        fs.chmodSync(configFile, 0o600);
      } catch {
        // best effort cleanup
      }
      fs.rmSync(home, { recursive: true, force: true });
    }
  },
);
