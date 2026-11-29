import { afterEach, describe, expect, it, vi } from 'vitest'
import { runSessions, sessionsCalls } from './skill-sessions.js'
import { instructionsFor, profileAllows, toolDefsFor } from './tool-seats.js'

const names = (p: Parameters<typeof toolDefsFor>[0]) => toolDefsFor(p).map((t) => t.name)

describe('the skill-like sessions tool (exp/skill-sessions)', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('is served only to the seats the switch names, instead of the five it stands for', () => {
    expect(names('reader')).toContain('read_session')
    expect(names('reader')).not.toContain('sessions')
    expect(profileAllows('reader', 'sessions')).toBe(false)
    vi.stubEnv('CENTRALU_SKILL_SESSIONS', 'reader')
    expect(names('reader')[0]).toBe('sessions')
    for (const old of ['read_session', 'recall', 'start_agent', 'agent_session']) {
      expect(names('reader')).not.toContain(old)
      expect(profileAllows('reader', old)).toBe(false)
    }
    // The Assistant is not named, so it keeps its tools
    expect(names('assistant')).toContain('read_session')
    expect(instructionsFor('reader', undefined, false, 'Agent')).toContain('sessions action "search" for earlier conversations')
    expect(instructionsFor('reader', undefined, false, 'Agent')).not.toMatch(/\brecall\b|read_session|start_agent/)
  })

  it('answers help with every action, a wrong call with that action usage, and reads JSON-text args', async () => {
    const run = vi.fn(async (tool: string, args: Record<string, unknown>) => ({ text: `${tool} ${JSON.stringify(args)} → read_session(sessionId="s1", around=4)` }))
    const help = await runSessions({ action: 'help' }, 'reader', run)
    for (const a of ['list', 'read', 'search', 'start', 'wait', 'stop', 'delete']) expect(help.text).toContain(`## ${a}`)
    expect(help.text).toContain('query (string, required)')
    const wrong = await runSessions({ action: 'search', args: { q: 'x' } }, 'reader', run)
    expect(wrong.isError).toBe(true)
    expect(wrong.text).toMatch(/^Wrong arguments for sessions action "search"/)
    expect(wrong.text).toContain('## search')
    expect(run).not.toHaveBeenCalled()
    const ok = await runSessions({ action: 'search', args: '{"query":"migration"}' }, 'reader', run)
    expect(run).toHaveBeenCalledWith('recall', { query: 'migration' })
    expect(ok.text).toContain('sessions(action="read", args={sessionId: "s1", around: 4})')
    const unknown = await runSessions({ action: 'find' }, 'reader', run)
    expect(unknown.text).toContain('Actions: list, read, search, start, wait, stop, delete, help')
  })

  it('names the old calls in its form, leaving JSON-quoted words alone', () => {
    expect(sessionsCalls('agent_session(sessionId="c1", action="stop") stops it')).toBe('sessions(action="stop", args={sessionId: "c1"}) stops it')
    expect(sessionsCalls('"read_session(x)" said')).toBe('"read_session(x)" said')
  })
})
