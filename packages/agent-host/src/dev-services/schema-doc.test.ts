import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readSchema, renderSchemaDoc } from './schema-doc.js'

describe('the store schema document', () => {
  it('docs/generated/schema.md is what the migrations produce (run `pnpm docs:schema` after changing the schema)', () => {
    expect(readFileSync(fileURLToPath(new URL('../../../../docs/generated/schema.md', import.meta.url)), 'utf8')).toBe(renderSchemaDoc(readSchema()))
  })
})
