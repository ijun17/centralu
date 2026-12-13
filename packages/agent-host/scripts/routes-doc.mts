import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROUTES } from '../src/rpc.js'
import { renderRoutesDoc } from '../src/rpc/routes-doc.js'

const out = fileURLToPath(new URL('../../../docs/generated/routes.md', import.meta.url))
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, renderRoutesDoc(ROUTES))
console.log(`wrote ${out}`)
