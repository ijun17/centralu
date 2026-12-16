import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DECLARATIONS_ROOT = 'packages/agent-host/src'

const DECLARED = /\bdeclare\(\s*'([\w.]+)'/g

export function declaredRpcMethods(root = fileURLToPath(new URL('..', import.meta.url))) {
  const dir = join(root, DECLARATIONS_ROOT)
  const methods = new Set()
  for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue
    for (const m of readFileSync(join(dir, file), 'utf8').matchAll(DECLARED)) methods.add(m[1])
  }
  return methods
}
