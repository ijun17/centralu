import type { SessionInfo } from '@cc/protocol'
import type { SessionHandle } from '../adapters/contract.js'
import ts from 'typescript'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { SessionTable, toolsWorking, type SessionCore } from './session-core.js'

type Same<A, B> = (<V>() => V extends A ? 1 : 2) extends <V>() => V extends B ? 1 : 2 ? true : false
type WritableKeys<T> = { [K in keyof T]-?: Same<Pick<T, K>, { -readonly [P in K]: T[P] }> extends true ? K : never }[keyof T]

const MOST_MEMBERS = 15

const [SOURCE = ''] = Object.values(import.meta.glob<string>('./session-core.ts', { query: '?raw', import: 'default', eager: true }))

function coreMembers(source: string): string[] {
  const file = ts.createSourceFile('session-core.ts', source, ts.ScriptTarget.Latest, true)
  const core = file.statements.find((s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === 'SessionCore')
  if (!core || !ts.isTypeLiteralNode(core.type)) throw new Error('SessionCore is not a type literal in session-core.ts')
  return core.type.members.map((m) => m.name?.getText(file) ?? '?')
}

describe('SessionCore', () => {
  it(`gives at most ${MOST_MEMBERS} members: the sessions, their record, the adapters and handles`, () => {
    const members = coreMembers(SOURCE)
    const given: (keyof SessionCore)[] = ['meta', 'putSession', 'writeSession', 'saveIfChanged', 'dropSession', 'orderSessions', 'store', 'adapters', 'handles', 'putHandle', 'dropHandle', 'emit']
    expect(members).toEqual(expect.arrayContaining(given))
    expect(members.length).toBeLessThanOrEqual(MOST_MEMBERS)
  })

  it('counts every member a wider core would declare', () => {
    const wider = `export type SessionCore = {\n${Array.from({ length: MOST_MEMBERS + 1 }, (_, i) => `  m${i}: number`).join('\n')}\n}`
    expect(coreMembers(wider).length).toBeGreaterThan(MOST_MEMBERS)
  })
})

it('names each tool with a turn running once, and none whose sessions all rest', () => {
  const rows = [['claude', 'working'], ['claude', 'working'], ['codex', 'idle'], ['antigravity', 'waiting_approval'], ['grok', 'error']] as const
  const meta = new Map(rows.map(([tool, state], i) => [String(i), { tool, state } as SessionInfo]))
  expect(toolsWorking({ meta })).toEqual(['claude'])
})

function moduleWrites(core: Pick<SessionCore, 'meta' | 'writeSession'>, sessionId: string): void {
  const m = core.meta.get(sessionId)
  if (!m) return
  expectTypeOf<WritableKeys<typeof m>>().toEqualTypeOf<never>()
  expectTypeOf(core.meta).not.toHaveProperty('set')
  core.writeSession(m, { name: 'renamed' })
}

describe('the core\'s rows (SessionTable)', () => {
  const row = (id: string, over: Partial<SessionInfo> = {}) => ({ id, name: id, kind: 'worker', ...over }) as SessionInfo
  const two = () => {
    const table = new SessionTable()
    table.putSession(row('a', { agentVersion: '1' }))
    table.putSession(row('b', { agentVersion: '2', kind: 'assistant' }))
    return table
  }

  it('changes a field on the row every module holds, never a copy', () => {
    const table = two()
    const held = table.meta.get('a')!
    moduleWrites(table, 'a')
    expect(held.name).toBe('renamed')
    expect(table.meta.get('a')).toBe(held)
  })

  it('saves a row once after a change of value, and again when the save failed', () => {
    const table = two()
    const a = table.sessionOf('a')
    const save = vi.fn()
    const saved = (fields: Partial<SessionInfo>) => {
      save.mockClear()
      table.writeSession(a, fields)
      table.saveIfChanged(a, save)
      table.saveIfChanged(a, save)
      return save.mock.calls.length
    }
    expect(saved({})).toBe(1)
    expect(saved({ name: 'a', agentVersion: '1' })).toBe(0)
    expect(saved({ name: 'renamed' })).toBe(1)

    table.writeSession(a, { name: 'again' })
    save.mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    expect(() => table.saveIfChanged(a, save)).toThrow('disk full')
    expect(saved({})).toBe(1)
  })

  it('takes a row in, lets one go, and keeps the sidebar order', () => {
    const table = two()
    table.putSession(row('c'))
    table.orderSessions(['c', 'b', 'a'])
    expect([...table.meta.keys()]).toEqual(['c', 'b', 'a'])
    table.dropSession('b')
    expect([...table.meta.keys()]).toEqual(['c', 'a'])
  })

  it('lists a session live while it has a process, with the version that process runs, and names the Assistant', () => {
    const table = two()
    table.putHandle('a', {} as SessionHandle)
    expect(table.listSessions().map(({ id, live, agentVersion }) => ({ id, live, agentVersion }))).toEqual([
      { id: 'a', live: true, agentVersion: '1' },
      { id: 'b', live: false, agentVersion: null },
    ])
    expect(table.sessionInfo('a')).toBe(table.meta.get('a'))
    expect(table.assistantId()).toBe('b')
  })

  it('names the newest Assistant while two stand, whichever came in first, and never a project assistant', () => {
    const table = new SessionTable()
    table.putSession(row('new', { kind: 'assistant', projectId: null, createdAt: 20 }))
    table.putSession(row('old', { kind: 'orchestrator', projectId: null, createdAt: 10 }))
    table.putSession(row('proj', { kind: 'assistant', projectId: 'p1', createdAt: 30 }))
    expect(table.assistantId()).toBe('new')
    table.putSession(row('newer', { kind: 'assistant', projectId: null, createdAt: 40 }))
    expect(table.assistantId()).toBe('newer')
  })
})
