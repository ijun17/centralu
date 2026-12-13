import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderMethodRightsDoc } from '../src/rpc/method-rights-doc.js'

const out = fileURLToPath(new URL('../../../docs/generated/method-rights.md', import.meta.url))
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, renderMethodRightsDoc())
console.log(`wrote ${out}`)
