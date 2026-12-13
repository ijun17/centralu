import { describe, expect, it } from 'vitest'
import { planUpdate } from './plan.js'

describe("a step's status in the protocol's words", () => {
  it("Codex's inProgress and Claude's in_progress are the same status, and a status nobody knows yet is pending rather than an error that kills the progress display", () => {
    const raw = [
      { step: 'a', status: 'inProgress' },
      { step: 'b', status: 'in_progress' },
      { step: 'c', status: 'completed' },
      { step: 'd', status: 'blocked-by-a-newer-codex' },
      { step: 'e' },
    ]
    expect(planUpdate('s1', raw, 'step')).toEqual({
      type: 'plan_update',
      sessionId: 's1',
      steps: [
        { text: 'a', status: 'inProgress' },
        { text: 'b', status: 'inProgress' },
        { text: 'c', status: 'completed' },
        { text: 'd', status: 'pending' },
        { text: 'e', status: 'pending' },
      ],
    })
  })
})
