import { describe, expect, it } from 'vitest'
import { ROLES } from './roles.js'

/** `changes` (sessions model, #2749): each row of the condition table, read straight from the role table */
describe('who changes whose model and effort (owner 2026-12-11)', () => {
  // me started child, child started grandchild, grandchild started great; other was started by the person
  const startedBy: Record<string, string | null> = { me: null, child: 'me', grandchild: 'child', great: 'grandchild', other: null, loop: 'loop' }
  const starterOf = (id: string) => startedBy[id] ?? null
  const target = (id: string) => ({ id, isAssistant: false, startedBy: startedBy[id] ?? null })
  const me = { id: 'me', projectId: 'p1' }

  it.each([
    ['child', true],
    ['grandchild', true],
    ['great', false],
    ['other', false],
    ['me', false],
  ])('a session: %s → %s', (id, allowed) => {
    expect(ROLES.session.changes(me, target(id), starterOf)).toBe(allowed)
  })

  it('a session never changes itself, even where its own row names it its starter', () => {
    const self = { id: 'loop', projectId: 'p1' }
    expect(ROLES.session.changes(self, target('loop'), starterOf)).toBe(false)
  })

  it.each([
    ['great', true],
    ['other', true],
    ['me', false],
  ])('the Assistant: %s → %s', (id, allowed) => {
    expect(ROLES.assistant.changes(me, target(id), starterOf)).toBe(allowed)
  })
})
