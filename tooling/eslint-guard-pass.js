import tseslint from 'typescript-eslint'
import { IGNORES } from './eslint-ignores.js'
import testDataDir from './eslint-test-data-dir.js'
import testTimeLimits from './eslint-test-time-limits.js'
import { guardConfigs } from './eslint-guards.js'

const TEST_FILES = ['**/*.test.{ts,tsx}', '**/*test-helpers.ts', 'e2e/**/*']

export const guardPass = [
  { ignores: IGNORES },
  { files: ['**/*.{ts,tsx,mts,cts}'], languageOptions: { parser: tseslint.parser } },
  { linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'off' } },
  { files: TEST_FILES, plugins: { 'test-env': testDataDir }, rules: { 'test-env/data-dir': 'error' } },
  { files: ['packages/**/*.test.{ts,tsx}', 'tooling/**/*.test.ts'], plugins: { 'test-limits': testTimeLimits }, rules: { 'test-limits/scaled-by-slow': 'error' } },
  ...guardConfigs,
]

export default guardPass
