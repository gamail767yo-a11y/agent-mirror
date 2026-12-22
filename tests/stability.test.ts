import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseConfig } from '../src/config.js';
import { classify } from '../src/report.js';
import { stabilityWindow } from '../src/stability.js';
import type { Outcome, Trace } from '../src/types.js';

test('legacy check can pass at the first matching sample without an opt-in hold', () => {
  const win = stabilityWindow(0);
  assert.equal(win.sample(true, 20), true);
});
test('first matching sample alone is not a stable result', () => {
  const win = stabilityWindow(80);
  assert.equal(win.sample(true, 20), false);
  assert.equal(win.sample(true, 99), false);
  assert.equal(win.sample(true, 100), true);
});
test('rollback resets the observed duration rather than extending the previous streak', () => {
  const win = stabilityWindow(80);
  win.sample(true, 20);
  assert.equal(win.sample(false, 50), false);
  assert.equal(win.seen, true);
  assert.equal(win.sample(true, 100), false);
  assert.equal(win.sample(true, 160), false);
  assert.equal(win.sample(true, 180), true);
});
test('unobserved long pauses do not count toward the hold', () => {
  const win = stabilityWindow(90);
  assert.equal(win.sample(true, 20), false);
  assert.equal(win.sample(true, 240), false);
  assert.equal(win.sample(true, 330), true);
});
test('navigation context interruption resets a partial streak', () => {
  const win = stabilityWindow(90);
  win.sample(true, 20);
  win.reset();
  assert.equal(win.sample(true, 110), false);
  assert.equal(win.sample(true, 200), true);
});
function manifest(stable: unknown, timeout_ms = 800) {
  return {
    schema_version: 1, url: 'http://127.0.0.1:9999/', timeout_ms,
    cases: [{
      name: 'stability', click: 'button', tool: 'save',
      observe: { badge: { kind: 'text', selector: '#badge' } },
      before: { badge: '0' }, after: { badge: '1' }, after_stable_ms: stable,
    }],
  };
}
test('hold option is bounded by its deadline and accepts the documented range', () => {
  assert.equal(parseConfig(manifest(750)).cases[0].after_stable_ms, 750);
  assert.throws(() => parseConfig(manifest(751)), /after_stable_ms/);
  assert.throws(() => parseConfig(manifest(5001, 10000)), /after_stable_ms/);
});
test('hold option refuses coercions that would weaken the assertion', () => {
  for (const value of [null, -1, '500', 24.5]) {
    assert.throws(() => parseConfig(manifest(value)), /after_stable_ms/);
  }
});
const observed: Outcome = { before: { badge: '0' }, after: { badge: '1' }, error: null, tool_status: 'success' };
function evidence(agent: Outcome): Trace {
  return { browser: '161.0.8219.4', browser_error: null,
    cases: [{ name: 'stability', human: { ...observed, after_stable: true }, agent }] };
}
test('reported match requires recorded stability evidence for an opted-in case', () => {
  const r = classify(parseConfig(manifest(500)), 'native', evidence(observed));
  assert.equal(r.exit_code, 2);
  assert.match(r.cases[0].notes.join(' '), /stability evidence/);
});
test('regression is preserved if the last sample matches but the whole hold was not proven', () => {
  const r = classify(parseConfig(manifest(500)), 'native', evidence({
    ...observed, after_stable: false, error: { kind: 'unstable', message: 'Expected sample did not hold.' },
  }));
  assert.equal(r.exit_code, 1);
  assert.equal(r.cases[0].after_stable_ms, 500);
  assert.deepEqual(r.cases[0].differences, []);
  assert.match(r.cases[0].notes.join(' '), /unstable/);
});
test('both proven holds pass and appear in the machine-readable report', () => {
  const r = classify(parseConfig(manifest(500)), 'native', evidence({ ...observed, after_stable: true }));
  assert.equal(r.exit_code, 0);
  assert.equal(r.cases[0].agent.after_stable, true);
  assert.equal(r.cases[0].human.after_stable, true);
});
