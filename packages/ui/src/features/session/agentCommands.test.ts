import { describe, expect, it } from 'vitest'
import type { ChatItem } from '../../store/store.js'
import { agentCommands } from './agentCommands.js'

const ran = (...calls: [tool: string, title: string][]): ChatItem[] =>
  calls.map(([tool, title], seq) => ({ kind: 'tool', seq, tool, title, callId: `c${seq}` }))

describe('the commands offered from what the agent ran', () => {
  it('are those of every shell the agents run, most used first', () => {
    expect(agentCommands(ran(['PowerShell', 'pnpm build'], ['Bash', 'pnpm test'], ['PowerShell', 'pnpm build'], ['Read', 'Read: a.ts']), [])).toEqual(['pnpm build', 'pnpm test'])
  })

  it('leave out PowerShell cmdlets, which a saved command cannot run', () => {
    expect(agentCommands(ran(['PowerShell', 'Get-ChildItem -Recurse'], ['PowerShell', 'Remove-Item out'], ['PowerShell', 'docker-compose up']), [])).toEqual(['docker-compose up'])
  })

  it('leave out a command of several lines, whole or cut to its first line', () => {
    expect(agentCommands(ran(['Bash', 'python - <<EOF\nprint(1)\nEOF'], ['Bash', 'python - <<EOF …']), [])).toEqual([])
  })
})
