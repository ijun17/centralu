import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'
import { readFileSync, statSync } from 'node:fs'
import { aliases } from './tooling/aliases.js'
import { MINIAPP_RUNTIME } from './tooling/modules.js'
import { defaultLimit, SLOW } from './tooling/test-timing.js'

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url))

const EXCLUDE = ['**/node_modules/**', 'spike/**', 'e2e/**']
const APP_RUNTIME = MINIAPP_RUNTIME.map((folder) => `${folder}**/*.test.ts`)

function listedTests(text: string): string[] {
  const files = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  for (const f of files) {
    if (f.includes('\\') || f.startsWith('./') || statSync(r(`./${f}`), { throwIfNoEntry: false })?.isFile() !== true) throw new Error(`CC_TEST_FILES: '${f}' is not a test file's repository path`)
  }
  return files
}
const LISTED = process.env.CC_TEST_FILES ? listedTests(readFileSync(process.env.CC_TEST_FILES, 'utf8')) : null
delete process.env.CC_TEST_FILES
const listed = (inAppRuntime: boolean) => (LISTED ?? []).filter((f) => MINIAPP_RUNTIME.some((folder) => f.startsWith(folder)) === inAppRuntime)

export default defineConfig({
  resolve: {
    alias: aliases(),
  },
  test: {
    setupFiles: [r('./tooling/vitest-data-dir.ts'), r('./tooling/vitest-stall-setup.ts')],
    css: { include: [/\.css\?raw$/] },
    globalSetup: [r('./tooling/vitest-tmp-root.ts')],
    unstubEnvs: true,
    testTimeout: defaultLimit(5_000, process.platform, process.env.CI),
    hookTimeout: 10_000 * SLOW,
    exclude: EXCLUDE,
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: LISTED ? listed(false) : ['packages/**/*.test.{ts,tsx}', 'apps/web/src/**/*.test.{ts,tsx}', 'tooling/**/*.test.ts'], exclude: [...EXCLUDE, ...APP_RUNTIME] },
      },
      {
        extends: true,
        test: { name: 'app-runtime', include: LISTED ? listed(true) : APP_RUNTIME, testTimeout: 30_000 * SLOW },
      },
    ],
  },
})
