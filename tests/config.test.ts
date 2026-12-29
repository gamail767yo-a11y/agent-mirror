import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseConfig } from '../src/config.js';

const cfg = () => ({
  schema_version: 1, url: 'http://127.0.0.1:8910',
  cases: [{ name: 'demo', click: '#button', tool: 'increment', observe: { n: { kind: 'count', selector: 'li' } }, before: { n: 0 }, after: { n: 1 } }],
});
test('validates and defaults a minimal loopback scenario', () => {
  const result = parseConfig(cfg());
  assert.equal(result.timeout_ms, 3000);
  assert.deepEqual(result.cases[0]?.args, {});
});
test('rejects external addresses and userinfo', () => {
  assert.throws(() => parseConfig({ ...cfg(), url: 'http://127.0.0.1.evil.example' }), /loopback/);
  assert.throws(() => parseConfig({ ...cfg(), url: 'http://u:p@localhost:3000' }), /credentials/);
});
test('unknown keys, wrong types, duplicate names fail', () => {
  const c = cfg();
  assert.throws(() => parseConfig({ ...c, timeout_typo: 100 }), /unknown/);
  assert.throws(() => parseConfig({ ...c, cases: [...c.cases, ...c.cases] }), /unique/);
  assert.throws(() => parseConfig({ ...c, cases: [...c.cases, { ...c.cases[0], name: 'Demo' }] }), /unique/);
  assert.throws(() => parseConfig({ ...c, cases: [{ ...c.cases[0], after: { n: '1' } }] }), /probe type/);
});
test('special object keys and file path injection in a case name are rejected', () => {
  const c = cfg();
  assert.throws(() => parseConfig({ ...c, cases: [{ ...c.cases[0], name: '../note' }] }), /ASCII/);
  assert.throws(() => parseConfig({ ...c, cases: [{ ...c.cases[0], args: JSON.parse('{"nested":{"__proto__":{}}}') }] }), /reserved/);
});
test('CLI exits 0 with help and 2 when scenario validation fails', () => {
  const cli = new URL('../src/cli.js', import.meta.url);
  const path = fileURLToPath(cli);
  const help = spawnSync(process.execPath, [path, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /agent-mirror/);
  const error = spawnSync(process.execPath, [path, '/nonexistent-agent-mirror.json'], { encoding: 'utf8' });
  assert.equal(error.status, 2);
});


import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('rejects a missing outer object rather than casting null', () => {
  assert.throws(() => parseConfig(null), /scenario must be an object/);
});
test('rejects unknown schema versions before running browser', () => {
  assert.throws(() => parseConfig({ ...cfg(), schema_version: 2 }), /schema_version/);
});
test('refuses relative URLs to avoid using a hidden default origin', () => {
  assert.throws(() => parseConfig({ ...cfg(), url: '/my-test' }), /absolute/);
});
test('refuses local filesystem URLs even if filename resembles the demo', () => {
  assert.throws(() => parseConfig({ ...cfg(), url: 'file:///tmp/demo.html' }), /loopback HTTP/);
});
test('accepts literal IPv6 loopback', () => {
  assert.equal(parseConfig({ ...cfg(), url: 'http://[::1]:9042/' }).url, 'http://[::1]:9042/');
});
test('preserves path, query and fragment for single-page app fixtures', () => {
  const url = 'http://localhost:4100/shop?fixture=stale#cart';
  assert.equal(parseConfig({ ...cfg(), url }).url, url);
});
test('rejects an empty suite rather than claiming pass', () => {
  assert.throws(() => parseConfig({ ...cfg(), cases: [] }), /1–20/);
});
test('bounds job size to twenty cases', () => {
  const c = cfg();
  assert.throws(() => parseConfig({ ...c, cases: Array.from({ length: 21 }, (_, i) => ({ ...c.cases[0], name: 'case-' + i })) }), /1–20/);
});
test('specifies a minimum timeout for small browser phases', () => {
  assert.throws(() => parseConfig({ ...cfg(), timeout_ms: 50 }), /100–15000/);
});
test('specifies a maximum timeout for CI runs', () => {
  assert.throws(() => parseConfig({ ...cfg(), timeout_ms: 15001 }), /100–15000/);
});
test('does not coerce fractional deadlines', () => {
  assert.throws(() => parseConfig({ ...cfg(), timeout_ms: 320.5 }), /integer/);
});
test('does not coerce deadline strings that often come from environment variables', () => {
  assert.throws(() => parseConfig({ ...cfg(), timeout_ms: '800' }), /integer/);
});
test('rejects a whitespace-only tool name', () => {
  const c = cfg();
  c.cases[0].tool = '  ';
  assert.throws(() => parseConfig(c), /\.tool must be nonempty/);
});
test('rejects a missing click locator at config validation', () => {
  const c = cfg();
  assert.throws(() => parseConfig({ ...c, cases: [{ ...c.cases[0], click: undefined }] }), /\.click must be nonempty/);
});
test('rejects unknown case properties and points to their index', () => {
  const c = cfg();
  assert.throws(() => parseConfig({ ...c, cases: [{ ...c.cases[0], screenshots: true }] }), /cases\[0\]: unknown field "screenshots"/);
});
test('rejects state keys omitted from the expected after map', () => {
  const c = cfg();
  assert.throws(() => parseConfig({ ...c, cases: [{ ...c.cases[0], after: { other: 1 } }] }), /same 1–16 keys/);
});
test('rejects a JSON array of tool arguments instead of an object', () => {
  const c = cfg();
  assert.throws(() => parseConfig({ ...c, cases: [{ ...c.cases[0], args: [1, 2] }] }), /args must be an object/);
});
test('keeps nested JSON argument content without normalization', () => {
  const c = cfg();
  const args = { product: { id: 'démo', options: ['red', 2, false, null] } };
  assert.deepEqual(parseConfig({ ...c, cases: [{ ...c.cases[0], args }] }).cases[0].args, args);
});
test('attribute probe null remains valid and is not converted into a missing key', () => {
  const c = cfg();
  const item = { ...c.cases[0], observe: { expanded: { kind: 'attribute', selector: 'button', name: 'aria-expanded' } }, before: { expanded: null }, after: { expanded: 'true' } };
  const parsed = parseConfig({ ...c, cases: [item] }).cases[0];
  assert(Object.hasOwn(parsed.before, 'expanded'));
  assert.equal(parsed.before.expanded, null);
});
test('attribute probe must name the attribute', () => {
  const c = cfg();
  const item = { ...c.cases[0], observe: { n: { kind: 'attribute', selector: 'button' } }, before: { n: null }, after: { n: 'yes' } };
  assert.throws(() => parseConfig({ ...c, cases: [item] }), /\.name must be nonempty/);
});
test('visible probes accept boolean, not text "false"', () => {
  const c = cfg();
  const item = { ...c.cases[0], observe: { n: { kind: 'visible', selector: '#cart' } }, before: { n: 'false' }, after: { n: true } };
  assert.throws(() => parseConfig({ ...c, cases: [item] }), /before.n.*probe type/);
});
test('text probe accepts an empty observed value', () => {
  const c = cfg();
  const item = { ...c.cases[0], observe: { n: { kind: 'text', selector: '#status' } }, before: { n: '' }, after: { n: 'Saved' } };
  assert.equal(parseConfig({ ...c, cases: [item] }).cases[0].before.n, '');
});
test('negative counts are refused', () => {
  const c = cfg();
  assert.throws(() => parseConfig({ ...c, cases: [{ ...c.cases[0], before: { n: -1 } }] }), /probe type/);
});
test('a probe type is required, not inferred from the selector', () => {
  const c = cfg();
  const item = { ...c.cases[0], observe: { n: { selector: '#status' } } };
  assert.throws(() => parseConfig({ ...c, cases: [item] }), /invalid kind/);
});
test('rejects additional probe parameters when they would be ignored', () => {
  const c = cfg();
  const item = { ...c.cases[0], observe: { n: { kind: 'count', selector: 'li', name: 'role' } } };
  assert.throws(() => parseConfig({ ...c, cases: [item] }), /unknown field "name"/);
});

const testDir = () => mkdtempSync(join(tmpdir(), 'agent-mirror-config-test-'));
const invoke = (...args: string[]) => spawnSync(process.execPath, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), ...args], { encoding: 'utf8', timeout: 15000 });

test('CLI with no args displays usage and exits 2', () => {
  const result = invoke();
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage:/);
});
test('CLI version matches package version', () => {
  const result = invoke('--version');
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), pkg.version);
});
test('CLI does not silently fall back on a misspelled adapter', () => {
  const result = invoke('demo.json', '--adapter', 'sim');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown option or value/);
});
test('CLI rejects an option missing its value', () => {
  const result = invoke('demo.json', '--out');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /missing value/);
});
test('CLI refuses multiple contradictory options rather than taking the last', () => {
  const result = invoke('demo.json', '--out', 'first', '--out', 'second');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /duplicate option/);
});
test('CLI does not create reports or start a browser for malformed JSON', () => {
  const dir = testDir();
  const input = join(dir, 'config.json');
  const out = join(dir, 'report');
  writeFileSync(input, '{oops}');
  const result = invoke(input, '--out', out);
  assert.equal(result.status, 2);
  assert(!existsSync(out));
});
test('CLI will not overwrite an existing output directory', () => {
  const dir = testDir();
  const input = join(dir, 'config.json');
  const out = join(dir, 'report');
  writeFileSync(input, JSON.stringify(cfg()));
  mkdirSync(out);
  const sentinel = join(out, 'report.json');
  writeFileSync(sentinel, 'previous run');
  const result = invoke(input, '--out', out);
  assert.equal(result.status, 2);
  assert.equal(readFileSync(sentinel, 'utf8'), 'previous run');
});
test('CLI refuses an oversized config before parsing or launching browser', () => {
  const dir = testDir();
  const input = join(dir, 'oversize.json');
  writeFileSync(input, ' '.repeat(256 * 1024 + 1));
  const result = invoke(input);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /at most 256 KiB/);
});


test('CLI refuses an unknown screenshot policy or repeated option before reading a scenario', () => {
  for (const args of [ ['demo.json', '--screenshots', 'yes'], ['demo.json', '--screenshots', 'omit', '--screenshots', 'omit'], ['demo.json', '--screenshots'] ]) {
    const result = invoke(...args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /option/);
  }
});
