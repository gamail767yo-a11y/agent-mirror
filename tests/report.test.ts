import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { classify, writeReports } from "../src/report.js";
import type { Config, Outcome, State, Trace } from "../src/types.js";

const before: State = { note: null, total: 0, status: "Ready" };
const after: State = { total: 1, status: "Added", note: "ok" };
const config: Config = {
  schema_version: 1, url: "http://127.0.0.1:4321", timeout_ms: 3000,
  cases: [
    { name: "add-to-cart", click: "#add", tool: "addToCart", args: {},
      observe: { note: { kind: "attribute", selector: "#note", name: "aria-label" },
        total: { kind: "count", selector: ".item" },
        status: { kind: "text", selector: "#status" } },
      before, after },
  ],
};
const outcome = (value: State = after, base: State = before): Outcome => ({
  before: base, after: value, error: null, tool_status: null,
});
function trace(human: Outcome = outcome(), agent: Outcome = outcome()): Trace {
  return { browser: "Chromium 149", browser_error: null,
    cases: [{ name: "add-to-cart", human, agent: { ...agent, tool_status: "success" } }] };
}

test("reports parity only if both lanes meet the explicit before and after values", () => {
  const report = classify(config, "native", trace());
  assert.equal(report.exit_code, 0);
  assert.deepEqual(report.counts, { passed: 1, regressions: 0, errors: 0 });
  assert.deepEqual(report.cases[0]!.differences, []);
  assert.equal(report.cases[0]!.status, "pass");
});

test("equal-but-wrong results fail both lanes and sort keys canonically", () => {
  const wrong = { total: 0, status: "Ready", note: "ok" };
  const report = classify(config, "fixture", trace(outcome(wrong), outcome(wrong)));
  assert.equal(report.exit_code, 1);
  assert.equal(report.cases[0]!.status, "regression");
  assert.deepEqual(report.cases[0]!.differences.map(({ lane, kind, key }) => [lane, kind, key]), [
    ["human", "after", "status"], ["human", "after", "total"],
    ["agent", "after", "status"], ["agent", "after", "total"],
  ]);
  const reordered = { status: wrong.status, note: wrong.note, total: wrong.total };
  const second = classify(config, "fixture", trace(outcome(reordered), outcome(reordered)));
  assert.equal(JSON.stringify(report), JSON.stringify(second));
});

test("separates missed effects by lane and names the expected and actual field", () => {
  const report = classify(config, "native", trace(outcome(), outcome({ ...after, total: 2 })));
  assert.deepEqual(report.cases[0]!.differences, [
    { lane: "agent", kind: "after", key: "total", expected: 1, observed: 2, observed_present: true },
  ]);
});

test("a missing field does not satisfy an expected null; bad baseline is setup error", () => {
  const report = classify(config, "native", trace(outcome(after, { total: 0, status: "Ready" })));
  assert.equal(report.exit_code, 2);
  assert.deepEqual(report.cases[0]!.differences, [
    { lane: "human", kind: "before", key: "note", expected: null, observed: null, observed_present: false },
  ]);
});

test("unsupported/failed setup remains an infra error, distinct from tool regressions", () => {
  for (const kind of ["unsupported", "infrastructure", "fixture", "tool_error", "tool_missing"] as const) {
    const t = trace(outcome(), { before, after: null, error: { kind, message: "unavailable" } });
    const report = classify(config, "native", t);
    const regression = kind === "tool_error" || kind === "tool_missing";
    assert.equal(report.exit_code, regression ? 1 : 2);
    assert.deepEqual(report.cases[0]!.differences, []);
    assert.match(report.cases[0]!.notes[0]!, new RegExp(kind, "u"));
  }
});

test("a sampled fixture baseline failure preserves field-level explanations", () => {
  const badFixture: Outcome = {
    before: { ...before, status: "Loading" }, after: null,
    error: { kind: "fixture", message: "Unexpected baseline" },
  };
  const report = classify(config, "native", trace(badFixture));
  assert.equal(report.exit_code, 2);
  assert.deepEqual(report.cases[0]!.differences, [
    { lane: "human", kind: "before", key: "status", expected: "Ready", observed: "Loading", observed_present: true },
  ]);
});

test("a trace without the right cases or browser cannot silently pass", () => {
  const report = classify(config, "native", { ...trace(), cases: [{ ...trace().cases[0]!, name: "wrong" }] });
  assert.equal(report.exit_code, 2);
  assert.notEqual(report.browser_error, null);
  assert.deepEqual(report.cases, []);
});

test("neutralizes markup and link text; report assets are existing safe-slug filenames", () => {
  const dir = mkdtempSync(join(tmpdir(), "mirror-report-"));
  try {
    const hostile = '<b data-val="x&y">[open](file:/example)</b>';
    const t = trace(outcome(), outcome({ ...after, status: hostile }));
    t.browser = "<custom-browser>";
    writeFileSync(join(dir, "add-to-cart-agent.png"), "");
    writeReports(dir, classify(config, "native", t));
    const html = readFileSync(join(dir, "report.html"), "utf8");
    const markdown = readFileSync(join(dir, "report.md"), "utf8");
    const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8"));
    assert.equal(report.cases[0]!.differences[0]!.observed, hostile);
    assert.ok(html.includes("&lt;custom-browser&gt;"));
    assert.ok(html.includes("&lt;b data-val="));
    assert.ok(!html.includes("<b data-val="));
    assert.ok(html.includes('src="./add-to-cart-agent.png"'));
    assert.ok(!html.includes('src="./add-to-cart-human.png"'));
    assert.ok(!markdown.includes("[open](file:"));
    assert.match(markdown, /&lt;b data-val=/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function withReportDir(body: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "mirror-report-"));
  try { body(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("flags a human-only after regression without blaming the agent lane", () => {
  const result = classify(config, "native", trace(outcome({ ...after, note: "wrong" })));
  assert.equal(result.exit_code, 1);
  assert.deepEqual(result.cases[0]!.differences.map(diff => [diff.lane, diff.key]), [["human", "note"]]);
});

test("does not coerce a text observation to a number", () => {
  const local = structuredClone(config);
  local.cases[0]!.after.status = "1";
  const result = classify(local, "native", trace(
    outcome({ ...after, status: "1" }), outcome({ ...after, status: 1 }),
  ));
  const diff = result.cases[0]!.differences[0]!;
  assert.equal(diff.expected, "1");
  assert.equal(diff.observed, 1);
});

test("preserves explicit false, zero, empty string, and null observations", () => {
  const local: Config = structuredClone(config);
  const fieldValues = { active: false, total: 0, status: "", note: null };
  const c = local.cases[0]!;
  c.observe.active = { kind: "visible", selector: "#busy" };
  c.before = fieldValues;
  c.after = fieldValues;
  const result = classify(local, "native", trace(outcome(fieldValues, fieldValues), outcome(fieldValues, fieldValues)));
  assert.equal(result.exit_code, 0);
  assert.deepEqual(result.cases[0]!.agent.after, fieldValues);
});

test("does not compare a missing snapshot as though every field regressed", () => {
  const absent: Outcome = { ...outcome(), after: null };
  const result = classify(config, "native", trace(absent));
  assert.equal(result.exit_code, 2);
  assert.match(result.cases[0]!.notes[0]!, /omits expected observation stages/u);
  assert.deepEqual(result.cases[0]!.differences, []);
});

test("rejects equal screenshots without confirmed tool success", () => {
  const t = trace();
  t.cases[0]!.agent.tool_status = null;
  const result = classify(config, "native", t);
  assert.equal(result.exit_code, 2);
  assert.match(result.cases[0]!.notes[0]!, /does not confirm/u);
});

test("a reported tool error remains a regression even after the expected change", () => {
  const t = trace(outcome(), { ...outcome(), error: { kind: "tool_error", message: "Explicit tool error" } });
  t.cases[0]!.agent.tool_status = null;
  const result = classify(config, "native", t);
  assert.equal(result.exit_code, 1);
  assert.deepEqual(result.cases[0]!.differences, []);
  assert.match(result.cases[0]!.notes[0]!, /Explicit tool error/u);
});

test("keeps observed after-effects of a failed tool when the runner captured them", () => {
  const t = trace(outcome(), { ...outcome({ ...after, total: 3 }), error: { kind: "tool_error", message: "Partial effect" } });
  const result = classify(config, "native", t);
  assert.equal(result.exit_code, 1);
  assert.deepEqual(result.cases[0]!.differences, [
    { lane: "agent", kind: "after", key: "total", expected: 1, observed: 3, observed_present: true },
  ]);
});

test("an unsupported lane with partial fields does not invent a semantic regression", () => {
  const t = trace(outcome(), { before: {}, after: {}, error: { kind: "unsupported", message: "No WebMCP" } });
  const result = classify(config, "native", t);
  assert.equal(result.exit_code, 2);
  assert.deepEqual(result.cases[0]!.differences, []);
  assert.match(result.cases[0]!.notes[0]!, /No WebMCP/u);
});

test("a browser-level error invalidates stale observations from prior cases", () => {
  const t = trace();
  t.browser_error = "Browser disconnected";
  const result = classify(config, "native", t);
  assert.equal(result.exit_code, 2);
  assert.equal(result.browser_error, "Browser disconnected");
  assert.equal(result.counts.passed, 0);
});

test("a trace with a blank browser version is invalid even if observations match", () => {
  const result = classify(config, "native", { ...trace(), browser: " " });
  assert.equal(result.exit_code, 2);
  assert.match(result.browser_error!, /browser version/u);
});

test("combines pass, regression, and infrastructure counts in scenario order", () => {
  const local = structuredClone(config);
  const a = local.cases[0]!;
  local.cases = [{ ...a, name: "z-pass" }, { ...a, name: "a-regression" }, { ...a, name: "b-error" }];
  const good = trace().cases[0]!;
  const regressed = trace(outcome(), outcome({ ...after, note: "unmodified" })).cases[0]!;
  const setupError = trace({ before: null, after: null, error: { kind: "infrastructure", message: "Navigation timeout" } }).cases[0]!;
  const result = classify(local, "native", { ...trace(), cases: [
    { ...good, name: "z-pass" }, { ...regressed, name: "a-regression" }, { ...setupError, name: "b-error" },
  ] });
  assert.deepEqual(result.counts, { passed: 1, regressions: 1, errors: 1 });
  assert.deepEqual(result.cases.map(c => c.name), ["z-pass", "a-regression", "b-error"]);
  assert.equal(result.exit_code, 2);
});

test("does not mutate its inputs when canonicalizing state", () => {
  const local = structuredClone(config);
  const t = trace();
  const expectedOrder = Object.keys(local.cases[0]!.after);
  const rawOrder = Object.keys(t.cases[0]!.agent.after!);
  Object.freeze(local.cases[0]!.after);
  Object.freeze(t.cases[0]!.agent.after);
  classify(local, "native", t);
  assert.deepEqual(Object.keys(local.cases[0]!.after), expectedOrder);
  assert.deepEqual(Object.keys(t.cases[0]!.agent.after!), rawOrder);
});

test("does not include undeclared data in the shareable snapshots", () => {
  const result = classify(config, "native", trace(outcome({ ...after, debug: "private-irrelevant-value" })));
  assert.equal(result.exit_code, 0);
  assert.equal(JSON.stringify(result).includes("private-irrelevant-value"), false);
});

test("cannot satisfy an observation with an inherited property", () => {
  const inherited = Object.assign(Object.create({ note: null }), { total: 0, status: "Ready" }) as State;
  const result = classify(config, "native", trace(outcome(after, inherited)));
  assert.equal(result.exit_code, 2);
  assert.equal(result.cases[0]!.differences[0]!.key, "note");
  assert.equal(result.cases[0]!.differences[0]!.observed_present, false);
});

test("counts a configuration mismatch separately from after regressions on the other lane", () => {
  const wrongHuman = outcome(after, { ...before, total: 5 });
  const wrongAgent = outcome({ ...after, status: "Waiting" });
  const result = classify(config, "fixture", trace(wrongHuman, wrongAgent));
  assert.equal(result.exit_code, 2);
  assert.deepEqual(result.cases[0]!.differences.map(diff => diff.kind), ["before", "after"]);
});

test("refuses a reordered multi-case trace instead of matching rows by index incorrectly", () => {
  const local = structuredClone(config);
  local.cases.push({ ...local.cases[0]!, name: "other-action" });
  const original = trace().cases[0]!;
  const result = classify(local, "native", { ...trace(), cases: [{ ...original, name: "other-action" }, original] });
  assert.deepEqual(result.counts, { passed: 0, regressions: 0, errors: 1 });
  assert.deepEqual(result.cases, []);
});

test("HTML and Markdown reports render non-ASCII observations without corruption", () => withReportDir(dir => {
  const report = classify(config, "native", trace(outcome(), outcome({ ...after, status: "Товар добавлен 🛒" })));
  writeReports(dir, report);
  for (const name of ["report.json", "report.md", "report.html"]) {
    assert.ok(readFileSync(join(dir, name), "utf8").includes("Товар добавлен 🛒"));
  }
}));

test("a directory named like a screenshot is not embedded as an image", () => withReportDir(dir => {
  mkdirSync(join(dir, "add-to-cart-human.png"));
  writeReports(dir, classify(config, "native", trace()));
  const html = readFileSync(join(dir, "report.html"), "utf8");
  assert.ok(!html.includes("add-to-cart-human.png"));
}));

test("untrusted diagnostic newlines and Markdown headings stay within one entry", () => withReportDir(dir => {
  const t = trace();
  t.browser_error = "Disconnected\n# misleading heading\n![untrusted](file:/example)";
  writeReports(dir, classify(config, "native", t));
  const md = readFileSync(join(dir, "report.md"), "utf8");
  assert.equal(md.split("\n").filter(line => line.startsWith("#")).length, 1);
  assert.ok(!md.includes("![untrusted]("));
  assert.ok(md.includes("Disconnected"));
}));

test("does not overwrite an existing report file", () => withReportDir(dir => {
  const path = join(dir, "report.json");
  writeFileSync(path, "existing");
  assert.throws(() => writeReports(dir, classify(config, "native", trace())), { code: "EEXIST" });
  assert.equal(readFileSync(path, "utf8"), "existing");
}));

test("outputs contain no timestamps or absolute output paths", () => withReportDir(first => withReportDir(second => {
  const report = classify(config, "fixture", trace());
  writeReports(first, report);
  writeReports(second, report);
  for (const name of ["report.json", "report.md", "report.html"]) {
    const a = readFileSync(join(first, name), "utf8");
    assert.equal(a, readFileSync(join(second, name), "utf8"));
    assert.ok(!a.includes(first));
    assert.ok(a.endsWith("\n"));
  }
})));

test("rejects filenames derived from non-slug case names even when directly supplied", () => withReportDir(dir => {
  const local = structuredClone(config);
  local.cases[0]!.name = "nested/do-not-link";
  const t = trace();
  t.cases[0]!.name = "nested/do-not-link";
  mkdirSync(join(dir, "nested"));
  writeFileSync(join(dir, "nested/do-not-link-agent.png"), "");
  writeReports(dir, classify(local, "native", t));
  const html = readFileSync(join(dir, "report.html"), "utf8");
  assert.ok(html.includes("nested/do-not-link"));
  assert.ok(!html.includes("do-not-link-agent.png"));
}));


test("screenshot-free report omits even existing safe-named image links", () => withReportDir(dir => {
  const report = classify(config, "native", trace(), { omitScreenshots: true });
  writeFileSync(join(dir, config.cases[0]!.name + "-human.png"), "synthetic");
  writeReports(dir, report);
  assert.equal(report.screenshots, "omitted");
  assert.equal(report.exit_code, 0);
  const html = readFileSync(join(dir, "report.html"), "utf8");
  const markdown = readFileSync(join(dir, "report.md"), "utf8");
  assert.match(html, /Screenshots omitted by request/);
  assert.doesNotMatch(html, /<img\b|\.png/);
  assert.match(markdown, /Screenshots omitted by request/);
  assert.doesNotMatch(markdown, /\.png/);
}));
