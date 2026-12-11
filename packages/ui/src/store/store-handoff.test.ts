/**
 * Store tests: handing off and starting fresh. Ports go through `MockPlatform`.
 * The `pendingEvents` pen is module state that tests cannot clear, so each test uses its own session id.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { sessionGridPanel } from '@cc/core'
// eslint-disable-next-line no-restricted-imports -- the runtime ui knows only ports, but tests are contractually required to use MockPlatform instead of ad-hoc mocking (see the header of platform/src/mock/index.ts)
import { MockPlatform } from '@cc/platform/mock'
import { useStore } from './store.js'
import { line, readAll, resetStore, sessionInfo, trustedProject } from './store.test-helpers.js'

beforeEach(resetStore)

/** Where the mocked host places a session's handoff record: the data folder, keyed to that session's id (#104, #142) */
const notePathOf = (mock: MockPlatform, sessionId: string) =>
  `/mock-data/handoff/${mock.sessions.get(sessionId)!.projectId}/${sessionId}.md`

/** A note an older build's handoff left in the user's repository, a path an older successor still holds. The app never reads, overwrites or clears it. */
function oldRepoNote(mock: MockPlatform, sessionId: string): string {
  const path = `.centralu/handoff/${sessionId}.md`
  mock.placeFile(path, 'note from the old spot')
  return path
}

/** Traces of a handoff file being newly placed or cleared from the user's repository (#142) — there must be nothing but the old note */
const repoHandoffTraces = (mock: MockPlatform, old: string) => [
  ...Object.keys(mock.fsState.files).filter((p) => p.includes('handoff') && p !== old),
  ...(mock.fsState.files[old] === 'note from the old spot' ? [] : [`${old} changed`]),
  ...mock.trashed.filter((p) => p.includes('handoff')),
]

describe('handing off and starting fresh', () => {
  it('makes a new session from the record, hands on the name, and moves the original to the session archive (#204)', async () => {
    const mock = new MockPlatform()
    const proj = await trustedProject(mock,'/tmp/ho1')
    mock.sessions.set('ho-s1', sessionInfo('ho-s1', { projectId: proj.id, name: 'Mea', model: 'gpt-5.6', tool: 'codex', externalId: 'rollout-1' }))
    const old = oldRepoNote(mock, 'ho-s1')
    await useStore.getState().attach(mock)
    const notePath = notePathOf(mock, 'ho-s1')

    await useStore.getState().handoffSession('ho-s1', { tool: 'codex', deleteOld: true })

    // The record asks the session nothing (#78): no request enters its conversation
    expect((useStore.getState().chat['ho-s1'] ?? []).some((i) => i.kind === 'user')).toBe(false)
    const record = mock.handoffNotes.get(notePath)!
    expect(record).toContain('Handoff Record')
    // The first message carries the note's location and a preview, not the note (#102)
    expect(mock.lastCreateParams?.initialPrompt).toContain(notePath)
    expect(mock.lastCreateParams?.initialPrompt).toContain('Handoff Record') // Preview
    // Nothing was written to or cleared from the user's repository — even the old note's location is untouched (#142)
    expect(repoHandoffTraces(mock, old)).toEqual([])
    // The full text goes into the record: once the predecessor is gone, nothing can recreate it. Its id (#106) tells the
    // host's cleanup the note still has an owner; `removesOriginal` (#738) has the host give the new session every child.
    expect(mock.lastCreateParams?.handoff).toEqual({ from: 'Mea', note: record, fromSessionId: 'ho-s1', removesOriginal: true })
    expect(mock.lastCreateParams?.tool).toBe('codex')
    expect(mock.lastCreateParams?.model).toBe('gpt-5.6')
    const heir = [...mock.sessions.values()].find((r) => r.name === 'Mea')
    expect(heir).toBeDefined()
    expect(heir!.id).not.toBe('ho-s1')
    // The screen's summary also shows the inherited settings immediately — if it is only in the database while the
    // menu says Default, it reads as "never carried over"
    expect(useStore.getState().sessions[heir!.id]).toMatchObject({ model: 'gpt-5.6', effort: null })
    // The old session is in the session archive (#204), its tool file marked to go when it is deleted for good
    expect(mock.sessions.has('ho-s1')).toBe(false)
    expect(mock.externallyDeleted).not.toContain('ho-s1')
    expect((await mock.trash.list()).sessions.find((x) => x.id === 'ho-s1')?.conversationFile).toBe('remove')
    expect(useStore.getState().focusedSessionId).toBe(heir!.id)
  })

  it('a record the host cannot write stops the handoff, says why, and deletes nothing — destruction only follows success', async () => {
    const mock = new MockPlatform()
    const proj = await trustedProject(mock,'/tmp/ho-fail')
    mock.sessions.set('ho-f1', sessionInfo('ho-f1', { projectId: proj.id, name: 'Mea' }))
    mock.agents.exportHandoffRecord = async () => {
      throw new Error('EACCES: permission denied')
    }
    await useStore.getState().attach(mock)
    const before = mock.sessions.size

    await useStore.getState().handoffSession('ho-f1', { tool: 'claude', deleteOld: true })

    expect(useStore.getState().toast).toBe('Handoff failed: EACCES: permission denied')
    expect(mock.sessions.size).toBe(before)
    expect(mock.sessions.has('ho-f1')).toBe(true)
    expect(mock.externallyDeleted).not.toContain('ho-f1')
  })

  it('inherits the grid slot — the successor stands at the same index, and the order does not shift', async () => {
    const mock = new MockPlatform()
    const proj = await trustedProject(mock,'/tmp/ho7')
    mock.sessions.set('ho-g1', sessionInfo('ho-g1', { projectId: proj.id }))
    mock.sessions.set('ho-g2', sessionInfo('ho-g2', { projectId: proj.id, name: 'Middle' }))
    mock.sessions.set('ho-g3', sessionInfo('ho-g3', { projectId: proj.id }))
    await mock.agents.setGridView(['ho-g1', 'ho-g2', 'ho-g3'].map(sessionGridPanel))
    await useStore.getState().attach(mock)

    await useStore.getState().handoffSession('ho-g2', { tool: 'claude', deleteOld: true })

    const heir = [...mock.sessions.values()].find((r) => r.name === 'Middle' && r.id !== 'ho-g2')!
    // The middle panel keeps its successor in place — a panel disappearing and reappearing would scramble the arrangement
    expect(useStore.getState().gridPanels).toEqual(['ho-g1', heir.id, 'ho-g3'].map(sessionGridPanel))
    expect(useStore.getState().focusedSessionId).toBe(heir.id)
  })

  // R4: the host says `session_handed_off` before the original goes, so the panel never shows a session that is gone
  it('moves the panel on the event, before the original leaves the list, and the window makes the one call', async () => {
    const mock = new MockPlatform()
    const proj = await trustedProject(mock, '/tmp/ho-ev')
    mock.sessions.set('ho-e1', sessionInfo('ho-e1', { projectId: proj.id, name: 'Watched' }))
    await mock.agents.setGridView([sessionGridPanel('ho-e1')])
    await useStore.getState().attach(mock)
    const calls = vi.spyOn(mock.agents, 'handoff')
    let gridWhenGone: unknown = null
    const stop = useStore.subscribe((st, prev) => {
      if (prev.sessions['ho-e1'] && !st.sessions['ho-e1']) gridWhenGone = st.gridPanels
    })

    await useStore.getState().handoffSession('ho-e1', { tool: 'claude', deleteOld: true })
    stop()

    expect(calls.mock.calls).toEqual([['ho-e1', { tool: 'claude', deleteOld: true }]])
    const heir = [...mock.sessions.values()].find((r) => r.name === 'Watched')!
    expect(gridWhenGone).toEqual([sessionGridPanel(heir.id)])
    expect(useStore.getState().focusedSessionId).toBe(heir.id)
    expect(useStore.getState().toast).toBe('Handed off: Watched')
  })

  /*
   * An older host, or a hub's linked machine of an older build (the hub routes the call there, and that machine answers it
   * as unknown), has no `agents.handoff`: the window takes the steps one by one, as before
   */
  it.each([
    ['an older host', 'Unknown method: agents.handoff. This Centralu host does not have it; the window may be from another build.'],
    ['a linked machine of an older build, through the hub', 'Unknown method: agents.handoff'],
  ])('falls back to the steps on %s', async (_who, said) => {
    const mock = new MockPlatform()
    const proj = await trustedProject(mock, '/tmp/ho-old')
    mock.sessions.set('ho-o1', sessionInfo('ho-o1', { projectId: proj.id, name: 'Older', starred: true }))
    await mock.agents.setGridView([sessionGridPanel('ho-o1')])
    mock.agents.handoff = async () => {
      throw new Error(said)
    }
    await useStore.getState().attach(mock)

    await useStore.getState().handoffSession('ho-o1', { tool: 'claude', deleteOld: true })

    const heir = [...mock.sessions.values()].find((r) => r.name === 'Older')!
    expect(heir.id).not.toBe('ho-o1')
    expect(mock.lastCreateParams?.handoff).toMatchObject({ from: 'Older', fromSessionId: 'ho-o1', removesOriginal: true })
    expect(mock.sessions.has('ho-o1')).toBe(false)
    expect(useStore.getState().gridPanels).toEqual([sessionGridPanel(heir.id)])
    expect(useStore.getState().toast).toBe('Handed off: Older')
  })

  it("says the host's own words when the one call fails, and takes no step of its own", async () => {
    const mock = new MockPlatform()
    const proj = await trustedProject(mock, '/tmp/ho-no')
    mock.sessions.set('ho-n1', sessionInfo('ho-n1', { projectId: proj.id, name: 'Refused' }))
    mock.agents.handoff = async () => {
      throw new Error('This session is starred. Unstar it to archive it.')
    }
    await useStore.getState().attach(mock)
    const record = vi.spyOn(mock.agents, 'exportHandoffRecord')

    await useStore.getState().handoffSession('ho-n1', { tool: 'claude', deleteOld: true })

    expect(useStore.getState().toast).toBe('Handoff failed: This session is starred. Unstar it to archive it.')
    expect(record).not.toHaveBeenCalled()
    expect(mock.sessions.has('ho-n1')).toBe(true)
  })

  // The record (#78) is built from the store's own transcript; a cut-off agent cannot answer, and a live one is not asked (#694)
  it.each([
    ['a dead session', 'ho-r1', 'error'],
    ['a live session', 'ho-d1', 'idle'],
  ] as const)('asks %s nothing, and a kept original stays standing', async (_what, id, state) => {
    const mock = new MockPlatform()
    const proj = await trustedProject(mock,`/tmp/${id}`)
    mock.sessions.set(id, sessionInfo(id, { projectId: proj.id, name: 'Kept', tool: 'codex', state }))
    await useStore.getState().attach(mock)

    await useStore.getState().handoffSession(id, { tool: 'claude', deleteOld: false })

    expect((useStore.getState().chat[id] ?? []).some((i) => i.kind === 'user')).toBe(false)
    expect(mock.lastCreateParams?.handoff?.note).toContain('Handoff Record')
    expect(mock.lastCreateParams?.tool).toBe('claude')
    // Kept: the host is not told the original goes, so it keeps its settled children (#738)
    expect(mock.lastCreateParams?.handoff).not.toHaveProperty('removesOriginal')
    expect(mock.sessions.has(id)).toBe(true)
    expect(mock.externallyDeleted).not.toContain(id)
    expect([...mock.sessions.values()].filter((r) => r.name === 'Kept')).toHaveLength(2)
  })

  it('handing off to a different agent never carries over tool-specific settings', async () => {
    const mock = new MockPlatform()
    const proj = await trustedProject(mock,'/tmp/ho5')
    mock.sessions.set('ho-s5', sessionInfo('ho-s5', { projectId: proj.id, name: 'Switching', tool: 'codex', model: 'gpt-5.6', effort: 'high' }))
    await useStore.getState().attach(mock)

    await useStore.getState().handoffSession('ho-s5', { tool: 'claude', deleteOld: true })

    expect(mock.lastCreateParams?.tool).toBe('claude')
    // Passing codex's model and effort to claude kills session creation outright — never carried over
    expect(mock.lastCreateParams?.model).toBeUndefined()
    expect(mock.lastCreateParams?.effort).toBeUndefined()
    expect(mock.sessions.has('ho-s5')).toBe(false) // The delete default is still on
  })

  // #102: a long note sent as one chat message kills the successor (measured: a long handoff to codex failed), so the
  // first message points at the note's location.
  it('even a long note never becomes a huge first message — what is handed over is a path, not the content (#102)', async () => {
    const mock = new MockPlatform()
    const proj = await trustedProject(mock,'/tmp/ho-big')
    mock.sessions.set('ho-big', sessionInfo('ho-big', { projectId: proj.id, name: 'a session that lived long' }))
    const huge = '# 1. Project and objective\n' + 'This session ran long, and the note is just as long. '.repeat(20_000)
    const bigPath = '/mock-data/handoff/big.md'
    mock.agents.exportHandoffRecord = async () => ({ text: huge, path: bigPath })
    await useStore.getState().attach(mock)

    await useStore.getState().handoffSession('ho-big', { tool: 'claude', deleteOld: true })

    const prompt = mock.lastCreateParams!.initialPrompt!
    // The note is over 500,000 characters, but the first message fits on one screen — that gap is the point
    expect(huge.length).toBeGreaterThan(500_000)
    expect(prompt.length).toBeLessThan(2_000)
    expect(prompt).toContain(bigPath)
    expect(prompt).toContain('# 1. Project and objective') // A preview is there
    // And the note is never lost — its full text lives somewhere that outlives the file (the record)
    expect(mock.lastCreateParams?.handoff?.note).toBe(huge)
  })

  // #106: the end of the successor's first turn does not say the note was read. A first turn that dies with a 400 would
  // leave a path to a cleared file, and the session that wrote the text has been replaced.
  it('the note survives even if the first turn fails — nothing is ever cleared at a turn boundary (#106)', async () => {
    const mock = new MockPlatform()
    const proj = await trustedProject(mock,'/tmp/ho-sweep')
    mock.sessions.set('ho-sw', sessionInfo('ho-sw', { projectId: proj.id, name: 'Cleanup' }))
    await useStore.getState().attach(mock)

    await useStore.getState().handoffSession('ho-sw', { tool: 'claude', deleteOld: false })
    const notePath = notePathOf(mock, 'ho-sw')
    const written = mock.handoffNotes.get(notePath)

    const heir = [...mock.sessions.values()].find((r) => r.name === 'Cleanup' && r.id !== 'ho-sw')!
    // The first turn dies with a 400 — a cleanup tied to the turn's end would delete the note here
    mock.emit({
      type: 'error', sessionId: heir.id,
      error: { code: 'internal', message: "The 'opus[1m]' model is not supported", retryable: true },
    } as NormalizedEvent)
    // Same result even with a successful turn — what matters is "was it read," which cannot be observed
    mock.emit({ type: 'turn_complete', sessionId: heir.id } as NormalizedEvent)
    await new Promise((r) => setTimeout(r, 50))

    expect(written).toContain('Handoff Record')
    expect(mock.handoffNotes.get(notePath)).toBe(written)
  })

  // #104: with one file per project, two handoffs at once would write one location (the later wins, the other gets the
  // wrong note) and the first successor's cleanup would clear the other's text.
  it('two handoffs in the same project never overwrite or clear each other\'s text (#104)', async () => {
    const mock = new MockPlatform()
    const proj = await trustedProject(mock,'/tmp/ho-pair')
    mock.sessions.set('ho-a', sessionInfo('ho-a', { projectId: proj.id, name: 'Left' }))
    mock.sessions.set('ho-b', sessionInfo('ho-b', { projectId: proj.id, name: 'Right' }))
    await useStore.getState().attach(mock)
    const pathA = notePathOf(mock, 'ho-a')
    const pathB = notePathOf(mock, 'ho-b')

    // Both are started side by side — doing them one after the other would never surface this bug at all
    await Promise.all([
      useStore.getState().handoffSession('ho-a', { tool: 'claude', deleteOld: false }),
      useStore.getState().handoffSession('ho-b', { tool: 'claude', deleteOld: false }),
    ])

    // Each received its own predecessor's text — with one filename, both would receive whichever one was written last
    const paramsOf = (from: string) => mock.createParamsLog.find((x) => x.handoff?.from === from)
    expect(paramsOf('Left')?.handoff?.note).toContain('mock record for ho-a')
    expect(paramsOf('Right')?.handoff?.note).toContain('mock record for ho-b')
    expect(paramsOf('Left')?.initialPrompt).toContain(pathA)
    expect(paramsOf('Right')?.initialPrompt).toContain(pathB)

    // After a first turn ends, neither the other's text (#104) nor its own is cleared: whether it was read is unknown (#106)
    const heirA = [...mock.sessions.values()].find((r) => r.name === 'Left' && r.id !== 'ho-a')!
    mock.emit({ type: 'turn_complete', sessionId: heirA.id } as NormalizedEvent)
    await new Promise((r) => setTimeout(r, 50))
    expect(pathA).not.toBe(pathB)
    expect(mock.handoffNotes.get(pathA)).toContain('mock record for ho-a')
    expect(mock.handoffNotes.get(pathB)).toContain('mock record for ho-b')
  })

  it('filters out worktree sessions — a worktree\'s lifetime is bound to its session', async () => {
    const mock = new MockPlatform()
    const proj = await trustedProject(mock,'/tmp/ho3')
    mock.sessions.set(
      'ho-s3',
      sessionInfo('ho-s3', { projectId: proj.id, worktree: { path: '/tmp/wt', branch: 'centralu/x' } }),
    )
    await useStore.getState().attach(mock)
    const asked = vi.spyOn(mock.agents, 'exportHandoffRecord')

    await useStore.getState().handoffSession('ho-s3', { tool: 'claude', deleteOld: false })

    expect(asked).not.toHaveBeenCalled()
    expect(mock.sessions.has('ho-s3')).toBe(true)
    expect((useStore.getState().chat['ho-s3'] ?? []).length).toBe(0)
    expect(useStore.getState().toast).toMatch(/Worktree sessions/)
  })
})

// #2783, #2784: the person hands off or resets the Assistant; its screen follows the new one
describe("the Assistant's handoff and reset", () => {
  async function withAssistant(id: string) {
    const mock = new MockPlatform()
    mock.sessions.set(id, sessionInfo(id, { projectId: null, kind: 'assistant', name: 'Assistant', model: 'opus' }))
    await useStore.getState().attach(mock)
    useStore.setState({ assistantId: id })
    return mock
  }

  it('hands it off from a note in its own folder; the screen follows the heir, the one before goes even when asked to stay, and another session with no project stays', async () => {
    const mock = await withAssistant('as-h1')
    mock.sessions.set('loose-1', sessionInfo('loose-1', { projectId: null }))
    await useStore.getState().attach(mock)
    const asked = vi.spyOn(mock.agents, 'handoff')
    await useStore.getState().handoffSession('loose-1', { tool: 'claude', deleteOld: true })
    expect(asked).not.toHaveBeenCalled()
    expect(mock.sessions.has('loose-1')).toBe(true)
    await useStore.getState().handoffSession('as-h1', { tool: 'claude', deleteOld: false })
    const heir = useStore.getState().assistantId!
    expect(heir).not.toBe('as-h1')
    expect(mock.sessions.get(heir)).toMatchObject({ kind: 'assistant', projectId: null, name: 'Assistant', model: 'opus' })
    expect(useStore.getState().sessions[heir]).toBeDefined()
    expect(mock.handoffNotes.has('/mock-data/handoff/assistant/as-h1.md')).toBe(true)
    expect(mock.sessions.has('as-h1')).toBe(false)
    expect(useStore.getState().toast).toBe('Handed off: Assistant')
  })

  it('resets it: a new, empty Assistant with its settings, which the screen follows', async () => {
    const mock = await withAssistant('as-r1')
    await useStore.getState().resetAssistant()
    const heir = useStore.getState().assistantId!
    expect(heir).not.toBe('as-r1')
    expect(mock.sessions.get(heir)).toMatchObject({ kind: 'assistant', projectId: null, name: 'Assistant', model: 'opus' })
    expect([...mock.handoffNotes.keys()]).toEqual([])
    expect(mock.sessions.has('as-r1')).toBe(false)
    expect(useStore.getState().toast).toBe('The Assistant was reset')
  })

  // #2786: the host answers after the archive, which may take seconds; the row says so from the confirm
  it('marks the session from the confirm until the call ends, refused or not, and takes no second call meanwhile', async () => {
    const mock = await withAssistant('as-m1')
    const proj = await trustedProject(mock, '/tmp/ho-mark')
    mock.sessions.set('ho-m1', sessionInfo('ho-m1', { projectId: proj.id, name: 'Mea' }))
    await useStore.getState().attach(mock)
    let refuse!: (e: Error) => void
    const handoff = vi.spyOn(mock.agents, 'handoff').mockImplementation(() => new Promise((_, reject) => (refuse = reject)))
    const first = useStore.getState().handoffSession('ho-m1', { tool: 'claude', deleteOld: true })
    expect(useStore.getState().replacing).toEqual({ 'ho-m1': 'handoff' })
    await useStore.getState().handoffSession('ho-m1', { tool: 'claude', deleteOld: true })
    expect(handoff).toHaveBeenCalledTimes(1)
    refuse(new Error('"Mea" is already being handed off.'))
    await first
    expect(useStore.getState().replacing).toEqual({})
    expect(useStore.getState().toast).toBe('Handoff failed: "Mea" is already being handed off.')

    let reset!: () => void
    mock.agents.resetAssistant = () => new Promise((_, reject) => (reset = () => reject(new Error('no'))))
    const resetting = useStore.getState().resetAssistant()
    expect(useStore.getState().replacing).toEqual({ 'as-m1': 'reset' })
    reset()
    await resetting
    expect(useStore.getState().replacing).toEqual({})
  })

  it('says why a reset failed, and the screen stays on the Assistant it had', async () => {
    const mock = await withAssistant('as-r2')
    mock.agents.resetAssistant = async () => {
      throw new Error('Could not start claude session')
    }
    await useStore.getState().resetAssistant()
    expect(useStore.getState().assistantId).toBe('as-r2')
    expect(useStore.getState().toast).toBe('Reset failed: Could not start claude session')
  })
})

/*
 * #172: creating a session, the host (and the mock) broadcasts `session_created`, `handoff` and `user_message`, in that
 * order, before the response. Adding a pending opening prompt on the response would show the prompt twice once
 * history is read.
 */
describe('the first screen of a session born from a handoff (#172)', () => {
  it('one opening prompt and no handoff line stand, and reading back through history leaves them as is', async () => {
    const mock = new MockPlatform()
    const proj = await trustedProject(mock,'/tmp/ho172')
    await useStore.getState().attach(mock)
    // The history page arrives one round trip late — the merge with history (#197) sees the screen as the response left it
    const load = mock.agents.loadMessages.bind(mock.agents)
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    vi.spyOn(mock.agents, 'loadMessages').mockImplementation(async (...a) => {
      await gate
      return load(...a)
    })

    const info = await useStore.getState().createSession(proj.id, {
      initialPrompt: 'OPENING',
      handoff: { from: 'Old', note: 'note', fromSessionId: 'old-172' },
    })
    const now = () => useStore.getState().chat[info.id] ?? []
    // The opening prompt is the handoff's record: no line of its own says it again (#2360)
    expect(now().map(line)).toEqual(['OPENING'])
    // The opening prompt is a confirmed row — leaving it pending would let it absorb a later message with the same text
    expect(now().find((i) => i.kind === 'user' && i.pending)).toBeUndefined()

    release()
    expect(await readAll(info.id)).toEqual(['OPENING', ...now().slice(1).map(line)])
    expect(now().filter((i) => i.kind === 'user' && i.text === 'OPENING')).toHaveLength(1)
    expect(now().filter((i) => i.kind === 'mark')).toHaveLength(0)
  })
})

