import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { fixture, spec } from './store.js';

const options = process.argv.slice(2);
const mode = options.includes('--rollback') ? 'rollback' : options.includes('--fixed') ? 'pass' : 'stale';
const adapter = options.includes('--fixture') ? 'fixture' : 'native';
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const work = await mkdtemp(join(tmpdir(), 'agent-mirror-demo-'));
const outIndex = options.indexOf('--out');
const target = outIndex === -1 ? undefined : options[outIndex + 1];
if (outIndex !== -1 && (!target || target.startsWith('--'))) {
  throw new Error('Usage: npm run demo -- [--fixed|--rollback] [--stable] [--fixture] [--out NEW_DIR]');
}
const out = target ? (isAbsolute(target) ? target : resolve(target)) : join(work, 'report');
const fixtureServer = await fixture();
try {
  const file = join(work, 'scenario.json');
  const scenario = spec(fixtureServer.url + '/?mode=' + mode);
  if (mode === 'rollback' || options.includes('--stable')) scenario.cases[0]!.after_stable_ms = 500;
  await writeFile(file, JSON.stringify(scenario));
  console.log('Demo: ' + mode + '; adapter: ' + adapter +
    '; expected exit code ' + (mode === 'pass' ? 0 : 1));
  const child = spawn(process.execPath, [cli, file, '--out', out, '--adapter', adapter], {
    cwd: dirname(dirname(dirname(cli))),
    stdio: 'inherit',
  });
  const [code] = await once(child, 'exit') as [number | null, NodeJS.Signals | null];
  console.log('Look for report: ' + join(out, 'report.html'));
  process.exitCode = code ?? 2;
} finally {
  await fixtureServer.close();
}
