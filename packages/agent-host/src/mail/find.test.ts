import { describe, expect, it } from 'vitest'
import { entryOf, ranked, type FoundEntry } from './find.js'

const MACHINES = ['Desk', 'Laptop', 'Build box', null] as const
const PROJECTS = ['centralu', 'website', 'billing', 'infra', null] as const
const NAMES = ['PR review', 'Fix flaky launcher test', 'Release notes', 'Billing export', 'Refactor the mail store', 'Docs pass', 'Investigate slow start']

function directory(n: number): FoundEntry[] {
  return Array.from({ length: n }, (_, i) =>
    entryOf(
      { id: `01JD${String(i).padStart(22, '0')}`, name: `${NAMES[i % NAMES.length]} ${i}`, kind: i === 0 ? 'assistant' : 'worker', state: i % 3 === 0 ? 'working' : 'idle', askedBy: i % 4 === 0 ? 'p' : null, createdAt: 1_000 + i },
      {
        address: `session:hub-1a2b3c4d/${MACHINES[i % 4] ? `m${i % 4}.` : ''}01JD${String(i).padStart(22, '0')}`,
        project: PROJECTS[i % PROJECTS.length] ?? null,
        machine: MACHINES[i % MACHINES.length] ?? null,
      },
    ),
  )
}


describe('finding the recipient (#2067 item 3)', () => {
  it('ranks by the words: the name above the project, the machine and the role; every word must match', () => {
    const all = directory(40)
    const byName = ranked(all, 'review')
    expect(byName.every((e) => e.name.toLowerCase().includes('review'))).toBe(true)
    const mixed = ranked(all, 'billing')
    expect(mixed[0]!.name).toMatch(/^Billing export/)
    expect(ranked(all, 'review laptop').every((e) => e.machine === 'Laptop' && e.name.startsWith('PR review'))).toBe(true)
    expect(ranked(all, 'review nowhere')).toEqual([])
    const equal = ranked(all, 'docs')
    expect(equal.findIndex((e) => !e.busy)).toBeGreaterThan(equal.findLastIndex((e) => e.busy))
    expect(ranked(all, 'assistant').map((e) => e.role)).toEqual(['assistant'])
  })

  it('a session paused on its own background work is busy and says paused; one cut short says stopped, busy while its work runs (#2146 review, #2158)', () => {
    const base = { name: 'Paused one', kind: 'worker', state: 'idle', createdAt: 1 }
    const work = [{ id: 'a1', kind: 'agent', description: 'review', status: 'running' }] as never
    const at = { address: 'session:hub-1a2b3c4d/p', project: null, machine: null }
    expect(entryOf({ ...base, id: 'p', backgroundTasks: work }, at)).toMatchObject({ busy: true, state: 'paused' })
    expect(entryOf({ ...base, id: 'p', backgroundTasks: work, interruption: { reason: 'interrupted', at: 2 } }, at)).toMatchObject({ busy: true, state: 'stopped' })
    expect(entryOf({ ...base, id: 'p', interruption: { reason: 'interrupted', at: 2 } }, at)).toMatchObject({ busy: false, state: 'stopped' })
    expect(entryOf({ ...base, id: 'p', pendingQuestions: [{}] }, at)).toMatchObject({ busy: true, state: 'waiting' })
    const rest = entryOf({ ...base, id: 'r', createdAt: 9 }, { ...at, address: 'session:hub-1a2b3c4d/r' })
    expect(ranked([rest, entryOf({ ...base, id: 'p', backgroundTasks: work }, at)], 'paused').map((e) => e.address)).toEqual(['session:hub-1a2b3c4d/p', 'session:hub-1a2b3c4d/r'])
  })
})
