import { isAbsolute, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { stabilityWindow } from './stability.js';
import { chromium, errors, type Browser, type BrowserContext, type Page } from 'playwright';
import type { Adapter, Case, Config, LaneError, Outcome, State, Trace } from './types.js';

type Lane = 'human' | 'agent';
type FixtureStatus = 'success' | 'missing' | 'error';
declare global {
  interface Document { modelContext?: { registerTool?: unknown }; }
  interface Window {
    __agentMirrorFixture?: {
      tools(): { name: string }[] | Promise<{ name: string }[]>;
      callTool(name: string, args: Case['args']): unknown;
    };
  }
}

class StepTimeout extends Error {}
const fail = (kind: LaneError['kind'], message: string): LaneError => ({ kind, message });

function checkedUrl(s: string): URL {
  const url = new URL(s);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username || url.password
  ) {
    throw new Error('Only a loopback HTTP(S) test URL without credentials is supported.');
  }
  return url;
}

function sameOrigin(s: string, allowed: URL): boolean {
  try {
    const url = new URL(s);
    return url.origin === allowed.origin && !url.username && !url.password;
  } catch { return false; }
}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  if (ms <= 0) return Promise.reject(new StepTimeout('Deadline exceeded.'));
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new StepTimeout('Deadline exceeded.')), ms);
    }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

function remaining(end: number): number {
  return Math.max(1, Math.ceil(end - performance.now()));
}

function matches(got: State, expected: State): boolean {
  return Object.entries(expected).every(([key, value]) => Object.hasOwn(got, key) && got[key] === value);
}

async function snapshot(page: Page, probes: Case['observe'], ms: number): Promise<State> {
  return within(page.evaluate((observe) => {
    const state: Record<string, string | number | boolean | null> = Object.create(null);
    for (const [key, probe] of Object.entries(observe)) {
      const found = document.querySelectorAll(probe.selector);
      if (probe.kind === 'count') {
        state[key] = found.length;
        continue;
      }
      if (!found.length && probe.kind === 'visible') {
        state[key] = false;
        continue;
      }
      // Don't silently pick the first element for an ambiguous selector.
      if (found.length !== 1) continue;
      const el = found.item(0);
      switch (probe.kind) {
        case 'text':
          state[key] = (el instanceof HTMLElement ? el.innerText : el.textContent ?? '').trim().replace(/\s+/g, ' ');
          break;
        case 'attribute':
          state[key] = el.getAttribute(probe.name);
          break;
        case 'visible': {
          const bounds = el.getBoundingClientRect();
          state[key] = bounds.width > 0 && bounds.height > 0 &&
            el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
          break;
        }
      }
    }
    return state;
  }, probes), ms);
}

async function waitForState(page: Page, origin: URL, probes: Case['observe'], expected: State,
                            ms: number, stableMs = 0): Promise<{ state: State; stable: boolean; seen: boolean }> {
  const end = performance.now() + ms;
  const window = stabilityWindow(stableMs);
  let state: State = {};
  let sampled = false;
  do {
    if (!sameOrigin(page.url(), origin)) throw new Error('Page left the allowed origin.');
    try {
      state = await snapshot(page, probes, remaining(end));
      sampled = true;
      if (!sameOrigin(page.url(), origin)) throw new Error('Page left the allowed origin.');
      if (window.sample(matches(state, expected), performance.now())) {
        return { state, stable: true, seen: true };
      }
    } catch (err) {
      // A final short poll cannot invalidate the last observation, nor prove a hold.
      if (err instanceof StepTimeout && sampled) break;
      if (!(err instanceof Error) || !err.message.includes('Execution context was destroyed')) throw err;
      window.reset();
    }
    if (performance.now() < end) await sleep(Math.min(40, remaining(end)));
  } while (performance.now() < end);
  return { state, stable: false, seen: window.seen };
}

async function limitRoutes(context: BrowserContext, allowed: URL, timeout: number): Promise<void> {
  // This is a same-origin test runner, not a sandbox for hostile websites.
  await context.route('**/*', async (route) => {
    const requestUrl = route.request().url();
    if (!sameOrigin(requestUrl, allowed)) {
      await route.abort('blockedbyclient').catch(() => {});
      return;
    }
    try {
      // route.continue can silently follow redirects; keep them visible to the guard.
      const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout });
      try {
        const location = response.headers().location;
        if (location && response.status() >= 300 && response.status() < 400) {
          await route.abort('blockedbyclient');
        } else {
          await route.fulfill({ response });
        }
      } finally {
        await response.dispose();
      }
    } catch {
      await route.abort('failed').catch(() => {});
    }
  });
  await context.routeWebSocket(/.*/, (route) =>
    route.close({ code: 1008, reason: 'WebSockets are disabled for local parity runs.' }).catch(() => {}),
  );
}

async function nativeCall(page: Page, scenario: Case, ms: number): Promise<LaneError | null> {
  if (!page.webmcp || !(await within(page.evaluate(() =>
    window.isSecureContext && typeof document.modelContext?.registerTool === 'function',
  ), ms))) {
    return fail('unsupported', 'Chromium did not expose native WebMCP on this page; no fixture fallback was used.');
  }

  let found = false;
  let sampled = false;
  const deadline = performance.now() + ms;
  try {
    do {
      const budget = remaining(deadline);
      const tools = await within(page.webmcp.tools({ timeout: budget }), budget);
      sampled = true;
      if (tools.some((tool) => tool.name === scenario.tool)) {
        found = true;
        break;
      }
      if (performance.now() < deadline) await sleep(Math.min(40, remaining(deadline)));
    } while (performance.now() < deadline);
  } catch (err) {
    if (!sampled || !(err instanceof StepTimeout || err instanceof errors.TimeoutError)) {
      return fail('infrastructure', 'Native WebMCP discovery did not complete. Check the Chromium installation.');
    }
  }
  if (!found) return fail('tool_missing', 'The named tool was not registered before the deadline.');

  try {
    const result: unknown = await within(page.webmcp.callTool(scenario.tool, scenario.args, { timeout: ms }), ms);
    if (typeof result === 'object' && result !== null && 'isError' in result && result.isError === true) {
      return fail('tool_error', 'The WebMCP tool reported isError=true.');
    }
    return null;
  } catch (err) {
    return err instanceof errors.TimeoutError || err instanceof StepTimeout
      ? fail('infrastructure', 'The WebMCP tool timed out; no parity verdict is available.')
      : fail('tool_error', 'The WebMCP tool call failed.');
  }
}

async function fixtureCall(page: Page, scenario: Case, ms: number): Promise<LaneError | null> {
  try {
    const status = await within(page.evaluate(async ({ name, args }): Promise<FixtureStatus> => {
      const fixture = window.__agentMirrorFixture;
      if (!fixture || typeof fixture.tools !== 'function' || typeof fixture.callTool !== 'function') return 'missing';
      if (!(await fixture.tools()).some((tool) => tool.name === name)) return 'missing';
      const result = await fixture.callTool(name, args);
      return typeof result === 'object' && result !== null && 'isError' in result && result.isError === true
        ? 'error' : 'success';
    }, { name: scenario.tool, args: scenario.args }), ms);
    if (status === 'missing') return fail('tool_missing', 'The explicit fixture did not register the named tool.');
    if (status === 'error') return fail('tool_error', 'The fixture tool reported isError=true.');
    return null;
  } catch (err) {
    return err instanceof StepTimeout
      ? fail('infrastructure', 'The fixture tool timed out; no parity verdict is available.')
      : fail('tool_error', 'The fixture tool call failed.');
  }
}

async function runLane(browser: Browser, origin: URL, scenario: Case, adapter: Adapter, lane: Lane,
                       ms: number, out: string, omitScreenshots: boolean): Promise<Outcome> {
  const outcome: Outcome = { before: null, after: null, error: null };
  let context: BrowserContext | undefined;
  let page: Page | undefined;

  try {
    context = await within(browser.newContext({
      viewport: { width: 900, height: 560 },
      serviceWorkers: 'block',
      acceptDownloads: false,
    }), ms);
    await within(limitRoutes(context, origin, ms), ms);
    page = await within(context.newPage(), ms);
    const response = await within(page.goto(origin.href, { waitUntil: 'domcontentloaded', timeout: ms }), ms);
    if (!response?.ok() || !sameOrigin(page.url(), origin)) {
      outcome.error = fail('fixture', 'The local page did not load successfully.');
      return outcome;
    }
    outcome.before = (await waitForState(page, origin, scenario.observe, scenario.before, ms)).state;
    if (!matches(outcome.before, scenario.before)) {
      outcome.error = fail('fixture', 'The initial page did not match the declared baseline.');
      return outcome;
    }

    if (lane === 'human') {
      try {
        await within(page.locator('css=' + scenario.click).click({ timeout: ms }), ms);
      } catch {
        outcome.error = fail('fixture', 'Human click failed; check the CSS selector and page readiness.');
      }
    } else {
      outcome.error = await (adapter === 'native' ? nativeCall(page, scenario, ms) : fixtureCall(page, scenario, ms));
      if (outcome.error === null) outcome.tool_status = 'success';
    }
    if (outcome.error === null) {
      const stableMs = scenario.after_stable_ms ?? 0;
      const observed = await waitForState(page, origin, scenario.observe, scenario.after, ms, stableMs);
      outcome.after = observed.state;
      if (stableMs > 0) {
        outcome.after_stable = observed.stable;
        if (observed.seen && !observed.stable) {
          outcome.error = fail('unstable', 'Expected state matched but was not observed to remain stable for '
            + stableMs + ' ms within the deadline.');
        }
      }
    }
  } catch {
    outcome.error = fail('infrastructure', 'Browser setup, navigation or observation failed; check the URL and probe selectors.');
  } finally {
    if (!omitScreenshots && page && sameOrigin(page.url(), origin)) {
      await within(page.screenshot({ path: join(out, `${scenario.name}-${lane}.png`), timeout: 1500 }), 1500)
        .catch(() => {});
    }
    if (context) await within(context.close(), 2000).catch(() => {});
  }
  return outcome;
}

export async function runBrowser(config: Config, adapter: Adapter, out: string,
                                 options: { omitScreenshots?: boolean } = {}): Promise<Trace> {
  const trace: Trace = { browser: null, browser_error: null, cases: [] };
  let origin: URL;
  try {
    origin = checkedUrl(config.url);
  } catch {
    trace.browser_error = 'Only a loopback HTTP(S) test URL without credentials is supported.';
    return trace;
  }

  const override = process.env.AGENT_MIRROR_CHROMIUM;
  if (override && !isAbsolute(override)) {
    trace.browser_error = 'AGENT_MIRROR_CHROMIUM must be an absolute path to a local Chromium executable.';
    return trace;
  }
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({
      ...(override ? { executablePath: override } : {}),
      headless: true,
      timeout: 12000,
      args: adapter === 'native' ? ['--enable-features=WebMCP,WebMCPTesting'] : [],
    });
    trace.browser = browser.version();
    for (const scenario of config.cases) {
      // Per-case browser contexts have no cookies, local storage or session state in common.
      const human = await runLane(browser, origin, scenario, adapter, 'human', config.timeout_ms, out, options.omitScreenshots === true);
      const agent = await runLane(browser, origin, scenario, adapter, 'agent', config.timeout_ms, out, options.omitScreenshots === true);
      trace.cases.push({ name: scenario.name, human, agent });
    }
  } catch {
    trace.browser_error = 'Chromium did not start or the browser connection failed. Check the browser installation.';
  } finally {
    if (browser) await within(browser.close(), 4000).catch(() => {});
  }
  return trace;
}
