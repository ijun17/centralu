import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { appToolsText, issuesText, plainQuoted } from './tool-answers.js'

describe("an app's tools as app find lists them (W24)", () => {
  it('writes each tool with its arguments, the optional ones marked, and the first line of its description', () => {
    const tools = [
      { name: 'help', description: 'which tool for which task', inputSchema: { type: 'object' as const } },
      { name: 'ci_status', description: 'checks of a pull request or main\nMore lines.', inputSchema: { type: 'object' as const, properties: { pr: { type: 'number' } } } },
      { name: 'queue_merge', description: 'queue a pull request to merge', inputSchema: { type: 'object' as const, properties: { pr: { type: 'number' } }, required: ['pr'] } },
    ]
    expect(appToolsText('project-board', tools)).toBe(
      ['- help: which tool for which task', '- ci_status {pr?}: checks of a pull request or main', '- queue_merge {pr}: queue a pull request to merge'].join('\n'),
    )
  })
})

describe('plainQuoted', () => {
  it('quotes a text whole unless the caller names a cap (owner 12-05 Q5: no cap nobody stated)', () => {
    const long = 'a name '.repeat(100)
    expect(plainQuoted(long)).toBe(JSON.stringify(long))
    expect(plainQuoted(long, 10)).toBe(JSON.stringify(`${long.slice(0, 10)}…`))
  })

  it('writes bidi overrides, zero-width and C1 control characters as escapes, so a name cannot disguise itself on a card the person reads before deleting', () => {
    const quoted = plainQuoted('safe\u202Egnp.exe\u200B\u0085')
    expect(quoted).toBe(String.raw`"safe\u202egnp.exe\u200b\u0085"`)
    expect(quoted).not.toMatch(/[\p{Cc}\p{Cf}]/u)
  })
})

describe('the reasons a wrong call is refused with (#2878)', () => {
  const args = z.object({ project: z.string(), kind: z.enum(['ask', 'note']), unread: z.boolean().optional() }).strict()
  const reasons = (input: unknown) => {
    const r = args.safeParse(input, { reportInput: true })
    return r.success ? '' : issuesText(r.error)
  }

  it('names an unknown argument, a missing one and one of the wrong type or value, each with its reason', () => {
    expect(reasons({ project: 'shop', kind: 'ask', bogus: 1, tool: 'x' })).toBe('bogus: not an argument; tool: not an argument')
    expect(reasons({ kind: 'ask' })).toBe('project: missing')
    expect(reasons({ project: 'shop' })).toBe('kind: missing')
    expect(reasons({ project: 3, kind: 'ask', unread: 'yes' })).toBe('project: expected string, got number; unread: expected boolean, got string')
    expect(reasons({ project: 'shop', kind: 'tell' })).toBe('kind: expected one of "ask" | "note"')
    expect(reasons('not json')).toBe('(args): expected object, got string')
  })
})
