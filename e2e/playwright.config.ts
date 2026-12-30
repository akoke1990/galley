import { defineConfig } from '@playwright/test'; import { API, ENV, PORT, SANDBOX, SLOT, WEB } from './env.js';
const env = { ...(process.env as Record<string, string>), ...ENV };
export default defineConfig({
  testDir: 'tests', timeout: 60_000, expect: { timeout: 12_000 }, workers: 3, retries: 0, forbidOnly: true, outputDir: SLOT ? `results/${SLOT}` : 'results',
  reporter: [['list'], ['json', { outputFile: SLOT ? `results-${SLOT}.json` : 'results.json' }]],
  use: { baseURL: WEB, viewport: { width: 1440, height: 950 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  // These two change settings for the whole company, such as requiring work accounts or publishing a mandatory module, so each runs with nothing beside it.
  projects: [
    { name: 'app', testIgnore: ['admin.spec.ts', 'lifecycle.spec.ts'] },
    { name: 'admin', testMatch: 'admin.spec.ts', dependencies: ['app'], workers: 1 },
    { name: 'lifecycle', testMatch: 'lifecycle.spec.ts', dependencies: ['admin'], workers: 1 },
  ],
  webServer: [
    { command: 'npx tsx src/sandbox/main.ts', cwd: '../packages/connectors', url: `${SANDBOX}/_state/braze`, env, reuseExistingServer: false },
    { command: 'npx tsx ../../e2e/prepare.ts && npx tsx src/main.ts', cwd: '../apps/api', url: `${API}/health`, env, timeout: 90_000, reuseExistingServer: false },
    { command: `npx next start -p ${PORT.web} -H 127.0.0.1`, cwd: '../apps/web', url: `${WEB}/login`, env, reuseExistingServer: false },
  ],
});
