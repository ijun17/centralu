import { describe, expect, it } from 'vitest'
import { levelAtStart, levelRefusal, levelsAllowed } from './levels.js'

/** A session's level and the limit on starting others by it (docs/agent-host/tool-profiles.md "Levels") */

const meta = new Map([
  ['top', { projectId: 'p', level: 1 }],
  ['child', { projectId: 'p', level: 2 }],
  ['unknown', { projectId: 'p', level: null }],
  ['elsewhere', { projectId: 'q', level: 2 }],
])
const made = (o: { askedBy?: string; forkedFrom?: string; parentSessionId?: string; appId?: string | null; projectId?: string | null } = {}) => ({
  id: 'new',
  projectId: 'p',
  appId: null,
  parentSessionId: null,
  ...o,
})

describe('levelAtStart', () => {
  it('is one under its sidebar parent of the same project, 1 with none, and 2 for an app’s session with none', () => {
    expect(levelAtStart(made({ askedBy: 'child' }), meta)).toBe(3)
    expect(levelAtStart(made(), meta)).toBe(1)
    expect(levelAtStart(made({ appId: 'notes' }), meta)).toBe(2)
    // A starter in another project is no parent here: the session stands at the top of its project
    expect(levelAtStart(made({ askedBy: 'elsewhere' }), meta)).toBe(1)
  })

  it('is unknown under a parent whose level is unknown', () => {
    expect(levelAtStart(made({ askedBy: 'unknown' }), meta)).toBeNull()
  })
})

describe('levelRefusal', () => {
  const prefs = {}
  it('lets a session above the deepest level start others, and refuses one at it, wherever the new one would be', () => {
    expect(levelsAllowed(prefs)).toBe(2)
    expect(levelRefusal({ level: 1 }, prefs)).toBeNull()
    expect(levelRefusal({ level: 2 }, prefs)).toBe(
      'you are at level 2 of your project, the deepest the person allows. Do the work yourself, or say in your reply what is needed; the person can raise the limit.',
    )
    expect(levelRefusal({ level: 2 }, { agentDepth: 2 })).toBeNull()
  })

  it('holds a caller whose level cannot be read at the limit', () => {
    expect(levelRefusal({ level: null }, prefs)).toMatch(/^your level could not be read, so you are held at the deepest the person allows\./)
    expect(levelRefusal(undefined, prefs)).toMatch(/^your level could not be read/)
  })
})
