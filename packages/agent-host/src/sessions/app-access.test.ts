import { readFileSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as kit from '../apps/external/test-helpers.js'
import { MANIFEST_FILE } from '../apps/external/manifest.js'
import { AppAccess, type AppAccessStore, readAppFlag, writeAppFlag } from './app-access.js'
import { SessionAppsHub, type AppSessionKey } from './session-apps.js'
import { attachWorld, type AttachWorld } from './session-apps.test-helpers.js'
import { APP_CALL_TEXTS, ATTACH_TEXTS, RUN_STATUS_SPEC } from '../tools/app-call-texts.js'

/**
 * Another project's app tools, on demand (#371 part A) — against a real runtime and real app
 * processes. Two trusted projects (p1, p2) and the user folder:
 *
 *   p1     notes                       a session here is the caller
 *   p2     board (shared), secret       the other project
 *   user   helper                      the person's own folder: available without a share switch
 *
 * The consent card is part B's (`ensureProjectAccess`); here a fake answers it, and the test pins
 * what this module does with each answer.
 */

let w: AttachWorld
let hub: SessionAppsHub
let access: AppAccess
let consents: Set<string>
let asks: { sessionId: string; to: string; text: string }[]
let answer: 'always' | 'once' | 'deny'
const projects = [
  { id: 'p1', name: 'Alpha', trusted: true },
  { id: 'p2', name: 'Beta', trusted: true },
]
const sessions = new Map<string, AppSessionKey>()

const session = (id: string, projectId: string | null): AppSessionKey => {
  const key: AppSessionKey = { id, kind: 'worker', projectId }
  sessions.set(id, key)
  return key
}

function newAccess(boundaryOpen?: () => boolean): AppAccess {
  const store: AppAccessStore = {
    settings: {
      appSetting: (k) => w.store.settings.appSetting(k),
      setAppSetting: (k, v) => w.store.settings.setAppSetting(k, v),
      deleteAppSetting: (k) => w.store.settings.deleteAppSetting(k),
    },
    permissions: { getProjectConsent: (from, to) => (consents.has(`${from}>${to}`) ? { from, to } : null) },
  }
  return new AppAccess({
    hub,
    texts: ATTACH_TEXTS,
    store,
    ...(boundaryOpen ? { boundaryOpen } : {}),
    // The manager's gate (`ProjectRegistry.trustGate`) over this test's projects and preset
    trustGate: (_id, projectId) => (projects.find((p) => p.id === projectId)?.trusted || boundaryOpen?.() ? null : `Project "${projectId}" is not trusted`),
    session: (id) => sessions.get(id) ?? null,
    projects: () => projects,
    ensureAccess: async (sessionId, to, what) => {
      const from = sessions.get(sessionId)!.projectId!
      if (consents.has(`${from}>${to}`)) return { ok: true }
      asks.push({ sessionId, to, text: what.text })
      if (answer === 'deny') return { ok: false, error: 'The person declined.' }
      if (answer === 'always') consents.add(`${from}>${to}`)
      return { ok: true }
    },
    toolListWaitMs: 10_000,
  })
}

beforeEach(() => {
  const holder: { w?: AttachWorld } = {}
  w = holder.w = attachWorld(kit, {}, { shared: (ref) => readAppFlag(holder.w!.store.settings, 'shared', ref) })
  w.trust.p2 = true
  w.plant('p1', 'notes')
  w.plant('p2', 'board')
  w.plant('p2', 'secret')
  w.plant('user', 'helper')
  w.rt.refresh()
  writeAppFlag(w.store.settings, 'shared', { projectId: 'p2', appId: 'board' }, true)
  consents = new Set()
  asks = []
  answer = 'always'
  sessions.clear()
  hub = new SessionAppsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC,
    toolListWaitMs: 10_000,
    callJoinWaitMs: 300,
    onDemand: { attached: (id) => access.attached(id), allowed: (s, a) => access.allowed(s, a) },
  })
  access = newAccess()
})

afterEach(async () => {
  access.dispose()
  hub.dispose()
  await w.dispose()
})

const refs = (sessionId: string) => {
  const r = access.find(sessionId)
  if (!r.ok) throw new Error(r.error)
  return r.apps.map((a) => a.ref)
}

describe('finding apps (app find)', () => {
  it("lists another project's app only while it is shared, the person's own apps always, and never this project's own", () => {
    session('w1', 'p1')
    expect(refs('w1')).toEqual(['board', 'helper'])
    writeAppFlag(w.store.settings, 'shared', { projectId: 'p2', appId: 'board' }, false)
    expect(refs('w1')).toEqual(['helper'])
    writeAppFlag(w.store.settings, 'shared', { projectId: 'p2', appId: 'secret' }, true)
    expect(refs('w1')).toEqual(['secret', 'helper'])
  })

  it("does not list a shared app of a project the person has not trusted — it does not run there either", () => {
    session('w1', 'p1')
    w.trust.p2 = false
    w.rt.refresh()
    expect(refs('w1')).toEqual(['helper'])
  })

  it('matches a string whole (owner 12-05 Q5), and says why when a session cannot attach at all', () => {
    session('w1', 'p1')
    session('o', null)
    const refs = (words: string[]) => {
      const r = access.find('w1', words)
      return r.ok ? r.apps.map((a) => a.ref) : r.error
    }
    expect(refs(['board'])).toEqual(['board'])
    expect(refs(['beta board'])).toEqual([])
    expect(access.find('o')).toEqual({ ok: false, error: 'Only a session in a project can attach apps from other projects.' })
    projects[0]!.trusted = false
    try {
      expect(access.find('w1')).toMatchObject({ ok: false, error: expect.stringContaining('not trusted') })
    } finally {
      projects[0]!.trusted = true
    }
  })
})

describe('attaching', () => {
  it("attaching makes the app's tools appear on the session, under its own server, once", async () => {
    const key = session('w1', 'p1')
    const a = hub.attach(key)
    expect(a.current().map((x) => x.server)).toEqual(['app-notes'])

    const r = await access.attach('w1', 'Beta/board')
    expect(r).toMatchObject({ ok: true, server: 'app-board' })
    expect((r as { tools: string[] }).tools.sort()).toEqual(['echo', 'hold', 'peek', 'poke'])
    // The `app` tool lists it from the next call: its name there is the server's without `app-`
    expect(a.current().map((x) => [x.server, x.name])).toEqual([['app-notes', 'notes'], ['app-board', 'board']])
    // The app's agent tools, plus the host's run_status — the same as an app the rule gives
    expect((await a.tools('app-board')).map((t) => t.name).sort()).toEqual(['echo', 'hold', 'peek', 'poke', 'run_status'])
    // Already attached is said, not attached twice
    expect(await access.attach('w1', 'Beta/board')).toMatchObject({ ok: true, already: true, server: 'app-board' })
    expect(refs('w1')).toEqual(['helper'])
  })

  it("records a call with the calling session and the app's own project, and runs the app in its own place", async () => {
    session('w1', 'p1')
    const a = hub.attach(sessions.get('w1')!)
    await access.attach('w1', 'Beta/board')
    const out = await a.call('app-board', 'poke', { to: 3 })
    expect(out.isError).toBe(false)
    const rows = w.rt.runs({ projectId: 'p2', appId: 'board' })
    expect(rows[0]).toMatchObject({ tool: 'poke', callerKind: 'session', callerSessionId: 'w1', status: 'ok' })
    // One process, started in its own folder in the other project. `sep`, because Windows reports `\p2\`
    expect(w.records('board').find((r) => r.t === 'start')).toMatchObject({ cwd: expect.stringContaining(`${sep}p2${sep}`) })
  })

  it("names an app from another project apart from this project's own app of the same id", async () => {
    w.plant('p1', 'board')
    w.rt.refresh()
    const a = hub.attach(session('w1', 'p1'))
    expect(await access.attach('w1', 'Beta/board')).toMatchObject({ ok: true, server: 'app-board-2' })
    expect(a.current().map((x) => x.server)).toEqual(['app-board', 'app-notes', 'app-board-2'])
  })

  /*
   * #1141: counting only the names the session held at that moment, with this project's board gone for a moment (its manifest
   * mid-edit), Beta's board would take `app-board`; when this project's came back, `app-board` would mean it again and Beta's
   * would drop out
   */
  it("never gives a name the session saw another app under, even while that app is gone for a moment", async () => {
    w.plant('p1', 'board')
    w.rt.refresh()
    const key = session('w1', 'p1')
    const names = () => hub.refsFor(key).map((h) => [h.server, h.ref.projectId])
    expect(names()).toEqual([['app-board', 'p1'], ['app-notes', 'p1']])
    const manifest = join(w.roots.p1, '.centralu', 'apps', 'board', MANIFEST_FILE)
    const good = readFileSync(manifest, 'utf8')
    writeFileSync(manifest, '{ not json')
    w.rt.refresh()
    expect(names()).toEqual([['app-notes', 'p1']])

    expect(await access.attach('w1', 'Beta/board')).toMatchObject({ ok: true, server: 'app-board-2' })
    writeFileSync(manifest, good)
    w.rt.refresh()
    expect(names()).toEqual([['app-board', 'p1'], ['app-notes', 'p1'], ['app-board-2', 'p2']])
    // Asked for again, Beta's board keeps the name it had
    expect(await access.attach('w1', 'Beta/board')).toMatchObject({ ok: true, already: true, server: 'app-board-2' })
  })

  it("a user-folder app attaches without a card or a share switch", async () => {
    const a = hub.attach(session('w1', 'p1'))
    expect(await access.attach('w1', 'helper')).toMatchObject({ ok: true, server: 'app-helper' })
    expect(asks).toEqual([])
    expect(a.current().map((x) => x.server)).toEqual(['app-notes', 'app-helper'])
  })

  // A value another build may write there (#384): only `1` shares, so a word this build does not know is a refusal
  it('reads anything but 1 in the share switch as not shared', () => {
    const ref = { projectId: 'p2', appId: 'board' }
    for (const [value, shared] of [['1', true], ['true', false], ['yes', false], ['2', false], ['', false]] as const) {
      w.store.settings.setAppSetting('app_shared:p2/board', value)
      expect(readAppFlag(w.store.settings, 'shared', ref)).toBe(shared)
    }
  })

  it('refuses an app that is not shared, and says only the person can share it', async () => {
    session('w1', 'p1')
    expect(await access.attach('w1', 'Beta/secret')).toEqual({ ok: false, notAttachable: { ref: 'Beta/secret', why: 'notShared' } })
    expect(asks).toEqual([])
  })
})

describe('consent per pair of projects', () => {
  it('asks once per pair: "always" covers every later attachment from that project, and the reverse pair still asks', async () => {
    writeAppFlag(w.store.settings, 'shared', { projectId: 'p2', appId: 'secret' }, true)
    writeAppFlag(w.store.settings, 'shared', { projectId: 'p1', appId: 'notes' }, true)
    session('w1', 'p1')
    session('w2', 'p1')
    session('v1', 'p2')
    await access.attach('w1', 'Beta/board')
    expect(asks).toEqual([{ sessionId: 'w1', to: 'p2', text: expect.stringMatching(/^use its app /) }])
    await access.attach('w2', 'Beta/secret')
    expect(asks).toHaveLength(1)
    // p1 → p2 says nothing about p2 → p1
    await access.attach('v1', 'Alpha/notes')
    expect(asks.map((a) => `${a.sessionId}>${a.to}`)).toEqual(['w1>p2', 'v1>p1'])
  })

  it('"once" attaches for this session only, and a denial attaches nothing', async () => {
    session('w1', 'p1')
    session('w2', 'p1')
    answer = 'once'
    expect(await access.attach('w1', 'Beta/board')).toMatchObject({ ok: true })
    expect(hub.attach(sessions.get('w1')!).current().map((x) => x.server)).toContain('app-board')
    answer = 'deny'
    expect(await access.attach('w2', 'Beta/board')).toEqual({ ok: false, error: 'The person declined.' })
    expect(hub.attach(sessions.get('w2')!).current().map((x) => x.server)).toEqual(['app-notes'])
    expect(asks).toHaveLength(2)
  })

  it('turning sharing off, or revoking the pair, detaches the app — and a call by its old name is refused', async () => {
    const a = hub.attach(session('w1', 'p1'))
    await access.attach('w1', 'Beta/board')
    expect(a.current().map((x) => x.server)).toContain('app-board')

    consents.clear()
    w.rt.appSettingsChanged()
    await kit.until(() => a.current().map((x) => x.server), (s) => !s.includes('app-board'))
    expect((await a.call('app-board', 'peek', {})).content).toEqual([{ type: 'text', text: 'This session has no app named board.' }])

    consents.add('p1>p2')
    w.rt.appSettingsChanged()
    await kit.until(() => a.current().map((x) => x.server), (s) => s.includes('app-board'))
    writeAppFlag(w.store.settings, 'shared', { projectId: 'p2', appId: 'board' }, false)
    w.rt.appSettingsChanged()
    await kit.until(() => a.current().map((x) => x.server), (s) => !s.includes('app-board'))
  })
})

describe('how long an attachment lasts', () => {
  /*
   * The row is read and written by more than one build (#384). An attachment a newer build stored with a consent this one does
   * not know is not used (a consent that cannot be read grants nothing), and the next attach, which rewrites the list, keeps it.
   */
  it('an attachment stored with a consent this build does not know grants nothing, and is kept through an attach', async () => {
    session('w1', 'p1')
    const newer = { projectId: 'p2', appId: 'secret', server: 'app-secret', consent: 'standing' }
    w.store.settings.setAppSetting('session_apps:w1', JSON.stringify([newer]))
    access.dispose()
    access = newAccess()
    expect(access.attached('w1')).toEqual([])

    await access.attach('w1', 'Beta/board')
    expect(access.attached('w1')).toEqual([{ ref: { projectId: 'p2', appId: 'board' }, server: 'app-board' }])
    expect(JSON.parse(w.store.settings.appSetting('session_apps:w1')!)).toContainEqual(newer)
  })

  it('outlives the host process (kept in the store) and goes when the session is deleted', async () => {
    session('w1', 'p1')
    await access.attach('w1', 'Beta/board')
    access.dispose()
    access = newAccess()
    expect(access.attached('w1')).toEqual([{ ref: { projectId: 'p2', appId: 'board' }, server: 'app-board' }])
    hub.sessionGone('w1')
    expect(access.attached('w1')).toEqual([])
    access.dispose()
    access = newAccess()
    expect(access.attached('w1')).toEqual([])
  })
})

/**
 * A project that is an app (#1141) takes the user-folder app's place: the Assistant (#1205) and another project's session find
 * and attach it without a share switch or a card, and its own project's sessions get it with the rest of their project's apps.
 */
describe('a project that is an app (#1141)', () => {
  it("another project's root app is found and attached without a share switch or a card, as a user-folder app is, and its tools work", async () => {
    w.plantRoot('p2', 'kanban')
    w.rt.refresh()
    const a = hub.attach(session('w1', 'p1'))
    expect(refs('w1')).toEqual(['board', 'kanban', 'helper'])
    expect(await access.attach('w1', 'Beta/kanban')).toMatchObject({ ok: true, server: 'app-kanban' })
    expect(asks).toEqual([])
    expect((await a.call('app-kanban', 'poke', { to: 1 })).isError).toBe(false)
    // By its bare id too, as when it was a user-folder app
    expect(await access.attach('w1', 'kanban')).toMatchObject({ ok: true, already: true, server: 'app-kanban' })
    expect(asks).toEqual([])
  })

  it("an untrusted project's apps, root and inner alike, attach nowhere, not even under auto: no other session, not the Assistant, not its own project's session", async () => {
    w.trust.p2 = false
    w.plantRoot('p2', 'kanban')
    w.rt.refresh()
    // Every session's boundary is open (auto): #603 opened an untrusted project's apps to its own sessions, and no longer does
    access.dispose()
    hub.dispose()
    hub = new SessionAppsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC,
      toolListWaitMs: 10_000,
      callJoinWaitMs: 300,
      onDemand: { attached: (id) => access.attached(id), allowed: (s, a) => access.allowed(s, a) },
    })
    access = newAccess(() => true)
    session('w1', 'p1')
    expect(refs('w1')).toEqual(['helper'])
    expect(await access.attach('w1', 'Beta/kanban')).toEqual({ ok: false, notAttachable: { ref: 'Beta/kanban', why: 'untrusted' } })
    const assistant: AppSessionKey = { id: 'o', kind: 'orchestrator', projectId: null }
    sessions.set('o', assistant)
    expect(refs('o')).toEqual([])
    expect(await access.attach('o', 'Beta/kanban')).toEqual({ ok: false, notAttachable: { ref: 'Beta/kanban', why: 'untrusted' } })
    expect(hub.refsFor(assistant).map((h) => h.server)).toEqual(['app-helper'])
    expect(hub.reach(assistant, { projectId: 'p2', appId: 'kanban' })).toMatchObject({ reachable: false, reason: 'untrusted' })
    expect(hub.refsFor(session('w2', 'p2')).map((h) => h.server)).toEqual([])
    expect(hub.reach(session('w2', 'p2'), { projectId: 'p2', appId: 'kanban' })).toMatchObject({ reachable: false, reason: 'untrusted' })
  })

  it('two root apps of one id and no user-folder app: the id alone is refused, naming each by a ref that attaches it', async () => {
    w.plantRoot('p1', 'kit')
    w.plantRoot('p2', 'kit')
    w.rt.refresh()
    sessions.set('o', { id: 'o', kind: 'orchestrator', projectId: null })
    expect(await access.attach('o', 'kit')).toEqual({ ok: false, error: 'More than one app is called "kit": Alpha/kit, Beta/kit. Name it as project/app.' })
    expect(await access.attach('o', 'Alpha/kit')).toMatchObject({ ok: true })
    expect(await access.attach('o', 'Beta/kit')).toMatchObject({ ok: true })
    expect(await access.attach('o', 'kit')).toEqual({ ok: false, error: 'More than one app is called "kit": Alpha/kit, Beta/kit. Name it as project/app.' })
  })

  it("the Assistant is given the user-folder apps and attaches a root app itself, never a project's inner app; its own project's sessions get it; two of one id are named apart", async () => {
    w.plant('user', 'kit')
    w.plantRoot('p1', 'kit')
    w.plantRoot('p2', 'kit')
    w.rt.refresh()
    const assistant: AppSessionKey = { id: 'o', kind: 'orchestrator', projectId: null }
    sessions.set('o', assistant)
    // No root app until it attaches one (#1205): its tool list does not grow with every project that is an app
    expect(hub.refsFor(assistant).map((h) => [h.server, h.ref.projectId])).toEqual([
      ['app-helper', null],
      ['app-kit', null],
    ])
    // Its agent attaches one itself, with nothing for the person to do
    expect(hub.reach(assistant, { projectId: 'p2', appId: 'kit' })).toEqual({ reachable: true })
    expect(refs('o')).toEqual(['Alpha/kit', 'Beta/kit'])
    // By its id alone it is the user-folder app, which has no project to be named by; a root app is named project/app (design §12)
    expect(await access.attach('o', 'kit')).toMatchObject({ ok: true, server: 'app-kit', already: true })
    expect(await access.attach('o', 'Alpha/kit')).toMatchObject({ ok: true, server: 'app-kit-2' })
    expect(await access.attach('o', 'Beta/kit')).toMatchObject({ ok: true, server: 'app-kit-3' })
    // Both stay reachable once the root app is attached
    expect(await access.attach('o', 'kit')).toMatchObject({ ok: true, server: 'app-kit', already: true })
    expect(await access.attach('o', 'Alpha/kit')).toMatchObject({ ok: true, server: 'app-kit-2', already: true })
    expect(asks).toEqual([])
    expect(hub.refsFor(assistant).map((h) => [h.server, h.ref.projectId])).toEqual([
      ['app-helper', null],
      ['app-kit', null],
      ['app-kit-2', 'p1'],
      ['app-kit-3', 'p2'],
    ])
    // A project's inner app, shared or not, is that project's
    expect(await access.attach('o', 'Beta/board')).toEqual({ ok: false, notAttachable: { ref: 'Beta/board', why: 'insideProject' } })
    // A session of p1 gets its project's apps, its root app among them, under their own names
    expect(hub.refsFor(session('w1', 'p1')).map((h) => h.server)).toEqual(['app-kit', 'app-notes'])
  })
})

/**
 * A name a session's agent has called never comes to mean another app (#1141): two projects with root apps of one id, the
 * second sorting first, must not take `app-kit` from the first.
 */
describe('stable app names (#1141)', () => {
  it('a name a session has seen stays with its app: a later app of the same id, sorting first, gets a name of its own', async () => {
    // Remembered across the hub's own life too, as the store keeps them
    const kept = new Map<string, Record<string, string>>()
    const names = { load: (id: string) => ({ ...(kept.get(id) ?? {}) }), save: (id: string, book: Record<string, string>) => void kept.set(id, { ...book }) }
    const projectName = (id: string) => projects.find((p) => p.id === id)?.name
    access.dispose()
    hub.dispose()
    hub = new SessionAppsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC,
      toolListWaitMs: 10_000,
      callJoinWaitMs: 300,
      names,
      projectName,
      onDemand: { attached: (id) => access.attached(id), allowed: (s, a) => access.allowed(s, a) },
    })
    access = newAccess()
    const assistant: AppSessionKey = { id: 'o', kind: 'orchestrator', projectId: null }
    sessions.set('o', assistant)
    w.plantRoot('p2', 'kit')
    w.rt.refresh()
    expect(await access.attach('o', 'Beta/kit')).toMatchObject({ ok: true, server: 'app-kit' })
    // Gone from the session for a while, the name stays with it: the user folder's own kit, given by the rule and sorting first, is named apart
    w.store.settings.setAppSetting('session_apps:o', '[]')
    access.dispose()
    access = newAccess()
    w.plant('user', 'kit')
    w.rt.refresh()
    expect(Object.fromEntries(hub.refsFor(assistant).map((h) => [h.server, h.ref.projectId]))).toEqual({ 'app-helper': null, 'app-kit-user': null })
    expect(await access.attach('o', 'Beta/kit')).toMatchObject({ ok: true, server: 'app-kit' })
    // A new hub (a host restart, a swap) reads the same names back
    const next = new SessionAppsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC, names, projectName, onDemand: { attached: (id) => access.attached(id), allowed: (s, a) => access.allowed(s, a) } })
    expect(Object.fromEntries(next.refsFor(assistant).map((h) => [h.server, h.ref.projectId]))).toEqual({ 'app-helper': null, 'app-kit': 'p2', 'app-kit-user': null })
    next.dispose()
  })

  /*
   * #1141: a name qualified by its project (`app-<id>-<project>`) or numbered stays unique. A name is no part of a tool's name
   * (the `app` tool takes it as an argument, #2231), so a long id or project name is kept whole
   */
  it('a qualified or numbered name keeps a long id whole, and stays unique by its number', async () => {
    const id = 'quarterly-planning-board-for-tea'
    expect(id).toHaveLength(32)
    projects[1]!.name = 'A project whose name goes on and on'
    access.dispose()
    hub.dispose()
    hub = new SessionAppsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC,
      projectName: (pid) => projects.find((p) => p.id === pid)?.name,
      onDemand: { attached: (sid) => access.attached(sid), allowed: (s, a) => access.allowed(s, a) },
    })
    access = newAccess()
    try {
      // The longest id: a user-folder app holds the plain name, and each root app the Assistant attaches is numbered
      w.plant('user', id)
      w.plantRoot('p1', id)
      w.plantRoot('p2', id)
      w.rt.refresh()
      const assistant: AppSessionKey = { id: 'o', kind: 'orchestrator', projectId: null }
      sessions.set('o', assistant)
      expect(await access.attach('o', `Alpha/${id}`)).toMatchObject({ ok: true })
      expect(await access.attach('o', `A project whose name goes on and on/${id}`)).toMatchObject({ ok: true })
      const longest = Object.fromEntries(hub.refsFor(assistant).map((h) => [h.server, h.ref.projectId]))
      expect(longest).toEqual({ 'app-helper': null, [`app-${id}`]: null, [`app-${id}-2`]: 'p1', [`app-${id}-3`]: 'p2' })
      // A shorter id, given by the rule to a session that already holds its plain name: qualified by its project's slug
      const shorter = 'kit-for-team'
      w.plant('user', shorter)
      w.rt.refresh()
      const own = session('w2', 'p2')
      expect(await access.attach('w2', shorter)).toMatchObject({ ok: true, server: `app-${shorter}` })
      w.plantRoot('p2', shorter)
      w.rt.refresh()
      const mine = hub.refsFor(own).map((h) => h.server)
      expect(mine).toContain('app-kit-for-team-a-project-whose-name-goe')
      expect(new Set(mine).size).toBe(mine.length)
    } finally {
      projects[1]!.name = 'Beta'
    }
  })
})
