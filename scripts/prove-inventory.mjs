// Independent native CLI invocations; only our in-memory, loopback page is served.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const fixture = new URL('../examples/inventory-effect/', import.meta.url);
const html = await readFile(new URL('index.html', fixture));
const template = JSON.parse(await readFile(new URL('scenario.json', fixture), 'utf8'));
const cli = fileURLToPath(new URL('../dist/src/cli.js', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'agent-mirror-inventory-'));
console.log('Inventory proof reports: ' + root);
const server = createServer((req, res) => {
  if (req.method !== 'GET' || req.url?.split('?')[0] !== '/') {
    res.writeHead(404).end(); return;
  }
  res.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store',
    'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"});
  res.end(html);
});

try {
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  const before = {swatch: 1, reference: 1};
  const after = {swatch: 0, reference: 1};
  for (const [mode, exit, status] of [
    ['changed', 0, 'pass'], ['no-effect', 1, 'regression'], ['missing-baseline', 2, 'error'],
  ]) {
    const config = {...template, url: 'http://127.0.0.1:' + server.address().port + '/?case=' + mode};
    const input = join(root, mode + '.json');
    const out = join(root, mode);
    await writeFile(input, JSON.stringify(config, null, 2));
    const child = spawn(process.execPath, [cli, input, '--out', out], {stdio: 'inherit'});
    const [code] = await once(child, 'close');
    assert.equal(code, exit, mode + ': unexpected CLI exit');
    const report = JSON.parse(await readFile(join(out, 'report.json'), 'utf8'));
    assert.equal(report.exit_code, exit);
    assert.equal(report.adapter, 'native');
    assert.equal(report.browser_error, null);
    assert.ok(report.browser);
    assert.equal(report.cases.length, 1);
    const item = report.cases[0];
    assert.equal(item.status, status);
    for (const lane of [item.human, item.agent]) {
      assert.deepEqual(lane.before, mode === 'missing-baseline' ? after : before);
      if (mode === 'missing-baseline') {
        assert.equal(lane.error?.kind, 'fixture');
        assert.equal(lane.after, null);
      } else {
        assert.equal(lane.error, null);
      }
    }
    if (mode === 'missing-baseline') {
      assert.equal(item.agent.tool_status, null);
    } else {
      assert.equal(item.agent.tool_status, 'success');
      assert.deepEqual(item.human.after, after);
      assert.deepEqual(item.agent.after, mode === 'changed' ? after : before);
    }
    assert.deepEqual(item.differences.map(d => [d.lane, d.kind, d.key]), mode === 'changed' ? [] :
      mode === 'no-effect' ? [['agent','after','swatch']] : [['human','before','swatch'],['agent','before','swatch']]);
    console.log(mode + ': verified ' + status + ' (CLI exit ' + exit + ')');
  }
} finally {
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
}
