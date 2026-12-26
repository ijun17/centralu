import { afterAll, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { managerWorld } from './manager.test-helpers.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

const root = tempRoot('cc-stored-length-')
afterAll(() => removeTree(root))

it('a piece of text says how long its stored row is once the piece is in it (#3265)', async () => {
  const w = managerWorld()
  const project = await trustedProject(w.rpc, root)
  const { id: sessionId } = await w.mgr.starts.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'ask' })
  const say = (text: string, messageId?: string): NormalizedEvent => ({ type: 'message_delta', sessionId, role: 'assistant', text, ...(messageId ? { messageId } : {}) })
  const think = (text?: string): NormalizedEvent => ({ type: 'reasoning_delta', sessionId, ...(text === undefined ? { estTokens: 5 } : { text }) })
  const call: NormalizedEvent = { type: 'tool_call', sessionId, callId: 'c1', summary: { tool: 'Read', title: 'Read', paths: [] } }
  const pieces: [NormalizedEvent, string | undefined][] = [
    [think(' \n '), undefined],
    [think('\n hm'), 'hm'],
    [think(), undefined],
    [think(' so \n'), 'hm so \n'],
    [say(''), undefined],
    [say('\n one 👍'.slice(0, -1), 'm1'), '\n one 👍'.slice(0, -1)],
    [say('👍'.slice(-1), 'm1'), '\n one 👍'],
    [call, undefined],
    [say(' two', 'm1'), '\n one 👍 two'],
    [say('other', 'm2'), 'other'],
    [say('x'.repeat(3000), 'm2'), `other${'x'.repeat(3000)}`],
    [{ type: 'notice', sessionId, level: 'info', text: 'n' }, undefined],
    [say(' new', 'm2'), ' new'],
  ]
  for (const [event, text] of pieces) {
    w.events.length = 0
    w.mgr.events.onEvent(event)
    const heard = w.events.find((e) => e.type === event.type)
    expect(heard).toMatchObject({ type: event.type })
    expect(heard && 'storedTextLength' in heard ? heard.storedTextLength : undefined).toBe(text?.length)
    if (text === undefined || !heard || !('seq' in heard)) continue
    const row = (await w.mgr.record.loadMessages(sessionId, 50)).find((r) => r.seq === heard.seq)
    expect(row?.payload).toMatchObject({ text })
    expect(row?.payload).not.toHaveProperty('storedTextLength')
  }
})
