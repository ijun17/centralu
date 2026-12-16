import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

type Pin = { sha: string; version: string }

const workflows = new URL('../.github/workflows/', import.meta.url)
const actions = new URL('../.github/actions/', import.meta.url)
const isPin = (p: unknown): p is Pin =>
  typeof p === 'object' && p !== null && 'sha' in p && 'version' in p && typeof p.sha === 'string' && /^[0-9a-f]{40}$/.test(p.sha) && typeof p.version === 'string' && p.version !== ''
const table: unknown = JSON.parse(readFileSync(new URL('./action-pins.json', import.meta.url), 'utf8'))
const PINS: Record<string, Pin> = Object.fromEntries(
  Object.entries(typeof table === 'object' && table !== null ? table : {}).map(([action, pin]: [string, unknown]) => {
    if (!isPin(pin)) throw new Error(`tooling/action-pins.json: ${action} needs a 40-hex sha and a version`)
    return [action, pin]
  }),
)

const sources = [
  ...readdirSync(workflows)
    .filter((file) => /\.ya?ml$/.test(file))
    .map((name) => ({ name, source: readFileSync(new URL(name, workflows), 'utf8') })),
  ...readdirSync(actions).map((name) => ({ name: `the composite action ${name}`, source: readFileSync(new URL(`${name}/action.yml`, actions), 'utf8') })),
]
const referencesOf = (source: string) => [...source.matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)/gm)].map((m) => m[1] ?? '')

describe('workflow dependencies are immutable', () => {
  for (const { name, source } of sources) {
    it(`${name} pins every remote Action to the full commit SHA tooling/action-pins.json names with its version`, () => {
      const references = referencesOf(source)
      expect(references.length).toBeGreaterThan(0)
      for (const reference of references) {
        const local = /^\.\/(\.github\/actions\/[\w-]+)$/.exec(reference)
        if (local) {
          expect(existsSync(new URL(`../${local[1]}/action.yml`, import.meta.url)), `${name}: ${reference}`).toBe(true)
          continue
        }
        const remote = /^([\w.-]+\/[\w./-]+)@([0-9a-f]{40})$/.exec(reference)
        expect(remote, `${name}: ${reference}`).not.toBeNull()
        expect(PINS[remote?.[1] ?? '']?.sha, `${name}: ${reference} is not the SHA tooling/action-pins.json names`).toBe(remote?.[2])
      }
    })
  }

  it('tooling/action-pins.json names only Actions a workflow uses', () => {
    const used = new Set(sources.flatMap(({ source }) => referencesOf(source)).map((r) => r.split('@')[0]))
    expect(Object.keys(PINS).filter((action) => !used.has(action))).toEqual([])
  })
})
