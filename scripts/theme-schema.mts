import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { themeFileJsonSchema } from '../packages/protocol/src/theme.js'

const out = fileURLToPath(new URL('../docs/theme.schema.json', import.meta.url))
writeFileSync(out, `${JSON.stringify(themeFileJsonSchema(), null, 2)}\n`)
console.log(`wrote ${out}`)
