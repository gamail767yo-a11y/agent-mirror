# Verification

## v0.2.0, sustained-state revision

Verified on Linux with Node.js 24.24.0, Playwright 1.66.1 and native
Chromium Headless Shell 161.0.8219.4. The clean v0.1.0 source reran 92
unit and 26 native cases. The revised source passed **102 unit and 28 native
cases**, with neither failed nor skipped cases. Native browser suites are
serialized to reduce shared-host timing interference.

On the same synthetic rollback action, the unmodified v0.1.0 CLI accepted
the first matching sample (exit 0). With the 500 ms sampled hold, the revised
CLI caught the rollback after the native tool had already reported success
(exit 1); when both lanes sustained the expected result it passed (exit 0).
See the actual observations in `../proof/verification.json` and browser
reports in `../proof/sustained-rollback/` and `../proof/sustained-control/`.
The sampled check may miss changes between observations or after its window.
The test is not a benchmark, a real checkout, or a claim of continuous visual
equivalence.

## v0.1.0 historical overlap and fixture evidence

This project's competitor for the overlapping behavior is direct Playwright WebMCP plus hand-written UI assertions. Agent Mirror uses Playwright rather than replacing or speed-testing it. It adds a declarative scenario, isolated runs, checks against a known expected state, explicit exit categories, and a portable report. Model-selection benchmarks such as [WebMCP Evals](https://github.com/GoogleChromeLabs/webmcp-tools/tree/main/webmcp-evals) answer a different question; no claim is made about model latency, cost, or comparative speed.

The local synthetic storefront demonstrates two outcomes through the ordinary CLI on **native Chrome for Testing Headless Shell 161.0.8219.4**, Playwright 1.66.1, Linux:

| Case | Human, visible | Native tool | Tool lane, visible | CLI |
| --- | --- | --- | --- | --- |
| Fixed | badge 1, drawer open | successful tool call | badge 1, drawer open | 0 |
| Stale | badge 1, drawer open | successful tool call | badge 0, drawer closed | 1 |

Open `fixed/report.html` and `stale/report.html` within this directory. Those paths also contain the paired PNGs and JSON/Markdown reports. They concern a fictional storefront and were produced with the native adapter, not a mocked tool API. The repository includes a separate explicit fixture runner for comparison and CI; it is not evidence of native compatibility.

## Reproduce locally

```sh
npm ci
npm test
npm run browser:install
npm run test:browser
npm run test:fixture
npm run demo          # deliberately exits 1
npm run demo -- --fixed
```

The macOS/Linux CI workflow is included but was not run on GitHub. Local checks do not exercise a real shop, checkout, user account, third-party/internet URL, or model. Results should not be generalized beyond the supported browser and cases.

## Test inventory

92 non-browser cases: 38 CLI and schema validations, 30 comparisons/report checks, and 24 storefront and fixture checks. 26 browser cases: eight external CLI storefront cases and 18 browser driver/protocol cases. Each scenario is counted once; rerunning storefront cases with the fixture adapter is not added to the total.

To repeat the independent comparison on the same synthetic dataset:

```sh
npm run build
npm run compare:native
```

The harness uses direct Playwright APIs for the baseline, then invokes the actual Agent Mirror CLI with identical fixtures. It asserts parity of lane state and exit categories. It is intentionally not a performance benchmark.
