import type { SessionInfo } from '@cc/protocol'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { rowWrites, type SessionCore } from './session-core.js'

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
    const given: (keyof SessionCore)[] = ['meta', 'putSession', 'writeSession', 'dropSession', 'orderSessions', 'store', 'adapters', 'handles', 'emit', 'onEvent']
    expect(members).toEqual(expect.arrayContaining(given))
    expect(members.length).toBeLessThanOrEqual(MOST_MEMBERS)
  })

  it('counts every member a wider core would declare', () => {
    const wider = `export type SessionCore = {\n${Array.from({ length: MOST_MEMBERS + 1 }, (_, i) => `  m${i}: number`).join('\n')}\n}`
    expect(coreMembers(wider).length).toBeGreaterThan(MOST_MEMBERS)
  })
})

/** A module's place: what it is given of the core's rows, which the build refuses to write any other way */
function moduleWrites(core: Pick<SessionCore, 'meta' | 'writeSession'>, sessionId: string): void {
  const m = core.meta.get(sessionId)
  if (!m) return
  // @ts-expect-error a module does not assign a row's field: SessionCore.writeSession does
  m.name = 'renamed'
  // @ts-expect-error nor puts a row in the core's map
  core.meta.set(sessionId, m)
  core.writeSession(m, { name: 'renamed' })
}

describe('the core\'s rows', () => {
  const row = (id: string) => ({ id, name: id }) as SessionInfo
  const two = () => {
    const meta = new Map([['a', row('a')], ['b', row('b')]])
    return { meta, core: { meta, ...rowWrites(meta) } }
  }

  it('changes a field on the row every module holds, never a copy', () => {
    const { meta, core } = two()
    const held = meta.get('a')!
    moduleWrites(core, 'a')
    expect(held.name).toBe('renamed')
    expect(meta.get('a')).toBe(held)
  })

  it('takes a row in, lets one go, and keeps the sidebar order', () => {
    const { meta, core } = two()
    core.putSession(row('c'))
    core.orderSessions(['c', 'b', 'a'])
    expect([...meta.keys()]).toEqual(['c', 'b', 'a'])
    core.dropSession('b')
    expect([...meta.keys()]).toEqual(['c', 'a'])
  })
})
