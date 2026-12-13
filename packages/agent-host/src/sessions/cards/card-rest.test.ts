import { describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { CardRests } from './card-rest.js'

const request: NormalizedEvent = { type: 'approval_request', sessionId: 's', requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/' } }
const resolved: NormalizedEvent = { type: 'approval_resolved', sessionId: 's', requestId: 'r0', decision: 'allow' }

describe('the rest an adapter card closes into (#428, #2158)', () => {
  it('a resolve while the state still says a card stands keeps the rest for that card', () => {
    const rests = new CardRests()
    rests.note(request, 's', 'idle')
    expect(rests.restAfter(resolved, { id: 's', state: 'waiting_approval', pendingApproval: null, pendingQuestions: [] })).toBeNull()
    expect(rests.restAfter({ ...resolved, requestId: 'r1' }, { id: 's', state: 'working', pendingApproval: null, pendingQuestions: [] })).toBe('idle')
  })
})
