#!/usr/bin/env node
import { constants } from 'node:fs';
import { mkdir, realpath, open } from 'node:fs/promises';
import { join } from 'node:path';
import { parseConfig } from './config.js';
import { runBrowser } from './browser.js';
import { classify, writeReports } from './report.js';
import type { Adapter, Trace } from './types.js';

const VERSION = '0.2.0';
const HELP = [
  'agent-mirror ' + VERSION,
  'Usage: agent-mirror SCENARIO.json [--out NEW_DIR] [--adapter native|fixture] [--screenshots omit]',
  '',
  'Default: native WebMCP; fixture uses an explicit test-only adapter.',
  '--screenshots omit skips all lane PNG capture; declared observations are still recorded.',
  'The report directory defaults to ./agent-mirror-report and must not exist.',
  'Exit codes: 0 parity, 1 regression, 2 configuration or browser error.',
].join('\n');

async function readScenario(path: string): Promise<unknown> {
  const MAX_BYTES = 256 * 1024;
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_BYTES) throw new Error('scenario must be a regular file of at most 256 KiB');
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > MAX_BYTES) throw new Error('scenario exceeds 256 KiB');
    return JSON.parse(buffer.subarray(0, length).toString('utf8'));
  } finally { await handle.close(); }
}

async function cli(argv: string[]): Promise<number> {
  const [input, ...options] = argv;
  if (input === '--help' || input === '-h') { console.log(HELP); return 0; }
  if (input === '--version' || input === '-V') { console.log(VERSION); return 0; }
  if (!input) throw new Error(HELP);
  let out = 'agent-mirror-report';
  let adapter: Adapter = 'native';
  let omitScreenshots = false;
  const seen = new Set<string>();
  for (let i = 0; i < options.length; i += 2) {
    const [flag, value] = [options[i], options[i + 1]];
    if (!value || value.startsWith('--') || seen.has(flag)) throw new Error('missing value or duplicate option: ' + flag);
    seen.add(flag);
    if (flag === '--out') out = value;
    else if (flag === '--adapter' && (value === 'native' || value === 'fixture')) adapter = value;
    else if (flag === '--screenshots' && value === 'omit') omitScreenshots = true;
    else throw new Error('unknown option or value: ' + flag);
  }
  const config = parseConfig(await readScenario(input));
  await mkdir(out);
  out = await realpath(out);
  let trace: Trace;
  try {
    trace = await runBrowser(config, adapter, out, { omitScreenshots });
  } catch {
    trace = { browser: null, browser_error: 'Browser runner could not complete. Check Chromium installation and the scenario server.', cases: [] };
  }
  const report = classify(config, adapter, trace, { omitScreenshots });
  await writeReports(out, report);
  const { passed, regressions, errors } = report.counts;
  console.log('Agent Mirror [' + adapter + ']: ' + passed + ' passed, ' + regressions + ' regressions, ' + errors + ' errors');
  console.log('Report: ' + join(out, 'report.html'));
  if (trace.browser_error) console.error(trace.browser_error);
  return report.exit_code;
}

try {
  process.exitCode = await cli(process.argv.slice(2));
} catch (error) {
  console.error('agent-mirror: ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 2;
}

