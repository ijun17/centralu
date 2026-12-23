import { describe, expect, it } from 'vitest'
import { AppUses, HookPoint, appCanLines, usesLines } from './apps.js'

const HOOK_LINES: Record<HookPoint, string> = {
  'session.start': "Can add text to a session's start, and refuse a start an agent asks for",
  'turn.start': 'Can read each message to an agent, and add text to it',
  compact: 'Can add text when a conversation is compacted',
}

const ASKED: Required<AppUses> = {
  agent: true,
  apps: ['notes'],
  host: ['sessions.list'],
  background: 'sync',
  notices: true,
  hooks: { compact: 'on_compact' },
}

const can = (uses: AppUses) => appCanLines(usesLines(uses))

describe('what a mini app may ask for', () => {
  it.each(HookPoint.options)('names the hook point %s', (point) => {
    expect(can({ hooks: { [point]: 'on_hook' } })).toEqual([HOOK_LINES[point]])
  })

  it('names the hook points in one order, whatever the manifest has', () => {
    const hooks = Object.fromEntries([...HookPoint.options].reverse().map((point) => [point, 'on_hook']))
    expect(can({ hooks })).toEqual([HOOK_LINES['session.start'], HOOK_LINES['turn.start'], HOOK_LINES.compact])
  })

  it('names a hook point only a newer Centralu knows, so the card never says it asks for nothing', () => {
    expect(can({ hooks: { 'session.end': 'on_hook' } })).toEqual(['Can be asked at a moment this Centralu does not know (session.end)'])
    expect(can({ hooks: { 'session.end': 'on_hook', compact: 'on_hook' } })).toEqual([HOOK_LINES.compact, 'Can be asked at a moment this Centralu does not know (session.end)'])
  })

  it('says so when it asks for nothing', () => {
    for (const uses of [{}, { hooks: {} }]) expect(can(uses)).toEqual(['Asks for nothing beyond its own tools'])
  })

  it.each(AppUses.keyof().options)('has a line for uses.%s', (key) => {
    expect(usesLines({ [key]: ASKED[key] })).toHaveLength(1)
  })
})
