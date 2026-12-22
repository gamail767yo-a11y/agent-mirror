import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { runBrowser } from '../src/browser.js';
import type { Case, Config, Probe, Scalar, Trace } from '../src/types.js';

const STORE = `<!doctype html><meta charset="utf-8">
  <button id="change">Apply</button>
  <div id="text">Awaiting action</div><div id="delayed">Not ready</div>
  <div id="attr">Attribute</div><div id="list"></div>
  <div id="visibility" style="visibility:hidden">Initially hidden</div>
  <div id="transparent" style="opacity:0">Initially transparent</div>
  <i class="multiple">one</i><i class="multiple">two</i>
  <output id="count"></output><div id="cross">pending</div>
  <script>
    const e = (id) => document.getElementById(id);
    const paint = () => { e('count').textContent = localStorage.getItem('counter') || '0'; };
    const isolate = () => { localStorage.setItem('counter', String(Number(e('count').textContent) + 1)); paint(); };
    paint();
    fetch(CROSS + '/record', {mode:'no-cors'}).then(
      () => { e('cross').textContent = 'escaped'; },
      () => { e('cross').textContent = 'blocked'; }
    );
    function set() {
      e('text').innerText = '  Changed  ' + String.fromCharCode(10) + '    nicely  ';
      e('attr').setAttribute('data-status', 'on');
      e('list').innerHTML = '<span class="row">A</span><span class="row">B</span>';
      e('visibility').style.visibility = 'visible';
      e('transparent').style.opacity = '1';
      if (!e('added')) {
        const added = document.createElement('p'); added.id = 'added'; added.textContent = 'New'; document.body.append(added);
      }
      isolate();
      setTimeout(() => { e('delayed').textContent = 'Ready'; }, 100);
      return { content: [{ type: 'text', text: 'Do not copy this raw tool payload.' }] };
    }
    e('change').addEventListener('click', set);
    window.__agentMirrorFixture = { tools: () => [{name:'apply_now'}], callTool: () => ({isError:true}) };
    const mc = document.modelContext;
    if (typeof mc?.registerTool === 'function') {
      const definition = (name) => ({name, description:'Change synthetic view', inputSchema:{type:'object'}, execute:set});
      mc.registerTool(definition('apply_now'));
      // Deliberately not using waitForToolsUntil: the runner should poll discovery.
      setTimeout(() => { mc.registerTool(definition('apply_delayed')); }, 650);
    }
  </script>`;

function example(name: string, probe: Probe, before: Scalar, after: Scalar, tool = 'apply_now'): Case {
  return { name, click: '#change', tool, args: {}, observe: { value: probe }, before: { value: before },
    after: { value: after } };
}

const text = (selector: string): Probe => ({ kind: 'text', selector });
const visible = (selector: string): Probe => ({ kind: 'visible', selector });
const planned: Case[] = [
  example('native-not-shim', text('#text'), 'Awaiting action', 'Changed nicely'),
  example('tool-discovery-polls', text('#text'), 'Awaiting action', 'Changed nicely', 'apply_delayed'),
  example('dom-update-polls', text('#delayed'), 'Not ready', 'Ready'),
  example('normalize-visible-text', text('#text'), 'Awaiting action', 'Changed nicely'),
  example('count-probe', {kind:'count',selector:'.row'}, 0, 2),
  example('attribute-null', {kind:'attribute',selector:'#attr',name:'data-status'}, null, 'on'),
  example('visibility-probe', visible('#visibility'), false, true),
  example('opacity-probe', visible('#transparent'), false, true),
  example('absent-probe', visible('#added'), false, true),
  example('ambiguous-selector', text('.multiple'), 'one', 'one'),
  example('contexts-isolated', text('#count'), '0', '1'),
  example('foreign-fetch-blocked', text('#cross'), 'blocked', 'blocked'),
  example('bad-css-selector', text('['), '', ''),
];

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  return `http://127.0.0.1:${addr.port}`;
}

let fixture: Server;
let trap: Server;
let temp: string;
let origin: string;
let trapOrigin: string;
let hits = 0;
let trace: Trace;

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'agent-mirror-native-'));
  trap = createServer((_req, res) => { hits++; res.end('not for navigation'); });
  trapOrigin = await listen(trap);
  fixture = createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: trapOrigin + '/redirected' });
      res.end();
      return;
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(STORE.replace('fetch(CROSS', 'fetch(' + JSON.stringify(trapOrigin)));
  });
  origin = await listen(fixture);
  trace = await runBrowser({schema_version:1,url:origin,timeout_ms:2200,cases:planned}, 'native', temp);
}, { timeout: 60_000 });

after(async () => {
  await Promise.all([fixture, trap].map((server) => new Promise<void>(resolve => {
    if (!server) { resolve(); return; }
    server.close(() => resolve()); server.closeAllConnections();
  })));
  if (temp) await rm(temp,{recursive:true,force:true});
});

function byName(name: string) {
  assert.equal(trace.browser_error, null);
  const result = trace.cases.find((item) => item.name === name);
  assert(result, 'runner must emit every requested case');
  return result;
}

for (const item of planned) {
  test('native runner: ' + item.name, () => {
    const got = byName(item.name);
    if (item.name === 'ambiguous-selector') {
      assert.equal(got.agent.error?.kind, 'fixture');
      assert.equal(Object.hasOwn(got.agent.before ?? {}, 'value'), false);
    } else if (item.name === 'bad-css-selector') {
      assert.equal(got.agent.error?.kind, 'infrastructure');
    } else {
      for (const lane of [got.human, got.agent]) {
        assert.equal(lane.error, null, JSON.stringify(lane));
        assert.deepEqual(lane.before, item.before);
        assert.deepEqual(lane.after, item.after);
      }
      assert.equal(got.agent.tool_status, 'success');
      if (item.name === 'foreign-fetch-blocked') assert.equal(hits, 0);
    }
  });
}

test('native runner captures each lane as a separate screenshot', async () => {
  const { agent } = byName('native-not-shim');
  assert.equal(agent.tool_status, 'success');
  for (const lane of ['human', 'agent']) {
    assert((await stat(join(temp, 'native-not-shim-' + lane + '.png'))).size > 0);
  }
});

test('native runner does not disclose the tool payload in its trace', () => {
  assert.equal(JSON.stringify(byName('native-not-shim')).includes('Do not copy'), false);
});

test('URL guard rejects external origins before launch', async () => {
  const config: Config = {schema_version:1,url:'https://example.com',timeout_ms:300,cases:[planned[0]]};
  const result = await runBrowser(config,'native',temp);
  assert.equal(result.browser,null);
  assert.match(result.browser_error ?? '', /loopback/);
});

test('runner blocks HTTP redirects without contacting another origin', async () => {
  const result = await runBrowser({
    schema_version:1,url:origin + '/redirect',timeout_ms:900,cases:[{...planned[0],name:'redirect'}],
  },'native',temp);
  assert.equal(result.browser_error,null);
  assert.equal(result.cases[0].human.error?.kind,'infrastructure');
  assert.equal(result.cases[0].agent.error?.kind,'infrastructure');
  assert.equal(hits,0);
});

test('fixture adapter is distinct and reports the deliberate shim rejection', async () => {
  const result = await runBrowser({
    schema_version:1,url:origin,timeout_ms:900,cases:[{...planned[0],name:'shim-rejects'}],
  },'fixture',temp);
  assert.equal(result.browser_error,null);
  assert.equal(result.cases[0].human.error,null);
  assert.equal(result.cases[0].agent.error?.kind,'tool_error');
  assert.equal(result.cases[0].agent.tool_status,undefined);
});
