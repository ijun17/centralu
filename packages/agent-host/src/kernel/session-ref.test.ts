import { describe, expect, it } from 'vitest'
import { sessionLabel, resolve, shortId, unresolvedText, type SessionRow } from './session-ref.js'
import { ARCHIVED, ASSISTANT, CHILD, HEIR, OTHER, world } from '../tools/tools.test-helpers.js'

/** How a tool reads the session an argument names (docs/agent-host/tool-profiles.md "Naming a session") */

const all = () => true
const notAssistant = (s: SessionRow) => !s.isAssistant

describe('naming a session', () => {
  it('shows a session as its name and short id, and a short id reads back', () => {
    const w = world()
    expect(sessionLabel({ id: CHILD, name: 'fix tests' })).toBe('"fix tests" (c2000000)')
    // #2755: a joiner between two letters would make it pass for another session's name
    expect(sessionLabel({ id: CHILD, name: 'fix te\u00adsts' })).toBe('"fix te sts" (c2000000)')
    const r = resolve(w.dir, shortId(CHILD), all)
    expect(r.ok && r.session.id).toBe(CHILD)
  })

  it('reads a whole id, in any case', () => {
    const r = resolve(world().dir, CHILD.toUpperCase(), all)
    expect(r.ok && r.session.id).toBe(CHILD)
  })

  it('reads only the short id or the whole id as shown: a longer part of an id is answered with the sessions it may mean (design §4)', () => {
    const r = resolve(world().dir, CHILD.slice(0, 12), all)
    expect(r.ok).toBe(false)
    expect(!r.ok && r.why).toBe('name')
  })

  it('answers a name with the sessions of that name and resolves nothing, so a guess never reaches the wrong one', () => {
    const r = resolve(world().dir, 'fix tests', all)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.why).toBe('name')
    expect(r.candidates.map((s) => s.id).sort()).toEqual([CHILD, OTHER].sort())
    expect(unresolvedText(r)).toContain('a session is named by its id')
  })

  it('refuses a prefix two sessions share, listing both', () => {
    const w = world()
    const twin = { ...w.here[2]!, id: 'c2000000-0000-4000-8000-0000000000ff', name: 'twin' }
    const r = resolve({ ...w.dir, here: () => [...w.here, twin] }, 'c2000000', all)
    expect(!r.ok && r.why).toBe('ambiguous')
  })

  it('finds an archived session, with the session it was handed off to', () => {
    const r = resolve(world().dir, shortId(ARCHIVED), all)
    expect(r.ok && r.session.archived).toBe(true)
    expect(r.ok && r.heir?.id).toBe(HEIR)
  })

  it('answers a session out of the caller’s view as one nobody has: no name, no state', () => {
    const r = resolve(world().dir, shortId(ASSISTANT), notAssistant)
    expect(!r.ok && r.why).toBe('unknown')
    expect(!r.ok && unresolvedText(r)).not.toContain('Assistant')
    // Nor is it offered by name
    const named = resolve(world().dir, 'Assistant', notAssistant)
    expect(!named.ok && named.candidates).toEqual([])
  })

  it('tells another machine’s session from this machine’s by the machine prefix, the same short id on both', () => {
    const remote: SessionRow = { id: `lab.${CHILD}`, name: 'over there', project: 'p1', state: 'idle', machine: 'lab', isAssistant: false, startedBy: null }
    const w = world({ remote: [remote] })
    const here = resolve(w.dir, shortId(CHILD), all)
    const there = resolve(w.dir, `lab.${shortId(CHILD)}`, all)
    expect(here.ok && here.session.id).toBe(CHILD)
    expect(there.ok && there.session.id).toBe(`lab.${CHILD}`)
    expect(shortId(`lab.${CHILD}`)).toBe('lab.c2000000')
    expect(!resolve(w.dir, `elsewhere.${shortId(CHILD)}`, all).ok).toBe(true)
  })
})
