import { describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, SessionInfo } from '@cc/protocol'
import { sessionLiveDefaults } from '@cc/protocol'
// eslint-disable-next-line no-restricted-imports -- the runtime ui knows only ports, but tests are contractually required to use MockPlatform instead of ad-hoc mocking (see the header of platform/src/mock/index.ts)
import { MockPlatform } from '@cc/platform/mock'
import { useStore } from './store.js'
import { computeInbox } from './inbox.js'

/*
 * Owner, 2026-10-18: a notice is a line the inbox's capsule (InboxPill) shows for a few seconds, so a finished turn, an
 * approval, an agent start request, a question and an error each leave one, on screen or not; Notices.tsx clears each
 * by its kind's rule. The store is one module for the file, so each test uses its own session ids.
 */

function sessionInfo(id: string): SessionInfo {
  return {
    id, projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: `Session ${id}`, autoNamed: true,
    state: 'working', lastReadSeq: 0, lastSeq: 0, createdAt: 0,
    waitingSince: null, live: true, model: null, effort: null, verbosity: null, serviceTier: null, permissionPreset: 'ask',
    importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null,
    appId: null, ...sessionLiveDefaults(),
  }
}

/** A session that is working, on screen, with the app in front: a case where a notice is still made */
async function onScreen(id: string): Promise<MockPlatform> {
  const mock = new MockPlatform()
  mock.sessions.set(id, sessionInfo(id))
  await useStore.getState().attach(mock)
  useStore.setState({ appFocused: true, view: 'focus', focusedSessionId: id, notices: [] })
  return mock
}

const noticesOf = (id: string) => useStore.getState().notices.filter((n) => n.sessionId === id)
const send = (e: object) => useStore.getState().dispatchEvent(e as NormalizedEvent)

describe('a notice is made for the session on screen too', () => {
  it('when its turn finishes, beside the sweep on screen', async () => {
    await onScreen('nr-done')
    send({ type: 'turn_complete', sessionId: 'nr-done' })
    expect(noticesOf('nr-done')).toEqual([expect.objectContaining({ kind: 'done', name: 'Session nr-done' })])
    expect(useStore.getState().completion).toMatchObject({ sessionId: 'nr-done' })
  })

  it('not when the turn was Centralu compacting the conversation (#1451): nothing finished that the person waits for', async () => {
    await onScreen('nr-compact')
    send({ type: 'turn_complete', sessionId: 'nr-compact', turn: { by: 'work', compaction: true } })
    expect(noticesOf('nr-compact')).toEqual([])
    expect(useStore.getState().completion?.sessionId).not.toBe('nr-compact')
  })

  it('when it asks for an approval', async () => {
    await onScreen('nr-appr')
    send({ type: 'approval_request', sessionId: 'nr-appr', requestId: 'r1', detail: { kind: 'command', command: 'make' } })
    expect(noticesOf('nr-appr')).toEqual([expect.objectContaining({ kind: 'approval' })])
  })

  it('when it asks to start an agent, in its own words', async () => {
    await onScreen('nr-agent')
    send({
      type: 'approval_request',
      sessionId: 'nr-agent',
      requestId: 'r2',
      detail: { kind: 'agent_start', project: { id: 'p1', name: 'web' }, tool: 'claude', preset: 'ask', text: 'fix the build' },
    })
    expect(noticesOf('nr-agent')).toEqual([expect.objectContaining({ kind: 'agent_start' })])
  })

  it('when the agent asks the person a question', async () => {
    await onScreen('nr-q')
    send({
      type: 'question_request',
      sessionId: 'nr-q',
      requestId: 'q1',
      questions: [{ question: 'Which one?', header: 'Pick', options: [{ label: 'A', description: '' }], multiSelect: false }],
    })
    expect(noticesOf('nr-q')).toEqual([expect.objectContaining({ kind: 'question' })])
  })

  it('and a question keeps its own words with the app behind, where the banner rule applies', async () => {
    await onScreen('nr-q2')
    useStore.setState({ appFocused: false, focusedSessionId: null })
    send({
      type: 'question_request',
      sessionId: 'nr-q2',
      requestId: 'q2',
      questions: [{ question: 'Which one?', header: 'Pick', options: [{ label: 'A', description: '' }], multiSelect: false }],
    })
    expect(noticesOf('nr-q2')).toEqual([expect.objectContaining({ kind: 'question' })])
  })

  it('when it falls into an error', async () => {
    await onScreen('nr-err')
    send({ type: 'state_change', sessionId: 'nr-err', state: 'error', reason: 'crashed' })
    expect(noticesOf('nr-err')).toEqual([expect.objectContaining({ kind: 'error' })])
  })
})

describe('a turn only agent mail started (owner, 2026-12-12, #2816)', () => {
  /** The app behind and the session off screen: a finished turn would make a notice, a notification and a To check row */
  async function behind(id: string): Promise<MockPlatform> {
    const mock = await onScreen(id)
    useStore.setState({ appFocused: false, focusedSessionId: null })
    return mock
  }
  const listed = (id: string) => computeInbox(useStore.getState()).some((i) => i.id === id)

  it('ending normally leaves no notice, no sound and no To check row; an error, and a host that does not say, raise them as before', async () => {
    const mock = await behind('nr-mail')
    send({ type: 'turn_complete', sessionId: 'nr-mail', seq: 1, turn: { by: 'agentMail' } })
    expect(useStore.getState().sessions['nr-mail']).toMatchObject({ state: 'waiting_input', turnBy: 'agentMail' })
    expect(noticesOf('nr-mail')).toEqual([])
    expect(listed('nr-mail')).toBe(false)
    // The person's next turn sounds once: the agent mail's turn raised none before it
    send({ type: 'state_change', sessionId: 'nr-mail', state: 'working' })
    send({ type: 'turn_complete', sessionId: 'nr-mail', seq: 2, turn: { by: 'person' } })
    await vi.waitFor(() => expect(mock.alerts.map((a) => a.kind)).toEqual(['done']))
    expect(noticesOf('nr-mail')).toEqual([expect.objectContaining({ kind: 'done' })])
    expect(listed('nr-mail')).toBe(true)

    await behind('nr-mail-err')
    send({ type: 'state_change', sessionId: 'nr-mail-err', state: 'error', reason: 'crashed', turn: { by: 'agentMail' } })
    expect(noticesOf('nr-mail-err')).toEqual([expect.objectContaining({ kind: 'error' })])
    expect(listed('nr-mail-err')).toBe(true)

    const older = await behind('nr-older')
    send({ type: 'turn_complete', sessionId: 'nr-older', seq: 1 })
    expect(noticesOf('nr-older')).toEqual([expect.objectContaining({ kind: 'done' })])
    expect(listed('nr-older')).toBe(true)
    await vi.waitFor(() => expect(older.alerts.map((a) => a.kind)).toEqual(['done']))
  })

  it('a new turn forgets what started the last one', async () => {
    await behind('nr-next')
    send({ type: 'turn_complete', sessionId: 'nr-next', turn: { by: 'agentMail' } })
    send({ type: 'state_change', sessionId: 'nr-next', state: 'working' })
    expect(useStore.getState().sessions['nr-next']?.turnBy).toBeNull()
  })
})

describe('the inbox lists a question the agent asked', () => {
  it('as it lists an approval, until it is answered', async () => {
    await onScreen('nr-inbox')
    const question = { requestId: 'q9', questions: [{ question: 'Which one?', header: 'Pick', options: [], multiSelect: false }] }
    useStore.setState((s) => ({
      sessions: { ...s.sessions, 'nr-inbox': { ...s.sessions['nr-inbox']!, state: 'idle', pendingQuestions: [question] as never } },
    }))
    expect(computeInbox(useStore.getState()).find((i) => i.id === 'nr-inbox')).toMatchObject({ state: 'waiting_approval' })

    useStore.setState((s) => ({
      sessions: { ...s.sessions, 'nr-inbox': { ...s.sessions['nr-inbox']!, pendingQuestions: [] } },
    }))
    expect(computeInbox(useStore.getState()).find((i) => i.id === 'nr-inbox')?.state).not.toBe('waiting_approval')
  })
})
