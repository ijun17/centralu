import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const e2e = new URL('../e2e/', import.meta.url)
const WEBKIT_USE = "test.use({ browserName: 'webkit' })"

function statements(source: string): string[] {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*import\s[\s\S]*?\sfrom\s+['"][^'"]+['"];?\s*$/gm, '')
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, '').trim())
    .filter((line) => line.length > 0)
}

const twins = readdirSync(e2e).filter((name) => name.endsWith('-webkit.spec.ts'))

describe('e2e WebKit twins repeat their base spec and add nothing', () => {
  it('there are twins to check', () => {
    expect(twins.length).toBeGreaterThan(0)
  })

  for (const twin of twins) {
    it(twin, () => {
      const base = twin.replace(/-webkit\.spec\.ts$/, '.spec.ts')
      expect(existsSync(new URL(base, e2e)), `${twin} has no base spec ${base}`).toBe(true)
      const own = statements(readFileSync(new URL(twin, e2e), 'utf8'))
      expect(own, `${twin} should pick WebKit with ${WEBKIT_USE}`).toContain(WEBKIT_USE)
      const inBase = new Set(statements(readFileSync(new URL(base, e2e), 'utf8')))
      const extra = own.filter((line) => line !== WEBKIT_USE && !inBase.has(line))
      expect(extra, `${twin} runs something ${base} does not, which no CI job would run`).toEqual([])
    })
  }
})
