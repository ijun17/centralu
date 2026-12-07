import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import type { SessionCore } from './session-core.js'

/** The most members the core gives the modules it wires: a new one is a change of what the core is (session-core.ts) */
const MOST_MEMBERS = 15

/** session-core.ts as written, read by the build that runs the test */
const [SOURCE = ''] = Object.values(import.meta.glob<string>('./session-core.ts', { query: '?raw', import: 'default', eager: true }))

/** The members `SessionCore` declares, read from its source */
function coreMembers(source: string): string[] {
  const file = ts.createSourceFile('session-core.ts', source, ts.ScriptTarget.Latest, true)
  const core = file.statements.find((s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === 'SessionCore')
  if (!core || !ts.isTypeLiteralNode(core.type)) throw new Error('SessionCore is not a type literal in session-core.ts')
  return core.type.members.map((m) => m.name?.getText(file) ?? '?')
}

describe('SessionCore', () => {
  it(`gives at most ${MOST_MEMBERS} members: the sessions, their record, the adapters and handles, the events`, () => {
    const members = coreMembers(SOURCE)
    const given: (keyof SessionCore)[] = ['meta', 'store', 'adapters', 'handles', 'emit', 'onEvent']
    expect(members).toEqual(expect.arrayContaining(given))
    expect(members.length).toBeLessThanOrEqual(MOST_MEMBERS)
  })

  it('counts every member a wider core would declare', () => {
    const wider = `export type SessionCore = {\n${Array.from({ length: MOST_MEMBERS + 1 }, (_, i) => `  m${i}: number`).join('\n')}\n}`
    expect(coreMembers(wider).length).toBeGreaterThan(MOST_MEMBERS)
  })
})
