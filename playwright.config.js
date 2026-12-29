import { defineConfig } from '@playwright/test'

// Two front-end e2e surfaces, each with its own server:
//   components — Vite dev server serving the component playground (web/index.html)
//   app        — static server serving the built UI (html/ + html/dist/app.js),
//                its API mocked per test
//   live       — the real server and API over a throwaway JSON store
//                (web/e2e/live/server.js); mocks only for what it can't produce
const coverage = Boolean(process.env.NT_COVERAGE)

export default defineConfig({
  testDir: './web/e2e',
  globalSetup: coverage ? './web/e2e/coverage-setup.js' : undefined,
  globalTeardown: coverage ? './web/e2e/coverage-teardown.js' : undefined,
  webServer: [
    {
      command: 'npx vite --port 5174 --strictPort',
      port: 5174,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: 'node web/e2e/serve-html.js 5175',
      port: 5175,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: 'node web/e2e/live/server.js 5176',
      url: 'http://127.0.0.1:5176/api/setup',
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
  projects: [
    {
      name: 'components',
      testMatch: /dsn-status\.spec\.js/,
      use: { baseURL: 'http://localhost:5174' },
    },
    {
      name: 'app',
      testMatch: /app\.[^/]*\.spec\.js/,
      use: { baseURL: 'http://localhost:5175' },
    },
    {
      name: 'live',
      testMatch: /live\/[^/]*\.spec\.js/,
      use: { baseURL: 'http://127.0.0.1:5176' },
    },
    {
      name: 'configurator',
      testMatch: /configure\.spec\.js/,
      use: { baseURL: 'http://localhost:5175' },
    },
  ],
})
