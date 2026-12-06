import { describe, expect, it } from 'vitest'
import { Grants, type GrantQuery } from './grants.js'

/**
 * The decision order every tool's approvals pass (`grants.ts`, session-core.md §2.7): which step wins when two would
 * answer, what `auto` answers per tool, and that the answer is given at once.
 */

const call = (q: Partial<GrantQuery> = {}): GrantQuery => ({ auto: false, alwaysAllowKey: '', ...q })

describe('the decision order (core/grants.ts)', () => {
  it('lets Centralu’s own tool through before anything else, under an auto that denies too (#382)', () => {
    expect(new Grants('deny').decide(call({ ownTool: true, auto: true }))).toEqual({ grant: 'allow', by: 'own' })
  })

  it('answers auto with the tool’s answer, ahead of a saved rule', () => {
    for (const auto of ['deny', 'allow'] as const) {
      const grants = new Grants(auto)
      grants.applyRules(['ls'])
      expect(grants.decide(call({ auto: true, alwaysAllowKey: 'ls' }))).toEqual({ grant: auto, by: 'auto' })
    }
  })

  it('has no auto step for a tool whose own policy answers auto: the call goes on through the order', () => {
    expect(new Grants(null).decide(call({ auto: true }))).toEqual({ grant: 'ask' })
  })

  it('does not apply auto under any other preset', () => {
    expect(new Grants('allow').decide(call())).toEqual({ grant: 'ask' })
  })

  it('reads the saved rule’s key only when its step is reached', () => {
    const seen: string[] = []
    const grants = new Grants('allow')
    grants.applyRules(['ls'])
    const key = () => {
      seen.push('key')
      return 'ls'
    }
    expect(grants.decide(call({ auto: true, alwaysAllowKey: key }))).toEqual({ grant: 'allow', by: 'auto' })
    expect(seen).toEqual([])
    expect(grants.decide(call({ alwaysAllowKey: key }))).toEqual({ grant: 'allow', by: 'always' })
    expect(seen).toEqual(['key'])
  })

  it('allows a call a saved rule names, and only by the same text; an empty key matches nothing', () => {
    const grants = new Grants(null)
    grants.applyRules(['ls', ''])
    expect(grants.decide(call({ alwaysAllowKey: 'ls' }))).toEqual({ grant: 'allow', by: 'always' })
    expect(grants.decide(call({ alwaysAllowKey: 'ls -la' }))).toEqual({ grant: 'ask' })
    expect(grants.decide(call({ alwaysAllowKey: '' }))).toEqual({ grant: 'ask' })
  })

  it('remembers "always" with a matcher only', () => {
    const grants = new Grants(null)
    grants.answered('allow', 'a')
    grants.answered('deny', 'b')
    grants.answered('always', undefined)
    grants.answered('always', 'c')
    for (const [key, grant] of [['a', 'ask'], ['b', 'ask'], ['c', 'allow']] as const) {
      expect(grants.decide(call({ alwaysAllowKey: key })).grant, key).toBe(grant)
    }
  })
})
