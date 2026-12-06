import { describe, expect, it } from 'vitest'
import { appToolsText, plainQuoted } from './tool-answers.js'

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
})
