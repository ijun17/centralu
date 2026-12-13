import { ESLint } from 'eslint'
import tseslint from 'typescript-eslint'
import { fileURLToPath } from 'node:url'
import { guardOptions } from './lint-allowlist.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

export const virtualFileLinter = () => new ESLint({ cwd: ROOT, overrideConfig: tseslint.configs.disableTypeChecked })

export const guardLinter = () => new ESLint(guardOptions(ROOT))
