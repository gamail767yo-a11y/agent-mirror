import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixture, spec } from '../examples/store.js';

type State = { badge: string; drawer: boolean };
type Lane = {
  before: State | null;
  after: State | null;
  tool_status?: string;
  after_stable?: boolean;
  error?: { kind: string; message: string } | null;
};
type CaseReport = {
  status: string;
  after_stable_ms?: number;
  human: Lane;
  agent: Lane;
  differences: Array<{ lane: string; kind: string; key: string }>;
};
type RunReport = { adapter: string; browser: string | null; cases: CaseReport[] };

const adapter = process.env.AGENT_MIRROR_ADAPTER ?? 'native';
if (adapter !== 'native' && adapter !== 'fixture') {
  throw new Error('AGENT_MIRROR_ADAPTER must be native or fixture.');
}
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

describe('Agent Mirror local storefront, via the user CLI (' + adapter + ')', { timeout: 150_000 }, () => {
  let server: Awaited<ReturnType<typeof fixture>>;
  let tmp: string;
  before(async () => {
    server = await fixture();
    tmp = await mkdtemp(join(tmpdir(), 'agent-mirror-e2e-'));
  });
  after(async () => { await server?.close(); });

  async function check(mode: string, code: number, adjust?: (config: ReturnType<typeof spec>) => void) {
    const config = spec(server.url + '/?mode=' + mode);
    adjust?.(config);
    const file = join(tmp, mode + '.json');
    const out = join(tmp, mode);
    await writeFile(file, JSON.stringify(config));
    const child = spawn(process.execPath, [cli, file, '--out', out, '--adapter', adapter], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    child.stdout.setEncoding('utf8').on('data', (data: string) => { logs += data; });
    child.stderr.setEncoding('utf8').on('data', (data: string) => { logs += data; });
    const [actual] = await once(child, 'close') as [number | null, NodeJS.Signals | null];
    assert.equal(actual, code, 'Unexpected status for ' + mode + '.\n' + logs);
    const report = JSON.parse(await readFile(join(out, 'report.json'), 'utf8')) as RunReport;
    assert.equal(report.adapter, adapter);
    assert.equal(report.cases.length, 1);
    await Promise.all(['report.md', 'report.html'].map(name => access(join(out, name))));
    return { report, one: report.cases[0]!, out };
  }

  test('both paths reach the expected state', async t => {
    const { report, one } = await check('pass', 0);
    assert.equal(one.status, 'pass');
    assert.equal(one.agent.tool_status, 'success');
    assert.deepEqual(one.agent.before, { badge: '0', drawer: false });
    assert.deepEqual(one.agent.after, { badge: '1', drawer: true });
    t.diagnostic('Chromium: ' + report.browser + '; test artifacts: ' + tmp);
  });

  test('successful tool can leave the badge stale', async () => {
    const { one, out } = await check('stale', 1);
    assert.equal(one.human.after?.badge, '1');
    assert.equal(one.agent.after?.badge, '0');
    assert.equal(one.agent.tool_status, 'success');
    assert(one.differences.some(d => d.lane === 'agent' && d.key === 'badge'));
    await Promise.all(['human', 'agent'].map(lane => access(join(out, 'orbit-lamp-' + lane + '.png'))));
  });

  test('badge can update while the drawer remains hidden', async () => {
    const { one } = await check('drawer', 1);
    assert.equal(one.agent.after?.badge, '1');
    assert.deepEqual(one.differences.map(d => d.key), ['drawer']);
  });

  test('agreement is not a pass if both paths are wrong', async () => {
    const { one } = await check('both-wrong', 1);
    assert.deepEqual(one.human.after, one.agent.after);
    assert.equal(one.differences.length, 4);
  });

  test('wrong baseline is a fixture error, not product drift', async () => {
    const { one } = await check('bad-baseline', 2, config => { config.cases[0]!.before.badge = '9'; });
    assert.equal(one.status, 'error');
    assert.equal(one.agent.error?.kind, 'fixture');
    assert.equal(one.agent.before?.badge, '0');
    assert.equal(one.agent.after, null);
  });

  test('stable state is proven via the genuine browser entry point', async () => {
    const { one } = await check('stable-pass', 0, config => { config.cases[0].after_stable_ms = 400; });
    assert.equal(one.after_stable_ms, 400);
    assert.equal(one.human.after_stable, true);
    assert.equal(one.agent.after_stable, true);
  });

  test('optimistic rollback fails despite a successful tool response and earlier matching sample', async () => {
    const { one, out } = await check('rollback', 1, config => { config.cases[0].after_stable_ms = 500; });
    assert.equal(one.human.after_stable, true);
    assert.equal(one.agent.after_stable, false);
    assert.equal(one.agent.tool_status, 'success');
    assert.equal(one.agent.error?.kind, 'unstable');
    assert.deepEqual(one.agent.after, { badge: '0', drawer: false });
    assert.match(await readFile(join(out, 'report.html'), 'utf8'), /Required sampled after-state hold: 500 ms/);
  });

  test('missing tool is reported', async () => {
    assert.equal((await check('missing', 1)).one.agent.error?.kind, 'tool_missing');
  });

  test('isError is reported', async () => {
    assert.equal((await check('tool-error', 1)).one.agent.error?.kind, 'tool_error');
  });

  test('stalled tool times out', async () => {
    const { one } = await check('timeout', 2);
    assert.equal(one.status, 'error');
    assert.match(one.agent.error?.message ?? '', /time/i);
  });
});
