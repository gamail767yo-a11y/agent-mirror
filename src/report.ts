import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Adapter, Config, Outcome, State, Trace } from "./types.js";

export type Status = "pass" | "regression" | "error";
export type Lane = "human" | "agent";
export type Stage = "before" | "after";
export type Difference = {
  lane: Lane;
  kind: Stage;
  key: string;
  expected: State[string];
  observed: State[string] | null;
  observed_present: boolean;
};
export type CaseReport = {
  name: string;
  after_stable_ms?: number;
  status: Status;
  notes: string[];
  differences: Difference[];
  human: Outcome;
  agent: Outcome;
};
export type Report = {
  schema_version: 1;
  adapter: Adapter;
  browser: string | null;
  browser_error: string | null;
  screenshots?: "omitted";
  cases: CaseReport[];
  counts: { passed: number; regressions: number; errors: number };
  exit_code: 0 | 1 | 2;
};

function orderedState(state: State | null | undefined, expected: State): State | null {
  // The report only needs declared observations, not arbitrary metadata from a runner.
  return state == null ? null : Object.fromEntries(
    Object.keys(expected).sort().filter(key => Object.hasOwn(state, key)).map(key => [key, state[key]]),
  );
}

function normalizedOutcome(outcome: Outcome, expected: { before: State; after: State }): Outcome {
  const error = outcome.error;
  return {
    before: orderedState(outcome.before, expected.before),
    after: orderedState(outcome.after, expected.after),
    error: error ? { kind: error.kind, message: error.message } : null,
    tool_status: outcome.tool_status ?? null,
    ...(typeof outcome.after_stable === "boolean" ? { after_stable: outcome.after_stable } : {}),
  };
}

export function classify(config: Config, adapter: Adapter, trace: Trace,
                         options: { omitScreenshots?: boolean } = {}): Report {
  const invalidTrace = trace.browser == null || trace.browser.trim() === "" ||
    config.cases.length !== trace.cases.length ||
    config.cases.some((test, index) => trace.cases[index]?.name !== test.name);
  const browserError = trace.browser_error ??
    (invalidTrace ? "Browser trace does not match the requested cases or lacks a browser version." : null);
  // A top-level failure does not produce apparent semantic passes from an incomplete or stale trace.
  const cases = browserError !== null ? [] : config.cases.map((test, index): CaseReport => {
    const observed = trace.cases[index]!;
    const human = normalizedOutcome(observed.human, test);
    const agent = normalizedOutcome(observed.agent, test);
    const differences: Difference[] = [];
    const notes: string[] = [];
    let setupError = false;
    let regression = false;

    for (const [lane, outcome] of [["human", human], ["agent", agent]] as const) {
      if (outcome.error) {
        const { kind, message } = outcome.error;
        notes.push(`${lane} (${kind}): ${message}`);
        if (kind === "tool_missing" || kind === "tool_error" || kind === "unstable") {
          regression = true;
        } else {
          setupError = true;
          // A fixture can have a valid but wrong baseline sample. Transport failures cannot.
          if (kind !== "fixture") continue;
        }
      } else if (outcome.before == null || outcome.after == null) {
        setupError = true;
        notes.push(`${lane}: browser trace omits expected observation stages`);
        continue;
      }

      if (!outcome.error && (test.after_stable_ms ?? 0) > 0) {
        if (outcome.after_stable === undefined) {
          setupError = true;
          notes.push(lane + ": browser trace omits required after-state stability evidence");
        } else if (!outcome.after_stable) {
          regression = true;
        }
      }

      if (lane === "agent" && !outcome.error && outcome.tool_status !== "success") {
        setupError = true;
        notes.push("agent: browser trace does not confirm a successful tool call");
        continue;
      }

      for (const kind of ["before", "after"] as const) {
        const state = outcome[kind];
        if (state == null) continue; // An explicitly failed tool may not have an after sample.
        for (const key of Object.keys(test[kind]).sort()) {
          const expected = test[kind][key]!;
          const present = Object.hasOwn(state, key);
          const value = present ? state[key] : undefined;
          if (value === expected && present) continue;
          differences.push({
            lane, key, kind, expected, observed: value ?? null, observed_present: present,
          });
          if (kind === "before") setupError = true; else regression = true;
        }
      }
    }

    return {
      name: test.name,
      ...(test.after_stable_ms ? { after_stable_ms: test.after_stable_ms } : {}),
      status: setupError ? "error" : regression ? "regression" : "pass",
      notes, differences, human, agent,
    };
  });
  const counts = summarize(cases, browserError);
  const exit_code = counts.errors > 0 ? 2 : counts.regressions > 0 ? 1 : 0;
  return { schema_version: 1, adapter, browser: trace.browser ?? null, browser_error: browserError,
    ...(options.omitScreenshots ? { screenshots: "omitted" as const } : {}), cases, counts, exit_code };
}

function summarize(cases: CaseReport[], browserError: string | null): Report["counts"] {
  const result = { passed: 0, regressions: 0, errors: browserError === null ? 0 : 1 };
  for (const test of cases) {
    if (test.status === "pass") result.passed++;
    else if (test.status === "regression") result.regressions++;
    else result.errors++;
  }
  return result;
}


const escapeHtml = (value: string): string => value.replace(/[&<>"']/gu, char =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
const escapeMarkdown = (value: string): string => escapeHtml(value)
  .replace(/[\r\n\u2028\u2029]+/gu, " ")
  .replace(/[\\\x60*_\[\]()#!|~]/gu, char => "\\" + char)
  .replace(/:/gu, "&#58;");

function differenceText(diff: Difference): string {
  const observed = diff.observed_present ? JSON.stringify(diff.observed) : "<missing>";
  return `${diff.lane} ${diff.kind} ${diff.key}: expected ${JSON.stringify(diff.expected)}, observed ${observed}`;
}

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export function writeReports(out: string, report: Report): void {
  const { passed, regressions, errors } = report.counts;
  const summary = `${passed} passed · ${regressions} regressions · ${errors} errors`;
  const browser = report.browser ?? "unavailable";
  const adapter = report.adapter;
  let markdown = `# Agent Mirror\n\nRunner: ${escapeMarkdown(adapter)} · Browser: ${escapeMarkdown(browser)}\n\n${summary}\n`;
  let cards = "";
  if (report.screenshots === "omitted") {
    const notice = "Screenshots omitted by request. Declared observations may still contain private data.";
    markdown += `\n${notice}\n`;
    cards += `<p class="notice">${notice}</p>`;
  }
  if (report.browser_error !== null) {
    markdown += `\nBrowser error: ${escapeMarkdown(report.browser_error)}\n`;
    cards += `<p class="notice">${escapeHtml(report.browser_error)}</p>`;
  }

  for (const test of report.cases) {
    const status = test.status.toUpperCase();
    markdown += `\n## ${escapeMarkdown(test.name)} · ${status}\n`;
    cards += `<article><h2>${escapeHtml(test.name)} <span class="${test.status}">${status}</span></h2>`;
    if (test.after_stable_ms) {
      const requirement = `Required sampled after-state hold: ${test.after_stable_ms} ms.`;
      markdown += `\n${escapeMarkdown(requirement)}\n`;
      cards += `<p>${escapeHtml(requirement)}</p>`;
    }
    if (test.notes.length > 0 || test.differences.length > 0) {
      cards += "<ul>";
      for (const line of [...test.notes, ...test.differences.map(differenceText)]) {
        markdown += `- ${escapeMarkdown(line)}\n`;
        cards += `<li>${escapeHtml(line)}</li>`;
      }
      cards += "</ul>";
    }
    // Case names are validated slugs. Check again to avoid using a trace as a file path if called directly.
    if (report.screenshots !== "omitted" && /^[a-z0-9_-]{1,64}$/iu.test(test.name)) {
      cards += '<div class="shots">';
      for (const lane of ["human", "agent"] as const) {
        const name = `${test.name}-${lane}.png`;
        if (!isFile(join(out, name))) continue;
        markdown += `- [${lane} screenshot](./${name})\n`;
        cards += `<figure><figcaption>${lane}</figcaption><img loading="lazy" src="./${name}" alt="${lane} result"></figure>`;
      }
      cards += "</div>";
    }
    cards += "</article>";
  }

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' file:">
<title>Agent Mirror</title>
<style>
body{font:16px system-ui;background:#121620;color:#e7edfa;margin:3rem auto;max-width:66rem;padding:0 1rem}
article{padding:1rem 1.4rem;background:#1b2231;margin:1rem 0;border:1px solid #364059;border-radius:.9rem}
h1{letter-spacing:-.04em}
h2 span{font:700 .75rem system-ui;padding:.3em .6em;border-radius:.35rem;margin-left:.4rem}
.pass{background:#1d5644}.regression,.error{background:#783843}.notice{color:#ffc078}
.shots{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr));gap:1rem}
figure{margin:.6rem 0}figcaption{text-transform:uppercase;font-size:.7rem;letter-spacing:.14em}
img{width:100%;border-radius:.4rem}li{margin:.35rem 0;overflow-wrap:anywhere}
</style></head><body><main><h1>Agent Mirror</h1><p>${escapeHtml(adapter)} · ${escapeHtml(browser)}</p>
<p>${summary}</p>${cards}</main></body></html>
`;

  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  writeFileSync(join(out, "report.md"), markdown, { flag: "wx" });
  writeFileSync(join(out, "report.html"), html, { flag: "wx" });
}

