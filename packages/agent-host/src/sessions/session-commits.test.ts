import { afterAll, expect, it } from 'vitest'
import type { ToolSummary } from '@cc/protocol'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

const root = tempRoot('cc-session-commits-')
afterAll(() => removeTree(root))

it('a commit is recorded for the session that ran git in a shell, never for a search or a mini app call whose words read like one', async () => {
  const w = managerWorld()
  const project = await trustedProject(w.rpc, root)
  const { id } = await w.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })
  const run = (callId: string, summary: ToolSummary, output: string) => {
    w.adapter.last!.emitEvent({ type: 'tool_call', sessionId: id, callId, summary })
    w.adapter.last!.emitEvent({ type: 'tool_result', sessionId: id, callId, ok: true, summary: output })
  }
  run('c1', { tool: 'mcp__centralu__miniapp', title: JSON.stringify({ text: 'look at git status first\nthen read what each commit says' }), paths: [], centralu: { tool: 'comment', app: 'board' } }, '[main abc1234] words')
  run('c2', { tool: 'Grep', title: 'Grep: git commit', paths: [] }, '[main abc1235] words')
  run('c3', { tool: 'Grep', title: 'git commit', paths: [] }, '[main abc1236] words')
  expect(w.store.sessions.commitSessions(project.id)).toEqual([])
  run('c4', { tool: 'Bash', title: 'git commit -m "x"', paths: [] }, '[main def5678] x')
  run('c5', { tool: 'PowerShell', title: 'git commit -m "y"', paths: [] }, '[main def5679] y')
  expect(w.store.sessions.commitSessions(project.id).map((c) => c.sha).sort()).toEqual(['def5678', 'def5679'])
})
