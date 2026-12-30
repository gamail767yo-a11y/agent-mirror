# Agent Mirror

**[▶ Watch the short video walkthrough (MP4)](https://github.com/gamail767yo-a11y/agent-mirror/releases/download/v0.2.0/agent-mirror-cinematic.mp4)**

[View the recorded demo — no installation](https://gamail767yo-a11y.github.io/agent-mirror/) · [Download source release v0.2.0](https://github.com/gamail767yo-a11y/agent-mirror/releases/tag/v0.2.0)

**The button worked. The tool said success. Did both change the page?**

Agent Mirror checks whether a browser's [WebMCP](https://developer.chrome.com/docs/ai/webmcp/updates) tool produces the same **expected visible outcome** as the equivalent human action. For each case, it opens two fresh browser contexts, clicks the UI in one, calls the named WebMCP tool in the other, and checks both against the same expected page state. A successful tool response alone does not pass the test.

In the bundled shop, clicking **Add to cart** changes the cart badge from `0` to `1` and opens the cart drawer. The deliberately broken tool reports success but leaves the badge at `0` and the drawer closed. The report highlights the mismatch and, when screenshots are available, shows the two outcomes side by side.

## See the bug in a real browser

These are the native Chromium screenshots from the bundled rollback fixture, **not mockups**. Both lanes started with an empty cart; the tool itself returned success.

| Human click: cart stays open | WebMCP call: cart rolled back |
| --- | --- |
| ![Human lane, badge 1 and open cart](proof/sustained-rollback/orbit-lamp-human.png) | ![Tool lane, badge 0 and closed cart](proof/sustained-rollback/orbit-lamp-agent.png) |

| Check on the synthetic rollback | Result |
| --- | --- |
| First matching sample | Exit 0 (missed rollback) |
| 500 ms sampled hold | Exit 1 (regression detected) |

[Recorded comparison JSON](proof/verification.json) · [Browser report](proof/sustained-rollback/report.md) · [Reproduce](#run-locally). No model or API key is required. Sampled observations are bounded and may miss later or between-sample changes.

## Run locally

Use **Node.js 22+** and npm. From an extracted source archive or checkout:

```sh
git clone https://github.com/gamail767yo-a11y/agent-mirror.git
cd agent-mirror
npm ci
npm run build
npm run browser:install
npm run demo
```

The setup installs the pinned Playwright dependency and its Chromium Headless Shell (161.0.8219.4; no full browser install). If Chromium is missing required system libraries on Linux, use `npm run browser:install -- --with-deps`. The browser download requires network access, but the bundled shop and the test itself are local. No model, API key, or browser profile is needed.

If the Playwright download is unavailable but you already have a compatible local Chromium executable, set `AGENT_MIRROR_CHROMIUM` to the executable's absolute path. For example, prefix `npm run demo` with `AGENT_MIRROR_CHROMIUM=/absolute/path/to/chrome` on macOS or Linux. Prefer the Chromium version pinned by Playwright 1.66.1 (161.0.8219.4). The override is explicit; no browser or adapter is substituted automatically.

The first demo is **expected to exit 1**. It starts a synthetic shop on an ephemeral localhost port and prints the path to its `report.html`. For a passing run:

```sh
npm run demo -- --fixed
```

To test an optimistic UI update that looks correct for a moment but rolls back,
run `npm run demo -- --rollback` (exit 1 after a 500 ms sampled-hold check).
`npm run demo -- --fixed --stable` is the passing control. The report distinguishes
a successful WebMCP return from an unstable visible result.

Open the printed HTML report in a browser. This is a local source distribution; these commands do not require Agent Mirror to be published to npm.

## Test your own app

Start a local test instance with disposable data. Create a JSON scenario with a **baseline** and **expected final state**, then point the CLI at it:

```sh
node dist/src/cli.js ./scenario.json --out ./mirror-report
```

The output directory must not exist (default: `./agent-mirror-report`). This example uses the same selectors and tool arguments as the bundled shop:

```json
{
  "schema_version": 1,
  "url": "http://127.0.0.1:4173/",
  "timeout_ms": 3000,
  "cases": [
    {
      "name": "add-lamp",
      "click": "#add",
      "tool": "add_to_cart",
      "args": { "quantity": 1 },
      "observe": {
        "cartCount": { "kind": "text", "selector": "#cart-count" },
        "cartOpen": { "kind": "visible", "selector": "#drawer" }
      },
      "before": { "cartCount": "0", "cartOpen": false },
      "after": { "cartCount": "1", "cartOpen": true },
      "after_stable_ms": 500
    }
  ]
}
```

Replace the URL, selectors, tool name, and argument values with those of your app. Both expectations must define exactly the keys under `observe`:

| Probe | Expected type |
| --- | --- |
| `text` | String; outer whitespace is trimmed and internal runs of whitespace are collapsed |
| `visible` | Boolean; an absent element is false |
| `count` | Nonnegative integer; all CSS selector matches are counted |
| `attribute` | String or null; use the probe's `name` field to select the attribute |

Each case needs 1–16 probes, and a scenario can include up to 20 cases. The per-step timeout defaults to 3,000 ms and accepts 100–15,000 ms. Optional per-case `after_stable_ms` requires both lanes to keep matching across
sampled observations for the selected period inside the usual after-state timeout.
It defaults to zero (first match), is capped at 5000 ms, and must leave at least
50 ms of the timeout for observation. A mismatch, navigation context reset or
long sampling gap restarts the hold. This is sampled evidence, not proof of
continuous rendering, and may miss changes between samples or after the window.
Use a CSS selector that identifies one element for non-count probes. Fresh browser contexts isolate browser state, not backend data: use browser-local state, reset the backend independently, or make each operation safe to repeat. The tool does not reset your app.

### Count and attribute in the same local scenario

Here `count` matches all elements selected by `#drawer:not([hidden])`: zero
at baseline and one after the cart opens. This counts DOM matches, not visual
visibility. The `attribute` selector must identify one element. Its
`hidden` attribute starts as an empty string (present) and becomes null
(absent); neither is a boolean. Use `visible` instead when visibility itself
is the requirement.

After the setup in [Run locally](#run-locally), copy this POSIX-shell command
from the built source checkout. It starts the bundled fictional shop on a
local ephemeral port, uses the normal native CLI twice and leaves reports in
a new temporary directory. No external account or test server is needed.

```sh
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fixture, spec } from './dist/examples/store.js';

const root = await mkdtemp(join(tmpdir(), 'mirror-probes-'));
const server = await fixture();
try {
  for (const [name, expectedCount, expectedExit] of [
    ['correct', 1, 0], ['incorrect', 2, 1],
  ]) {
    const scenario = spec(server.url + '/?mode=pass');
    const cart = scenario.cases[0];
    cart.observe = {
      openDrawers: { kind: 'count', selector: '#drawer:not([hidden])' },
      hidden: { kind: 'attribute', selector: '#drawer', name: 'hidden' },
    };
    cart.before = { openDrawers: 0, hidden: '' };
    cart.after = { openDrawers: expectedCount, hidden: null };
    const input = join(root, name + '.json');
    const output = join(root, name);
    await writeFile(input, JSON.stringify(scenario));
    const child = spawn(process.execPath, ['dist/src/cli.js', input, '--out', output], {
      stdio: 'inherit',
    });
    const [code] = await once(child, 'close');
    assert.equal(code, expectedExit);
    const report = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'));
    assert.equal(report.adapter, 'native');
    const result = report.cases[0];
    assert.equal(result.agent.tool_status, 'success');
    for (const lane of [result.human, result.agent]) {
      assert.deepEqual(lane.before, {openDrawers:0,hidden:''});
      assert.deepEqual(lane.after, {openDrawers:1,hidden:null});
    }
    assert.equal(result.status, expectedExit === 0 ? 'pass' : 'regression');
    console.log(JSON.stringify({name,exit:code,browser:report.browser,status:result.status,before:result.agent.before,after:result.agent.after,differences:result.differences}));
  }
  console.log('Reports: ' + root);
} finally {
  await server.close();
}
NODE
```

The correct expectation exits 0; the deliberately incorrect count of two
exits 1 even though both the click and successful tool agree on one open
drawer. Both reports show the observed attribute as null. The wrapper itself
succeeds only if both CLI outcomes match. The native Chromium 158.0.8127.2
override was used to verify the recipe on synthetic data; the setup above
recommends the project's pinned Chromium. This does not test a real shop
or the accuracy of an upstream WebMCP implementation.

### Reports and exit status

- **0 — Pass:** Both lanes started at the declared baseline and matched the expected end state.
- **1 — Regression:** A lane did not reach the declared result, or the result failed the requested hold, or the WebMCP tool was missing or returned an error. Two matching but incorrect outcomes still fail.
- **2 — Setup/runtime error:** A bad scenario, failed baseline, tool invocation timeout, unsupported browser, or other infrastructure failure prevented a reliable comparison. An error takes precedence over a regression when both occur.

When a browser run reaches reporting, it writes `report.html`, `report.json`, and `report.md`; screenshots are best-effort. Invalid input can fail before any report is written. Review reports before sharing: your assertions, observed page data and screenshots can contain sensitive information.

## Scope and verification

- **Native is the default.** The tool uses Playwright's [WebMCP API](https://playwright.dev/docs/api/class-webmcp) in the bundled Chromium Headless Shell. WebMCP browser support is experimental. Missing native support is an error, not an automatic downgrade. Use `--adapter fixture` only for the explicit test shim; it is not proof of native WebMCP compatibility.
- **Local development only.** Point it only at an app you own or are authorized to test on loopback. The browser actually clicks and invokes tools. Do not use production data, credentials, or a live purchase flow. The runner expects a same-origin app without redirects, WebSockets, or service workers. Fresh browser contexts are not a security sandbox for untrusted apps: use a test instance whose own backend cannot reach real services.
- **A regression test, not an AI benchmark.** Agent Mirror calls a named tool with supplied arguments; it does not measure tool discovery or planning by an LLM, the relative quality of models, or speed across projects.

```sh
npm test
npm run test:browser
npm run test:fixture
```

The browser checks exercise the CLI against a synthetic app. The fixture command separately verifies the emulation route rather than substituting for a failed native test.

[MIT License](LICENSE).

[Verified demo reports and reproduction](docs/VERIFICATION.md) include the native browser evidence and the independent direct-Playwright baseline.

### Why check for a sustained result?

[Shopify's December 1 engineering post](https://shopify.engineering/webmcp)
and [Vercel's December WebMCP field notes](https://vercel.com/blog/making-the-web-agent-native-with-webmcp)
describe successful actions whose client UI does not reflect backend state.
[TanStack's optimistic-update discussion](https://github.com/TanStack/query/discussions/11408)
describes a related race in which a refetch can overwrite a briefly correct
state. Agent Mirror exercises that latter failure on its own synthetic page,
not a live retailer or the real TanStack code.

For a native, one-command reproduction of the rollback comparison, after
installing/building, run `node scripts/prove-rollback.mjs`. It uses only this
local synthetic page and compares first-match mode, sustained rollback
detection, and a sustained passing control.
