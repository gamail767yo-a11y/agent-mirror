import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { fixture } from '../examples/store.js';

type ToolResponse = {
  isError?: boolean;
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: { quantity: number };
};
type Definition = {
  name: string;
  description: string;
  inputSchema: {
    type: string;
    properties: { quantity: { type: string; minimum: number; maximum: number } };
    required: string[];
    additionalProperties: boolean;
  };
  execute: (args: unknown, options?: { signal: AbortSignal }) => Promise<ToolResponse>;
};
type FixtureAdapter = {
  tools(): Array<{ name: string }>;
  callTool(name: string, args: unknown): Promise<ToolResponse>;
};
type Options = {
  mode?: string;
  storage?: Map<string, string>;
  native?: boolean;
  registrationFails?: boolean;
};

const cartKey = 'agent-mirror-demo-quantity';
let server: Awaited<ReturnType<typeof fixture>>;
let client: string;
before(async () => {
  server = await fixture();
  client = await (await fetch(server.url + '/storefront-client.js')).text();
});
after(async () => { await server?.close(); });

// Evaluates the compiled producer script, not the agent/browser runner.
// The actual HTTP/Chromium/CLI path is covered by browser.test.ts.
async function storefront({ mode = 'pass', storage = new Map(), native = false, registrationFails = false }: Options = {}) {
  type Element = { textContent: string; hidden: boolean; addEventListener?(event: string, fn: () => void): void };
  const badge: Element = { textContent: '', hidden: false };
  const drawer: Element = { textContent: '', hidden: true };
  const drawerCount: Element = { textContent: '', hidden: false };
  let click: (() => void) | undefined;
  const button: Element = {
    textContent: 'Add to cart',
    hidden: false,
    addEventListener(event, handler) {
      assert.equal(event, 'click');
      click = handler;
    },
  };
  const elements: Record<string, Element> = {
    '#cart-count': badge, '#drawer': drawer, '#drawer-quantity': drawerCount, '#add': button,
  };
  const registered: Definition[] = [];
  const warnings: string[] = [];
  let ready: Promise<void> | undefined;
  const context = {
    URL,
    location: { href: server.url + '/?mode=' + mode },
    document: {
      querySelector(selector: string) { return elements[selector]; },
      modelContext: native ? {
        async registerTool(tool: Definition) {
          if (registrationFails) throw new Error('synthetic native registration failure');
          registered.push(tool);
        },
        waitForToolsUntil(promise: Promise<void>) {
          ready = promise;
        },
      } : undefined,
    },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
    console: { warn: (message: string) => warnings.push(message) },
    __agentMirrorFixture: undefined as FixtureAdapter | undefined,
  };
  // Remove only the empty module marker emitted by tsc. Wrap for top-level await and use a fresh realm.
  await runInNewContext('(async () => {\n' + client.replace(/^export \{\};\s*$/m, '') + '\n})()', context);
  assert(context.__agentMirrorFixture);
  assert(click);
  return {
    badge, drawer, drawerCount, storage, click, registered, warnings, ready,
    list() { return Array.from(context.__agentMirrorFixture!.tools(), tool => tool.name); },
    call(args: unknown, name = 'add_to_cart') { return context.__agentMirrorFixture!.callTool(name, args); },
  };
}

describe('Storefront HTTP fixture is inert and local', () => {
  test('only binds a loopback HTTP address and picks a usable port', () => {
    const url = new URL(server.url);
    assert.equal(url.protocol, 'http:');
    assert.equal(url.hostname, '127.0.0.1');
    assert(Number(url.port) > 0);
  });
  test('entry page shows its synthetic scope and includes only a local module', async () => {
    const response = await fetch(server.url + '/?mode=pass');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/html\b/);
    const html = await response.text();
    assert.match(html, /Local demo only\. No payment/);
    assert.deepEqual(Array.from(html.matchAll(/<script[^>]*src="([^"]+)"/g), m => m[1]), ['/storefront-client.js']);
    assert.doesNotMatch(html, /<form\b|<iframe\b|https?:\/\//i);
  });
  test('serves the compiled client as local JavaScript with correct MIME type', async () => {
    const response = await fetch(server.url + '/storefront-client.js');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/javascript\b/);
    assert.match(await response.text(), /add_to_cart/);
  });
  test('HTML forbids form submissions and does not allow arbitrary external requests', async () => {
    const response = await fetch(server.url);
    const csp = response.headers.get('content-security-policy') ?? '';
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /form-action 'none'/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    await response.body?.cancel();
  });
  test('HEAD returns the HTML metadata but no page body', async () => {
    const response = await fetch(server.url, { method: 'HEAD' });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/html\b/);
    assert.equal(await response.text(), '');
  });
  test('POST to the fixture is rejected and cannot place a purchase', async () => {
    const response = await fetch(server.url + '/', { method: 'POST', body: '{}' });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'GET, HEAD');
    await response.body?.cancel();
  });
  test('the fixture has no checkout or order endpoint', async () => {
    for (const path of ['/checkout', '/orders', '/cart']) {
      const response = await fetch(server.url + path);
      assert.equal(response.status, 404, path);
      await response.body?.cancel();
    }
  });
  test('cart state does not depend on cache or server cookies', async () => {
    const response = await fetch(server.url);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('set-cookie'), null);
    await response.body?.cancel();
  });
});

describe('Storefront producer behavior', () => {
  test('new cart is initially zero and the drawer is hidden', async () => {
    const page = await storefront();
    assert.equal(page.badge.textContent, '0');
    assert.equal(page.drawerCount.textContent, '0');
    assert.equal(page.drawer.hidden, true);
    assert.equal(page.storage.has(cartKey), false);
  });
  test('two human clicks show the full quantity in the opening drawer', async () => {
    const page = await storefront();
    page.click();
    page.click();
    assert.equal(page.badge.textContent, '2');
    assert.equal(page.drawerCount.textContent, '2');
    assert.equal(page.drawer.hidden, false);
  });
  test('read-write local storage survives restart while the drawer closes', async () => {
    const page = await storefront();
    page.click();
    const restarted = await storefront({ storage: page.storage });
    assert.equal(restarted.badge.textContent, '1');
    assert.equal(restarted.drawerCount.textContent, '1');
    assert.equal(restarted.drawer.hidden, true);
  });
  test('a fresh context does not inherit the cart from a previous run', async () => {
    const page = await storefront();
    await page.call({ quantity: 4 });
    const separatePage = await storefront();
    assert.equal(separatePage.badge.textContent, '0');
    assert.equal(page.badge.textContent, '4');
  });
  test('malformed stored quantity resets to safe zero', async () => {
    for (const value of ['unparseable', '-3', '0.5', '1e200']) {
      const page = await storefront({ storage: new Map([[cartKey, value]]) });
      assert.equal(page.badge.textContent, '0', value);
    }
  });
  test('native registration advertises a bounded, required quantity', async () => {
    const page = await storefront({ native: true });
    assert(page.ready);
    await page.ready;
    assert.equal(page.registered.length, 1);
    const definition = page.registered[0]!;
    assert.equal(definition.name, 'add_to_cart');
    assert.equal(definition.inputSchema.type, 'object');
    assert.equal(definition.inputSchema.properties.quantity.type, 'integer');
    assert.equal(definition.inputSchema.properties.quantity.minimum, 1);
    assert.equal(definition.inputSchema.properties.quantity.maximum, 10);
    assert.equal(definition.inputSchema.required.join(','), 'quantity');
    assert.equal(definition.inputSchema.additionalProperties, false);
  });
  test('successful agent call returns and shows the requested quantity', async () => {
    const page = await storefront();
    assert.deepEqual(page.list(), ['add_to_cart']);
    const response = await page.call({ quantity: 3 });
    assert.equal(response.structuredContent?.quantity, 3);
    assert.equal(response.content[0]?.type, 'text');
    assert.equal(page.storage.get(cartKey), '3');
    assert.equal(page.drawerCount.textContent, '3');
    assert.equal(page.drawer.hidden, false);
  });
  test('largest advertised quantity works exactly, without rounding', async () => {
    const page = await storefront();
    const response = await page.call({ quantity: 10 });
    assert.equal(response.structuredContent?.quantity, 10);
    assert.equal(page.badge.textContent, '10');
  });
  test('stale fixture mutates test state only, despite a success envelope', async () => {
    const page = await storefront({ mode: 'stale' });
    const response = await page.call({ quantity: 2 });
    assert.equal(response.structuredContent?.quantity, 2);
    assert.equal(page.storage.get(cartKey), '2');
    assert.equal(page.badge.textContent, '0');
    assert.equal(page.drawerCount.textContent, '0');
  });
  test('drawer fault hides the dialog but keeps the payload and quantity correct', async () => {
    const page = await storefront({ mode: 'drawer' });
    const response = await page.call({ quantity: 4 });
    assert.equal(response.structuredContent?.quantity, 4);
    assert.equal(page.badge.textContent, '4');
    assert.equal(page.drawerCount.textContent, '4');
    assert.equal(page.drawer.hidden, true);
  });
  test('unregistered tool name is rejected without changing test storage', async () => {
    const page = await storefront();
    const response = await page.call({ quantity: 1 }, 'checkout');
    assert.equal(response.isError, true);
    assert.equal(page.storage.has(cartKey), false);
  });
  test('missing-tool mode withholds native and fixture discovery', async () => {
    const page = await storefront({ native: true, mode: 'missing' });
    assert.deepEqual(page.list(), []);
    assert.equal(page.registered.length, 0);
    assert.equal((await page.call({ quantity: 1 })).isError, true);
  });
  test('invalid input cannot mutate the cart', async () => {
    const page = await storefront();
    for (const bad of [null, {}, { quantity: '1' }, { quantity: 1.5 }, { quantity: 0 },
      { quantity: -1 }, { quantity: 11 }, { quantity: 1, checkout: true }]) {
      const response = await page.call(bad);
      assert.equal(response.isError, true, JSON.stringify(bad));
    }
    assert.equal(page.storage.has(cartKey), false);
    assert.equal(page.badge.textContent, '0');
  });
  test('explicit tool error does not affect a human click', async () => {
    const page = await storefront({ mode: 'tool-error' });
    assert.equal((await page.call({ quantity: 1 })).isError, true);
    assert.equal(page.storage.has(cartKey), false);
    page.click();
    assert.equal(page.badge.textContent, '1');
  });
  test('timeout honors the native cancellation signal without mutating the cart', async () => {
    const page = await storefront({ native: true, mode: 'timeout' });
    const controller = new AbortController();
    let finished = false;
    const pending = page.registered[0]!.execute({ quantity: 1 }, { signal: controller.signal })
      .then(result => { finished = true; return result; });
    await Promise.resolve();
    assert.equal(finished, false);
    controller.abort();
    assert.equal((await pending).isError, true);
    assert.equal(page.storage.has(cartKey), false);
  });
  test('native registration rejection stays visible and does not invent a native tool', async () => {
    const page = await storefront({ native: true, registrationFails: true });
    assert.equal(page.registered.length, 0);
    assert.equal(page.warnings.length, 1);
    assert.match(page.warnings[0]!, /registration failed/);
    assert.deepEqual(page.list(), ['add_to_cart']); // Fixture is a separate, explicit adapter.
  });
});
