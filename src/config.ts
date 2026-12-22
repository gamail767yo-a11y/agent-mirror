import type { Case, Config, Probe, Scalar, State } from './types.js';

const slug = /^[A-Za-z0-9_-]{1,64}$/;
const reserved = new Set(['__proto__', 'constructor', 'prototype']);

function fail(message: string): never {
  throw new Error(message);
}
function record(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(field + ' must be an object');
  }
  return value as Record<string, unknown>;
}
function allowed(value: Record<string, unknown>, field: string, keys: string[]): void {
  const unknown = Object.keys(value).find(key => !keys.includes(key));
  if (unknown !== undefined) fail(field + ': unknown field ' + JSON.stringify(unknown));
}
function bounded(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max || /[\x00-\x1f\x7f]/u.test(value)) {
    fail(field + ' must be nonempty (max ' + max + ' characters, no control characters)');
  }
  return value;
}
function localUrl(input: unknown): string {
  const value = bounded(input, 'url', 2048);
  let url: URL;
  try { url = new URL(value); } catch { return fail('url must be an absolute HTTP(S) URL'); }
  if (!(url.protocol === 'http:' || url.protocol === 'https:') ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) {
    fail('url must be a loopback HTTP(S) address without credentials');
  }
  return url.href;
}
function parseProbe(value: unknown, field: string): Probe {
  const obj = record(value, field);
  allowed(obj, field, obj.kind === 'attribute' ? ['kind', 'selector', 'name'] : ['kind', 'selector']);
  const selector = bounded(obj.selector, field + '.selector', 500);
  switch (obj.kind) {
    case 'text': case 'visible': case 'count': return { kind: obj.kind, selector };
    case 'attribute': return { kind: obj.kind, selector, name: bounded(obj.name, field + '.name', 120) };
    default: return fail(field + ': invalid kind (expected text, visible, count, or attribute)');
  }
}
function rejectReserved(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  const stack = [value];
  while (stack.length !== 0) {
    const next = stack.pop()!;
    for (const [key, item] of Object.entries(next)) {
      if (reserved.has(key)) fail('args contains reserved property: ' + key);
      if (item && typeof item === 'object') stack.push(item);
    }
  }
}
function scalar(value: unknown, probe: Probe, field: string): Scalar {
  switch (probe.kind) {
    case 'text': if (typeof value === 'string' && value.length <= 16384) return value; break;
    case 'visible': if (typeof value === 'boolean') return value; break;
    case 'count': if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value; break;
    case 'attribute': if (value === null || (typeof value === 'string' && value.length <= 16384)) return value; break;
  }
  return fail(field + ': expected state value does not match probe type');
}
function parseCase(value: unknown, idx: number, timeoutMs: number): Case {
  const field = 'cases[' + idx + ']';
  const obj = record(value, field);
  allowed(obj, field, ['name', 'click', 'tool', 'args', 'observe', 'before', 'after', 'after_stable_ms']);
  const name = bounded(obj.name, field + '.name', 64);
  if (!slug.test(name)) fail(field + '.name must contain only ASCII letters, digits, underscores or hyphens');
  const click = bounded(obj.click, field + '.click', 500);
  const tool = bounded(obj.tool, field + '.tool', 256);
  const args = obj.args === undefined ? {} : record(obj.args, field + '.args');
  rejectReserved(args);
  const probes = record(obj.observe, field + '.observe');
  const initial = record(obj.before, field + '.before');
  const final = record(obj.after, field + '.after');
  const keys = Object.keys(probes);
  if (keys.length < 1 || keys.length > 16 ||
      Object.keys(initial).length !== keys.length || Object.keys(final).length !== keys.length ||
      !keys.every(key => Object.hasOwn(initial, key) && Object.hasOwn(final, key))) {
    fail(field + ': observe, before, and after must have the same 1–16 keys');
  }
  const observe: Record<string, Probe> = {};
  const before: State = {};
  const after: State = {};
  for (const key of keys) {
    if (!slug.test(key) || reserved.has(key)) fail(field + ': invalid probe key ' + JSON.stringify(key));
    const probe = parseProbe(probes[key], field + '.observe.' + key);
    observe[key] = probe;
    before[key] = scalar(initial[key], probe, field + '.before.' + key);
    after[key] = scalar(final[key], probe, field + '.after.' + key);
  }
  const stable = obj.after_stable_ms;
  if (stable !== undefined && (typeof stable !== 'number' || !Number.isSafeInteger(stable)
    || stable < 0 || stable > Math.min(5000, timeoutMs - 50))) {
    fail(field + '.after_stable_ms must be an integer from 0 to min(5000, timeout_ms - 50)');
  }
  return { name, click, tool, args, observe, before, after,
    ...(stable === undefined ? {} : { after_stable_ms: stable }) };
}

export function parseConfig(raw: unknown): Config {
  const obj = record(raw, 'scenario');
  allowed(obj, 'scenario', ['schema_version', 'url', 'timeout_ms', 'cases']);
  if (obj.schema_version !== 1) fail('schema_version must be 1');
  const url = localUrl(obj.url);
  const timeout_ms = obj.timeout_ms === undefined ? 3000 : obj.timeout_ms;
  if (typeof timeout_ms !== 'number' || !Number.isSafeInteger(timeout_ms) || timeout_ms < 100 || timeout_ms > 15000) {
    fail('timeout_ms must be an integer in 100–15000');
  }
  if (!Array.isArray(obj.cases) || obj.cases.length < 1 || obj.cases.length > 20) fail('provide 1–20 cases');
  const cases = obj.cases.map((item, index) => parseCase(item, index, timeout_ms));
  if (new Set(cases.map(test => test.name.toLowerCase())).size !== cases.length) fail('case names must be unique, ignoring case');
  return { schema_version: 1, url, timeout_ms, cases };
}

