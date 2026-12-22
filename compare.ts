import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { chromium, errors, type Page } from 'playwright';
import { fixture, spec } from './dist/examples/store.js';

type State = { badge: string; drawer: boolean };
type Lane = { before: State | null; after: State | null; error?: string };
type Row = { name: string; status: string; human: Lane; agent: Lane };
const timeout = 1800;
const selectedCase = process.argv[2];
const samples = [
  ['pass', 'pass'], ['stale', 'regression'], ['drawer', 'regression'],
  ['both-wrong', 'regression'], ['bad-baseline', 'error'], ['missing', 'regression'],
  ['tool-error', 'regression'], ['timeout', 'error'],
] as const;

function badgeAndDrawer() {
  return {
    badge: document.querySelector('#cart-count')!.textContent!,
    drawer: !(document.querySelector('#drawer') as HTMLElement).hidden,
  };
}
async function settledState(page: Page, expected: State): Promise<State> {
  await page.waitForFunction(goal =>
    document.querySelector('#cart-count')?.textContent === goal.badge &&
      (document.querySelector('#drawer') as HTMLElement | null)?.hidden === !goal.drawer,
  expected, { timeout }).catch(() => {});
  return page.evaluate(badgeAndDrawer);
}
const configFor = (url: string, name: string) => {
  const config = spec(url + '/?mode=' + name);
  if (name === 'bad-baseline') config.cases[0].before.badge = '9';
  return config;
};

const out = await mkdtemp(join(tmpdir(), 'agent-mirror-baseline-'));
const server = await fixture();
try {
  const override = process.env.AGENT_MIRROR_CHROMIUM;
  const browser = await chromium.launch({
    ...(override ? { executablePath: override } : {}),
    args: ['--enable-features=WebMCP,WebMCPTesting'],
    timeout: 12000,
  });
  const prereq = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const page = await prereq.newPage();
    await page.goto(server.url);
    assert.equal(await page.evaluate(() => typeof Reflect.get(document, 'modelContext')?.registerTool), 'function',
      'Not a native WebMCP browser');
    assert((await page.webmcp.tools({ timeout })).some(tool => tool.name === 'add_to_cart'));
  } finally { await prereq.close(); }

  async function runLane(name: string, action: 'human' | 'agent'): Promise<Lane> {
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 900, height: 560 } });
    try {
      const config = configFor(server.url, name);
      const { before, after } = config.cases[0];
      const page = await ctx.newPage();
      await page.goto(config.url, { waitUntil: 'domcontentloaded', timeout });
      const observed = await settledState(page, before);
      if (observed.badge !== before.badge || observed.drawer !== before.drawer) {
        return { before: observed, after: null, error: 'fixture' };
      }
      if (action === 'human') {
        await page.locator('#add').click({ timeout });
      } else {
        if (!(await page.webmcp.tools({ timeout })).some(tool => tool.name === 'add_to_cart')) {
          return { before: observed, after: null, error: 'tool_missing' };
        }
        try {
          const result = await page.webmcp.callTool('add_to_cart', { quantity: 1 }, { timeout });
          if (result?.isError === true) return { before: observed, after: null, error: 'tool_error' };
        } catch (err) {
          return { before: observed, after: null, error: err instanceof errors.TimeoutError ? 'infrastructure' : 'tool_error' };
        }
      }
      return { before: observed, after: await settledState(page, after) };
    } finally { await ctx.close(); }
  }

  try {
    const rows: Row[] = [];
    for (const [name, expected] of samples) {
      if (selectedCase && selectedCase !== name) continue;
      const config = configFor(server.url, name);
      const human = await runLane(name, 'human');
      const agent = await runLane(name, 'agent');
      const final = config.cases[0].after;
      const status = [human, agent].some(lane => lane.error === 'fixture' || lane.error === 'infrastructure') ? 'error' :
        [human, agent].every(lane => !lane.error && lane.after?.badge === final.badge &&
          lane.after?.drawer === final.drawer) ? 'pass' : 'regression';
      assert.equal(status, expected, 'Direct Playwright: ' + name);
      const input = join(out, name + '.json');
      const target = join(out, name);
      await writeFile(input, JSON.stringify(config));
      const child = spawn(process.execPath, ['dist/src/cli.js', input, '--out', target], { stdio: 'inherit' });
      const [code] = await once(child, 'exit');
      const report = JSON.parse(await readFile(join(target, 'report.json'), 'utf8'));
      assert.equal(report.adapter, 'native');
      assert.equal(report.browser, browser.version());
      assert.equal(code, ({ pass: 0, regression: 1, error: 2 })[status]);
      const row = report.cases[0];
      assert.equal(row.status, status, 'Result category: ' + name);
      for (const [lane, direct] of [['human', human], ['agent', agent]] as const) {
        assert.deepEqual(row[lane].before, direct.before, name + ' ' + lane + ' before');
        assert.deepEqual(row[lane].after, direct.after, name + ' ' + lane + ' after');
        assert.equal(row[lane].error?.kind, direct.error, name + ' ' + lane + ' error category');
      }
      rows.push({ name, status, human, agent });
    }
    assert(rows.length > 0, 'No such case: ' + selectedCase);
    console.log(JSON.stringify({ browser: browser.version(), playwright: '1.66.1', cases_agree: rows.length,
      scope: 'Native named WebMCP call versus real UI click; local synthetic workflow; no speed or LLM claim',
      rows }, null, 2));
    console.log('Results: ' + out);
  } finally { await browser.close(); }
} finally { await server.close(); }
