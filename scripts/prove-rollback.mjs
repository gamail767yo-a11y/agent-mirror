import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture, spec } from '../dist/examples/store.js';

// All variants use the same local fixture and UI; only the required hold changes.
const current = fileURLToPath(new URL('../dist/src/cli.js', import.meta.url));
const older = process.argv[2] ? resolve(process.argv[2]) : current;
const work = await mkdtemp(join(tmpdir(), 'mirror-rollback-proof-'));
const server = await fixture();
try {
  const cases = [
    { label: 'legacy-first-match', binary: older, mode: 'rollback', hold: 0, expected: 0 },
    { label: 'sustained-rollback', binary: current, mode: 'rollback', hold: 500, expected: 1 },
    { label: 'sustained-control', binary: current, mode: 'pass', hold: 500, expected: 0 },
  ];
  const observed = [];
  for (const c of cases) {
    const scenario = spec(server.url + '/?mode=' + c.mode);
    if (c.hold) scenario.cases[0].after_stable_ms = c.hold;
    const path = join(work, c.label + '.json');
    const out = join(work, c.label);
    await writeFile(path, JSON.stringify(scenario));
    const child = spawn(process.execPath, [c.binary, path, '--out', out, '--adapter', 'native'], {
      stdio: ['ignore', 'pipe', 'pipe'], signal: AbortSignal.timeout(30_000),
    });
    let log = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', chunk => { if (log.length < 20_000) log += chunk; });
    }
    const [exit] = await once(child, 'close');
    assert.equal(exit, c.expected, log);
    const report = JSON.parse(await readFile(join(out, 'report.json'), 'utf8'));
    const entry = report.cases[0];
    assert.equal(report.adapter, 'native');
    assert.equal(entry.agent.tool_status, 'success');
    if (c.label === 'sustained-rollback') {
      assert.equal(entry.agent.error.kind, 'unstable');
      assert.equal(entry.human.after_stable, true);
      assert.equal(entry.agent.after_stable, false);
    }
    observed.push({ label: c.label, after_stable_ms: c.hold, exit,
      browser: report.browser, human: entry.human, agent: entry.agent });
  }
  console.log(JSON.stringify({ runs: observed, original_binary_supplied: !!process.argv[2] }, null, 2));
} finally {
  await server.close();
  await rm(work, { recursive: true, force: true });
}
