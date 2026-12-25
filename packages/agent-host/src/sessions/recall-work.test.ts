import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sessionLiveDefaults, type SessionInfo } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { PROJECT_HELPERS } from '../projects/projects.test-helpers.js'
import { SESSION_TEXTS } from './session-texts.test-helpers.js'
import { localDirectory } from './local-ports.js'
import { modulesOver } from './other-modules.test-helpers.js'
import { sessionReads } from './session-reads.js'

let store: Store
const meta = new Map<string, SessionInfo>()
const reader = (id: string) =>
  sessionReads({ store, meta, sessionTexts: SESSION_TEXTS }, modulesOver({ projects: { ...PROJECT_HELPERS, registry: { projectTrusted: () => true } } }), id)

beforeEach(() => {
  store = new Store()
  meta.clear()
  store.projects.addProject({ id: 'p1', path: '/work/p1', name: 'shop', trusted: true })
  for (const id of ['a', 'b', 'c']) {
    const session = {
      id, projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: id, autoNamed: false, state: 'idle',
      lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null, verbosity: null,
      serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null,
      scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
    } satisfies Parameters<Store['sessions']['upsertSession']>[0]
    store.sessions.upsertSession(session)
    meta.set(id, session)
    store.messages.appendMessages(Array.from({ length: 50 }, (_, i) => ({ sessionId: id, seq: i * 50 + 1, ts: i, role: 'assistant' as const, kind: 'text' as const, payload: { text: `zebracorn ${i}` } })))
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  store.close()
})

it('a search reads no message around a match until that match is read, and the lineage once', async () => {
  const before = vi.spyOn(store.messages, 'loadMessages')
  const after = vi.spyOn(store.messages, 'loadMessagesFrom')
  const lineage = vi.spyOn(store.handoffs, 'lineage')
  const { hits } = await reader('a').recall('zebracorn')
  expect(hits).toHaveLength(150)
  expect([before.mock.calls.length, after.mock.calls.length, lineage.mock.calls.length]).toEqual([0, 0, 1])
  expect(hits[0]!.read().snippet).toContain('zebracorn')
  expect(before.mock.calls.length + after.mock.calls.length).toBeLessThanOrEqual(4)
})

it('other work of the host runs between two slices of a search', async () => {
  const slices = 5
  let turns = 0
  const seen: number[] = []
  vi.spyOn(store.messages, 'matchedPlaces').mockImplementation(function* () {
    for (let n = 0; n < slices; n++) {
      seen.push(turns)
      yield [{ sessionId: 'b', seq: n * 50 + 1, rank: -n }]
    }
  })
  let searching = true
  const other = () => {
    turns++
    if (searching) setImmediate(other)
  }
  setImmediate(other)
  const { hits } = await reader('a').recall('zebracorn')
  searching = false
  expect(hits.map((h) => h.seq)).toEqual([201, 151, 101, 51, 1])
  expect(new Set(seen).size).toBe(slices)
})

it('searches at the same time take turns: one slice in a turn of the loop, whoever asked', async () => {
  let turn = 0
  const seen: number[] = []
  vi.spyOn(store.messages, 'matchedPlaces').mockImplementation(function* () {
    for (let n = 0; n < 4; n++) {
      seen.push(turn)
      yield [{ sessionId: 'b', seq: n * 50 + 1, rank: -n }]
    }
  })
  let searching = true
  const count = () => {
    turn++
    if (searching) setImmediate(count)
  }
  setImmediate(count)
  await Promise.all([reader('a').recall('zebracorn'), reader('a').recall('corn'), reader('c').recall('zebra')])
  searching = false
  expect(seen).toHaveLength(12)
  expect(new Set(seen).size).toBe(12)
})

it('names an archived session by its id without reading what the archive holds', async () => {
  const kept = { projectId: 'p1', projectName: null, projectPath: null, removeExternal: false, removeWorktree: false }
  for (const id of ['b', 'c']) {
    await store.trash.trashSession(id, kept)
    meta.delete(id)
  }
  const sums = vi.spyOn(store.trash, 'listTrash')
  const directory = localDirectory({ meta, store })
  expect(directory.archived('b')).toMatchObject([{ id: 'b', project: 'p1', archived: true }])
  expect(directory.archived('').map((s) => s.id)).toEqual(['c', 'b'])
  expect(directory.archived('x')).toEqual([])
  expect(sums).not.toHaveBeenCalled()
})
