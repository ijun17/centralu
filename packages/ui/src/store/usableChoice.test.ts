import { describe, expect, it } from 'vitest'
import { setupOfDetection, type ToolStatus } from '@cc/protocol/client'
import { usableChoice } from './usableChoice.js'

const AGENTS = ['claude', 'codex', 'opencode', 'antigravity', 'grok']

const five = (usable: readonly string[], installed: readonly string[] = usable): ToolStatus[] =>
  AGENTS.map((name) => ({ name, label: name, mark: '', install: '', login: '', deletesConversation: true, detail: '', installed: installed.includes(name), loggedIn: usable.includes(name), setup: setupOfDetection(installed.includes(name), usable.includes(name)) }))

describe('the agent a new session starts with (#3388)', () => {
  it.each(AGENTS)('is %s where it was picked and can start, however many others can', (tool) => {
    expect(usableChoice(five(AGENTS), tool)).toBe(tool)
    expect(usableChoice(five([tool]), tool)).toBe(tool)
  })

  it.each(AGENTS)('is %s where it is the only one that can start, whatever was picked', (tool) => {
    const other = AGENTS.find((t) => t !== tool)!
    for (const picked of [null, undefined, other, 'gone']) {
      expect(usableChoice(five([tool]), picked)).toBe(tool)
      expect(usableChoice(five([tool], AGENTS), picked)).toBe(tool)
    }
  })

  it.each(AGENTS)('is none where %s was picked and cannot start, and several others or none can', (tool) => {
    const others = AGENTS.filter((t) => t !== tool)
    expect(usableChoice(five(others), tool)).toBeNull()
    expect(usableChoice(five(others, AGENTS), tool)).toBeNull()
    expect(usableChoice(five([]), tool)).toBeNull()
  })

  it('is none where nobody picked and several can start', () => {
    expect(usableChoice(five(AGENTS), null)).toBeNull()
    expect(usableChoice([], null)).toBeNull()
  })

  it('takes the first wanted one that can start', () => {
    expect(usableChoice(five(AGENTS), null, 'grok')).toBe('grok')
    expect(usableChoice(five(['codex', 'grok']), 'claude', 'grok')).toBe('grok')
    expect(usableChoice(five(['codex', 'grok']), 'codex', 'grok')).toBe('codex')
  })
})
