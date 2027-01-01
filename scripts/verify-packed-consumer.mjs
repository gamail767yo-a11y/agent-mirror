import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, 'Run through npm run test:package so npm_execpath is available');
const args = process.argv.slice(2);
assert.ok(args.length === 0 || (args.length === 1 && args[0] === '--inspect-only'), 'Invalid options');
const inspectOnly = args.length === 1;
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const work = mkdtempSync(join(tmpdir(), 'agent-mirror-packed-consumer '));
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');

function run(cwd, entry, args, expected = 0, extraEnv = {}) {
  const outcome = spawnSync(process.execPath, [entry, ...args], {
    cwd, encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, npm_config_audit: 'false', npm_config_fund: 'false', ...extraEnv },
  });
  if (outcome.error || outcome.status !== expected) {
    console.error(outcome.stdout, outcome.stderr);
    if (outcome.error) throw outcome.error;
    assert.equal(outcome.status, expected, args.join(' '));
  }
  return outcome.stdout;
}

try {
  const archiveDir = join(work, 'archive');
  const consumer = join(work, 'fresh consumer');
  mkdirSync(archiveDir);
  mkdirSync(consumer);
  const packed = JSON.parse(run(root, npmCli, ['pack', '--pack-destination', archiveDir, '--json']))[0];
  assert.equal(packed.name, 'agent-mirror');
  assert.equal(packed.version, version);
  assert.equal(packed.filename, `agent-mirror-${version}.tgz`);
  const files = packed.files.map(file => file.path);
  for (const path of ['dist/src/cli.js', 'dist/examples/demo.js', 'dist/examples/storefront-client.js', 'package.json', 'README.md', 'LICENSE']) {
    assert.ok(files.includes(path), `missing packed file: ${path}`);
  }
  assert.ok(files.every(path => path.startsWith('dist/src/') || path.startsWith('dist/examples/') ||
    ['package.json', 'README.md', 'LICENSE'].includes(path)), 'unexpected packed source, tests or proof data');
  const archive = join(archiveDir, packed.filename);
  const beforeHash = hash(archive);
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name: 'packed-agent-mirror-test', version: '0.0.0', private: true }));
  run(consumer, npmCli, ['install', '--save-exact', '--no-audit', '--no-fund', archive]);
  const install = join(consumer, 'node_modules', 'agent-mirror');
  const meta = JSON.parse(readFileSync(join(install, 'package.json'), 'utf8'));
  assert.equal(meta.version, version);
  assert.equal(meta.private, true);
  assert.equal(meta.bin['agent-mirror'], 'dist/src/cli.js');
  assert.equal(run(consumer, npmCli, ['exec', '--offline', '--no', '--', 'agent-mirror', '--version']).trim(), version);
  assert.match(run(consumer, npmCli, ['exec', '--offline', '--no', '--', 'agent-mirror', '--help']), /Usage: agent-mirror SCENARIO/);
  if (!inspectOnly) {
    const demo = join(install, 'dist', 'examples', 'demo.js');
    const demoTemp = join(work, 'demo-temporary-files');
    mkdirSync(demoTemp);
    const tempEnv = { TMPDIR: demoTemp, TEMP: demoTemp, TMP: demoTemp };
    for (const [flag, expected, status] of [['--fixed', 0, 'pass'], ['--rollback', 1, 'regression']]) {
      const reportDir = join(consumer, `report ${status}`);
      run(consumer, demo, [flag, '--out', reportDir], expected, tempEnv);
      const report = JSON.parse(readFileSync(join(reportDir, 'report.json'), 'utf8'));
      assert.equal(report.adapter, 'native');
      assert.ok(report.browser);
      assert.equal(report.exit_code, expected);
      assert.equal(report.counts.errors, 0);
      assert.equal(report.cases.length, 1);
      assert.equal(report.cases[0].status, status);
      assert.equal(report.counts.passed, expected === 0 ? 1 : 0);
      assert.equal(report.counts.regressions, expected === 1 ? 1 : 0);
      assert.ok(statSync(join(reportDir, 'report.html')).size > 0);
    }
  }
  assert.equal(hash(archive), beforeHash);
  console.log(`PASS installed Agent Mirror v${version}; archive SHA256 ${beforeHash}; ${inspectOnly ? 'browser demo skipped explicitly' : 'native fixed/rollback demos and HTML/JSON reports'}`);
} finally {
  // Remove only the fresh directory created by this check, never a user output.
  rmSync(work, { recursive: true, force: true });
}
