import { describe, expect, it } from 'vitest'
import { RESIDENT_BUDGET_CHARS, residentCost } from '../sessions/tool-cost.js'
import { ROLE_NAMES } from './roles.js'
import { runTool, servedTools } from './runner.js'
import { ASSISTANT, PARENT, contextFor, ops, world, type Calls } from './tools.test-helpers.js'

/** What each role is served, what it costs, and the one door every call comes in by (docs/agent-host/tool-profiles.md "Roles") */

describe('the tools a role is served', () => {
  it('gives every session mail, sessions and app, and the Assistant the centralu tool too', () => {
    expect(servedTools('session').map((t) => t.name)).toEqual(['mail', 'sessions', 'app'])
    expect(servedTools('assistant').map((t) => t.name)).toEqual(['mail', 'sessions', 'app', 'centralu'])
  })

  it('serves no $schema line and lists help among the actions', () => {
    for (const t of servedTools('assistant')) {
      expect(JSON.stringify(t.inputSchema)).not.toContain('$schema')
      if (t.name !== 'centralu') expect(JSON.stringify(t.inputSchema)).toContain('"help"')
    }
  })

  it.each(ROLE_NAMES)('keeps the %s’s generated tools and prompt within its budget', (role) => {
    const c = residentCost(role)
    expect(c.definitionChars + c.promptChars).toBeLessThanOrEqual(RESIDENT_BUDGET_CHARS[role])
  })
})

describe('a call', () => {
  const call = (from: string, name: string, input: Record<string, unknown>) => {
    const calls: Calls = []
    return runTool(contextFor(from, world(), ops({ compactSelf: async () => ({ text: 'Compacting when this turn ends.' }) }, calls)), name, input).then((r) => ({ ...r, calls }))
  }

  it('refuses a tool the role is not served, naming the ones it has', async () => {
    const r = await call(PARENT, 'centralu', { action: 'update_centralu', args: {} })
    expect(r).toMatchObject({ isError: true, text: 'No tool "centralu" in Centralu. The tools you have: mail, sessions, app.' })
    expect(r.calls).toEqual([])
  })

  it('refuses an old tool’s name the same way: old names simply fail', async () => {
    expect((await call(ASSISTANT, 'read_session', {})).isError).toBe(true)
  })

  it('takes args as JSON text and as an object alike', async () => {
    const asText = await call(PARENT, 'sessions', { action: 'compact', args: '{"focus":"the review"}' })
    const asObject = await call(PARENT, 'sessions', { action: 'compact', args: { focus: 'the review' } })
    expect(asText.calls).toEqual(asObject.calls)
    expect(asText.calls).toHaveLength(1)
  })

  it('answers an unknown action with the actions there are and the nearest one', async () => {
    const r = await call(PARENT, 'sessions', { action: 'reed', args: {} })
    expect(r).toMatchObject({ isError: true })
    expect(r.text).toContain('The actions you have: find, read, start, stop, archive, compact, help.\nYou may mean read {')
    expect(r.calls).toEqual([])
  })

  it('answers wrong arguments with the action’s usage, and runs nothing', async () => {
    const r = await call(PARENT, 'sessions', { action: 'read', args: { session: 'x' } })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('It takes: read {sessionId, turns?, before?, around?, from?, offset?, full?}')
    expect(r.text).toContain('Example: sessions(action="read", args={sessionId: "9b3e10f2"})')
    expect(r.calls).toEqual([])
  })

  it('drops an optional field sent as null instead of refusing the call', async () => {
    const r = await call(PARENT, 'sessions', { action: 'compact', args: { focus: 'the review', then: null } })
    expect(r.isError).toBeFalsy()
    expect(r.calls[0]?.args).toEqual(['the review', undefined])
  })
})
