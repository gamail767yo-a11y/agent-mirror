import type { Config } from '../src/types.js';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const html = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mirror Supply</title>
<style>
:root{font:16px system-ui;color:#14282a;background:#eee9dd}
body{margin:0}
header{padding:1rem clamp(1rem,4vw,2.5rem);display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #cec7b6}
header strong{letter-spacing:.15em;font-size:13px}
header div{display:flex;align-items:center;gap:.5rem}
#cart-count{border-radius:50%;width:1.7rem;height:1.7rem;display:grid;place-items:center;background:#163a3b;color:#fff;font-weight:700}
main{max-width:610px;margin:3rem auto;padding:0 1rem;display:grid;grid-template-columns:minmax(75px,160px) 1fr;gap:clamp(.75rem,4vw,2rem);align-items:center}
.visual{background:#1d3b40;color:#e8dcae;display:grid;place-items:center;aspect-ratio:1;border-radius:1rem;font-size:clamp(28px,11vw,80px)}
h1{font:700 clamp(1.5rem,5vw,2.25rem) Georgia;margin:0}
p{line-height:1.4}
button{background:#163a3b;color:#fff;padding:.6rem .95rem;border:0;border-radius:2rem;font-weight:600;cursor:pointer}
button:focus-visible{outline:3px solid #50521b;outline-offset:3px}
#drawer{margin:1.5rem auto;width:max-content;max-width:85vw;background:#fff;border:1px solid #9cb0ab;border-radius:.5rem;padding:.8rem 1rem}
</style>
</head>
<body>
<header><strong>MIRROR SUPPLY · TEST STORE</strong><div>Cart <output id="cart-count" aria-label="Cart quantity">0</output></div></header>
<main>
  <div class="visual" aria-hidden="true">◉</div>
  <section><h1>Orbit Desk Lamp</h1><p>Local demo only. No payment, account or external services.</p><button id="add" type="button">Add to cart</button></section>
</main>
<aside id="drawer" aria-label="Your cart" aria-live="polite" hidden>Orbit Desk Lamp × <span id="drawer-quantity">0</span></aside>
<script type="module" src="/storefront-client.js"></script>
</body>
</html>`;

export async function fixture(): Promise<{ url: string; close: () => Promise<void> }> {
  const client = await readFile(new URL('./storefront-client.js', import.meta.url));
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    const pathname = req.url?.split('?', 1)[0];
    if (pathname === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(req.method === 'HEAD' ? undefined : html);
    } else if (pathname === '/storefront-client.js') {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.end(req.method === 'HEAD' ? undefined : client);
    } else {
      res.writeHead(404).end();
    }
  });

  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Loopback fixture did not receive an HTTP port.');
  }
  return {
    url: 'http://127.0.0.1:' + address.port,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    }),
  };
}

export const spec = (url: string): Config => ({
  schema_version: 1 as const,
  url,
  timeout_ms: 3000,
  cases: [{
    name: 'orbit-lamp',
    click: '#add',
    tool: 'add_to_cart',
    args: { quantity: 1 },
    observe: {
      badge: { kind: 'text' as const, selector: '#cart-count' },
      drawer: { kind: 'visible' as const, selector: '#drawer' },
    },
    before: { badge: '0', drawer: false },
    after: { badge: '1', drawer: true },
  }],
});
