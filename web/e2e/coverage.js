import { test as base, expect } from '@playwright/test'
import MCR from 'monocart-coverage-reports'

export const coverageOptions = {
  name: 'NicTool web UI, e2e',
  outputDir: './coverage/e2e',
  entryFilter: (entry) => entry.url.includes('/dist/'),
  sourceFilter: (sourcePath) => sourcePath.startsWith('web/src/'),
  reports: ['v8', 'console-details', 'lcovonly'],
}

/** The app specs' `test`: with NT_COVERAGE set, each records the JavaScript Chromium ran. */
export const test = base.extend({
  coverage: [
    async ({ page }, use) => {
      if (!process.env.NT_COVERAGE) return use()
      await page.coverage.startJSCoverage({ resetOnNavigation: false })
      await use()
      await MCR(coverageOptions).add(await page.coverage.stopJSCoverage())
    },
    { auto: true },
  ],
})

export { expect }
