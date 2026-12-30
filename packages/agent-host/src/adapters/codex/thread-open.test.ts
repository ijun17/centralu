import { describe, expect, it } from 'vitest'
import { resumeThreadParams, startThreadParams } from './thread-open.js'

const opts = { sessionId: 's1', cwd: '/work/moved-here', resumeExternalId: 'ext-1' }

describe('thread/resume params', () => {
  it("name the session's folder, so a thread whose stored folder a move left gone runs in the new one (#2532)", () => {
    expect(resumeThreadParams(opts, {}, {})).toMatchObject({ threadId: 'ext-1', cwd: '/work/moved-here' })
  })

  it("ask for metadata only (excludeTurns), as one long thread's whole history is tens of megabytes (#342)", () => {
    expect(resumeThreadParams(opts, {}, {}).excludeTurns).toBe(true)
  })

  it('carry the model shown, so an imported thread does not run on the model it was created with, and none when none is recorded (#1369)', () => {
    expect(resumeThreadParams({ ...opts, model: 'gpt-x' }, {}, {}).model).toBe('gpt-x')
    expect(resumeThreadParams(opts, {}, {})).not.toHaveProperty('model')
  })

  it('carry the text a new thread is told, as Codex drops it at a compaction of a resumed thread that was given none (#2949)', () => {
    const told = { ...opts, systemPromptAppend: 'A role.' }
    expect(resumeThreadParams(told, {}, {}).developerInstructions).toBe('A role.')
    expect(resumeThreadParams(told, {}, {}).developerInstructions).toBe(startThreadParams(told, {}, {}).developerInstructions)
  })

  it('carry the reasoning-summary switch and the verbosity, which turn/start has no place for, so a wake does not reset them (#54)', () => {
    expect(resumeThreadParams({ ...opts, verbosity: 'low' }, {}, {}).config).toMatchObject({ model_reasoning_summary: 'auto', model_verbosity: 'low' })
  })
})
