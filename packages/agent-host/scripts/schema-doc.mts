import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderSchemaDoc } from '../src/dev-services/schema-doc.js'

const out = fileURLToPath(new URL('../../../docs/generated/schema.md', import.meta.url))
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, renderSchemaDoc())
console.log(`wrote ${out}`)
