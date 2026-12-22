import { spawnSync } from 'node:child_process';
const result = spawnSync(process.execPath, ['--test', 'dist/tests/browser.test.js'], {
  stdio: 'inherit',
  env: { ...process.env, AGENT_MIRROR_ADAPTER: 'fixture' },
});
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 2;

