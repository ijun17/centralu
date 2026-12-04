import { describe, expect, it } from 'vitest'
import { appToolsText } from './tool-answers.js'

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
