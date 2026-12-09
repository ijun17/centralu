/**
 * Writes docs/generated/routes.md: how each RPC method reaches a linked machine, read off `ROUTES` (src/rpc/routes-doc.ts).
 * Run after changing a method's route: `pnpm docs:routes`. A unit test fails while the committed file and the routes disagree.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROUTES } from '../src/rpc.js'
import { renderRoutesDoc } from '../src/rpc/routes-doc.js'

const out = fileURLToPath(new URL('../../../docs/generated/routes.md', import.meta.url))
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, renderRoutesDoc(ROUTES))
console.log(`wrote ${out}`)
