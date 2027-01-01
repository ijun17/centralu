import { readFileSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as kit from '../runtime/test-helpers.js'
import { MANIFEST_FILE } from '../rules/manifest.js'
import { MiniappAccess, type MiniappAccessStore } from './miniapp-access.js'
import type { Obj } from '../../kernel/json-value.js'
import type { MiniappSessionKey } from './session-key.js'
import { SessionMiniappsHub } from './session-miniapps.js'
import { attachWorld, type AttachWorld } from './session-miniapps.test-helpers.js'
import { APP_CALL_TEXTS, ATTACH_TEXTS, RUN_STATUS_SPEC } from '../../tools/app-call-texts.js'
import { PROJECT_HELPERS } from '../../projects/projects.test-helpers.js'

let w: AttachWorld
let hub: SessionMiniappsHub
let access: MiniappAccess
const projects = [
  { id: 'p1', name: 'Alpha', trusted: true },
  { id: 'p2', name: 'Beta', trusted: true },
]
const sessions = new Map<string, MiniappSessionKey>()

const session = (id: string, projectId: string | null): MiniappSessionKey => {
  const key: MiniappSessionKey = { id, kind: 'worker', projectId }
  sessions.set(id, key)
  return key
}

function newAccess(boundaryOpen?: () => boolean): MiniappAccess {
  const store: MiniappAccessStore = {
    settings: {
      appSetting: (k) => w.store.settings.appSetting(k),
      setAppSetting: (k, v) => w.store.settings.setAppSetting(k, v),
      deleteAppSetting: (k) => w.store.settings.deleteAppSetting(k),
      list: <T extends object>(key: string, has: (x: Obj) => boolean) => w.store.settings.list<T>(key, has),
    },
  }
  return new MiniappAccess({
    hub,
    texts: ATTACH_TEXTS,
    store,
    ...(boundaryOpen ? { boundaryOpen } : {}),
    trustGate: (_id, projectId) => (projects.find((p) => p.id === projectId)?.trusted || boundaryOpen?.() ? null : `Project "${projectId}" is not trusted`),
    session: (id) => sessions.get(id) ?? null,
    projects: () => projects,
    matchProjects: PROJECT_HELPERS.matchProjects,
  })
}

beforeEach(() => {
  w = attachWorld(kit)
  w.trust.p2 = true
  w.plant('p1', 'notes')
  w.plantRoot('p2', 'board')
  w.plant('p2', 'secret')
  w.plant('itself', 'helper')
  w.rt.refresh()
  sessions.clear()
  hub = new SessionMiniappsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC,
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
  it("lists other projects' root apps, never another project's inner app nor this project's own", () => {
    session('w1', 'p1')
    expect(refs('w1')).toEqual(['board', 'helper'])
  })

  it("does not list a root app of a project the person has not trusted — it does not run there either", () => {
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
    expect(access.find('o')).toEqual({ ok: false, error: 'Only a session in a project can attach Centralu mini apps from other projects.' })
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
    expect(a.current().map((x) => [x.server, x.name])).toEqual([['app-notes', 'notes'], ['app-board', 'board']])
    expect((await a.tools('app-board')).map((t) => t.name).sort()).toEqual(['echo', 'hold', 'peek', 'poke', 'run_status'])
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
    expect(w.records('board-p2').find((r) => r.t === 'start')).toMatchObject({ cwd: expect.stringMatching(new RegExp(`\\${sep}p2$`)) })
  })

  it("names an app from another project apart from this project's own app of the same id", async () => {
    w.plant('p1', 'board')
    w.rt.refresh()
    const a = hub.attach(session('w1', 'p1'))
    expect(await access.attach('w1', 'Beta/board')).toMatchObject({ ok: true, server: 'app-board-2' })
    expect(a.current().map((x) => x.server)).toEqual(['app-board', 'app-notes', 'app-board-2'])
  })

  it("never gives a name the session saw another app under, even while that app is gone for a moment", async () => {
    w.plant('p1', 'board')
    w.rt.refresh()
    const key = session('w1', 'p1')
    const names = () => hub.refsFor(key).map((h) => [h.server, h.ref.projectId])
    expect(names()).toEqual([['app-board', 'p1'], ['app-notes', 'p1']])
    const manifest = join(w.roots.p1, '.centralu', 'miniapps', 'board', MANIFEST_FILE)
    const good = readFileSync(manifest, 'utf8')
    writeFileSync(manifest, '{ not json')
    w.rt.refresh()
    expect(names()).toEqual([['app-notes', 'p1']])

    expect(await access.attach('w1', 'Beta/board')).toMatchObject({ ok: true, server: 'app-board-2' })
    writeFileSync(manifest, good)
    w.rt.refresh()
    expect(names()).toEqual([['app-board', 'p1'], ['app-notes', 'p1'], ['app-board-2', 'p2']])
    expect(await access.attach('w1', 'Beta/board')).toMatchObject({ ok: true, already: true, server: 'app-board-2' })
  })

  it("a root app of a project of its own attaches without a card", async () => {
    const a = hub.attach(session('w1', 'p1'))
    expect(await access.attach('w1', 'helper')).toMatchObject({ ok: true, server: 'app-helper' })
    expect(a.current().map((x) => x.server)).toEqual(['app-notes', 'app-helper'])
  })

  it("refuses another project's inner app, an earlier build's share switch on or not, as one only its own project's sessions use", async () => {
    session('w1', 'p1')
    const refused = { ok: false, notAttachable: { ref: 'Beta/secret', why: 'insideProject' } }
    expect(await access.attach('w1', 'Beta/secret')).toEqual(refused)
    w.store.settings.setAppSetting('app_shared:p2/secret', '1')
    w.rt.refresh()
    expect(await access.attach('w1', 'Beta/secret')).toEqual(refused)
  })

  it.each(['always', 'once', 'auto'])("an inner app an earlier build attached under a card's %s is not given to the session", async (consent) => {
    const kept = { projectId: 'p2', appId: 'secret', server: 'app-secret', consent, at: 1 }
    w.store.settings.setAppSetting('session_miniapps:w1', JSON.stringify([kept]))
    const key = session('w1', 'p1')
    expect(access.attached('w1')).toEqual([])
    expect(hub.refsFor(key).map((h) => h.server)).toEqual(['app-notes'])
  })
})

describe('how long an attachment lasts', () => {
  it('an attachment stored with a consent this build does not know grants nothing, and is kept through an attach', async () => {
    session('w1', 'p1')
    const newer = { projectId: 'p2', appId: 'secret', server: 'app-secret', consent: 'standing' }
    w.store.settings.setAppSetting('session_miniapps:w1', JSON.stringify([newer]))
    access.dispose()
    access = newAccess()
    expect(access.attached('w1')).toEqual([])

    await access.attach('w1', 'Beta/board')
    expect(access.attached('w1')).toEqual([{ ref: { projectId: 'p2', appId: 'board' }, server: 'app-board' }])
    expect(JSON.parse(w.store.settings.appSetting('session_miniapps:w1')!)).toContainEqual(newer)
  })

  it('a handoff copies the attachments, not one an earlier build kept under a card', () => {
    session('w1', 'p1')
    const root = { projectId: 'p2', appId: 'board', server: 'app-board', consent: 'none', at: 1 }
    const once = { projectId: 'm1.p9', appId: 'far', server: 'app-far', consent: 'once', at: 1 }
    w.store.settings.setAppSetting('session_miniapps:w1', JSON.stringify([root, once]))
    access.dispose()
    access = newAccess()
    access.carry('w1', 'w2')
    expect(access.attached('w2')).toEqual([{ ref: { projectId: 'p2', appId: 'board' }, server: 'app-board' }])
    expect(access.attached('w1')).toEqual([{ ref: { projectId: 'p2', appId: 'board' }, server: 'app-board' }])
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

describe('a project that is an app (#1141)', () => {
  it("another project's root app is found and attached without a card, and its tools work", async () => {
    w.plantRoot('p2', 'kanban')
    w.rt.refresh()
    const a = hub.attach(session('w1', 'p1'))
    expect(refs('w1')).toEqual(['kanban', 'helper'])
    expect(await access.attach('w1', 'Beta/kanban')).toMatchObject({ ok: true, server: 'app-kanban' })
    expect((await a.call('app-kanban', 'poke', { to: 1 })).isError).toBe(false)
    expect(await access.attach('w1', 'kanban')).toMatchObject({ ok: true, already: true, server: 'app-kanban' })
  })

  it("an untrusted project's apps, root and inner alike, attach nowhere, not even under auto: no other session, not the Assistant, not its own project's session", async () => {
    w.trust.p2 = false
    w.plantRoot('p2', 'kanban')
    w.rt.refresh()
    access.dispose()
    hub.dispose()
    hub = new SessionMiniappsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC,
      toolListWaitMs: 10_000,
      callJoinWaitMs: 300,
      onDemand: { attached: (id) => access.attached(id), allowed: (s, a) => access.allowed(s, a) },
    })
    access = newAccess(() => true)
    session('w1', 'p1')
    expect(refs('w1')).toEqual(['helper'])
    expect(await access.attach('w1', 'Beta/kanban')).toEqual({ ok: false, notAttachable: { ref: 'Beta/kanban', why: 'untrusted' } })
    const assistant: MiniappSessionKey = { id: 'o', kind: 'orchestrator', projectId: null }
    sessions.set('o', assistant)
    expect(refs('o')).toEqual(['helper'])
    expect(await access.attach('o', 'Beta/kanban')).toEqual({ ok: false, notAttachable: { ref: 'Beta/kanban', why: 'untrusted' } })
    expect(hub.refsFor(assistant)).toEqual([])
    expect(hub.reach(assistant, { projectId: 'p2', appId: 'kanban' })).toMatchObject({ reachable: false, reason: 'untrusted' })
    expect(hub.refsFor(session('w2', 'p2')).map((h) => h.server)).toEqual([])
    expect(hub.reach(session('w2', 'p2'), { projectId: 'p2', appId: 'kanban' })).toMatchObject({ reachable: false, reason: 'untrusted' })
  })

  it("a mini app of the session's own project is given, never attached, and an inner one of another project is out of reach before its trust is looked at", () => {
    w.plantRoot('p1', 'kit')
    w.trust.p2 = false
    w.rt.refresh()
    const own = w.rt.list().find((a) => a.projectId === 'p1' && a.appId === 'kit')!
    expect(access.allowed(session('w1', 'p1'), own)).toBe(false)
    expect(access.allowed(session('w2', 'p2'), own)).toBe(true)
    expect(hub.reach({ id: 'o', kind: 'orchestrator', projectId: null }, { projectId: 'p2', appId: 'secret' })).toEqual({ reachable: false, reason: 'other-project' })
  })

  it('one of the session\'s own project that cannot run is refused with its reason, not as attached already (#3630)', async () => {
    w.plant('p1', 'broken', ['--mode', 'crash-on-start'])
    w.rt.refresh()
    session('w1', 'p1')
    for (let i = 0; i < 3; i++) await w.rt.tools({ projectId: 'p1', appId: 'broken' }).catch(() => {})
    expect(await access.attach('w1', 'broken')).toMatchObject({ ok: false, notAttachable: { why: 'cannotRun', status: 'failed', error: expect.stringContaining('exited before it was ready') } })
  })

  it('attaching starts nothing', async () => {
    session('w1', 'p1')
    expect(await access.attach('w1', 'Beta/board')).toMatchObject({ ok: true })
    expect(w.rt.list().find((a) => a.appId === 'board')?.status).toBe('stopped')
  })

  it("another project's root mini app a session has not attached: what stops it is said, and only then that it is not attached", () => {
    w.plantRoot('p2', 'kanban')
    w.rt.refresh()
    const kanban = { projectId: 'p2', appId: 'kanban' }
    expect(hub.reach(session('w1', 'p1'), kanban)).toEqual({ reachable: false, reason: 'other-project' })
    expect(hub.reach({ ...session('w1', 'p1'), only: { projectId: 'p1', appId: 'kit' } }, kanban)).toEqual({ reachable: false, reason: 'unavailable' })
    w.trust.p2 = false
    w.rt.refresh()
    expect(hub.reach(session('w1', 'p1'), kanban)).toEqual({ reachable: false, reason: 'untrusted' })
    expect(hub.reach(session('w1', 'p1'), { projectId: 'p2', appId: 'secret' })).toEqual({ reachable: false, reason: 'other-project' })
  })

  it('two root apps of one id: the id alone is refused, naming each by a ref that attaches it', async () => {
    w.plantRoot('p1', 'kit')
    w.plantRoot('p2', 'kit')
    w.rt.refresh()
    sessions.set('o', { id: 'o', kind: 'orchestrator', projectId: null })
    expect(await access.attach('o', 'kit')).toEqual({ ok: false, error: 'More than one Centralu mini app is called "kit": Alpha/kit, Beta/kit. Name it as project/name.' })
    expect(await access.attach('o', 'Alpha/kit')).toMatchObject({ ok: true })
    expect(await access.attach('o', 'Beta/kit')).toMatchObject({ ok: true })
    expect(await access.attach('o', 'kit')).toEqual({ ok: false, error: 'More than one Centralu mini app is called "kit": Alpha/kit, Beta/kit. Name it as project/name.' })
  })

  it("the Assistant is given no app and attaches a root app itself, never a project's inner app; its own project's sessions get it; two of one id are named apart", async () => {
    w.plantRoot('p1', 'kit')
    w.plantRoot('p2', 'kit')
    w.rt.refresh()
    const assistant: MiniappSessionKey = { id: 'o', kind: 'orchestrator', projectId: null }
    sessions.set('o', assistant)
    expect(hub.refsFor(assistant)).toEqual([])
    expect(hub.reach(assistant, { projectId: 'p2', appId: 'kit' })).toEqual({ reachable: true })
    expect(refs('o')).toEqual(['Alpha/kit', 'Beta/kit', 'helper'])
    expect(await access.attach('o', 'Alpha/kit')).toMatchObject({ ok: true, server: 'app-kit' })
    expect(await access.attach('o', 'Beta/kit')).toMatchObject({ ok: true, server: 'app-kit-2' })
    expect(await access.attach('o', 'Alpha/kit')).toMatchObject({ ok: true, server: 'app-kit', already: true })
    expect(hub.refsFor(assistant).map((h) => [h.server, h.ref.projectId])).toEqual([
      ['app-kit', 'p1'],
      ['app-kit-2', 'p2'],
    ])
    expect(await access.attach('o', 'Beta/secret')).toEqual({ ok: false, notAttachable: { ref: 'Beta/secret', why: 'insideProject' } })
    expect(hub.refsFor(session('w1', 'p1')).map((h) => h.server)).toEqual(['app-kit', 'app-notes'])
  })
})

describe('stable app names (#1141)', () => {
  it('a name a session has seen stays with its app: a later app of the same id, sorting first, gets a name of its own', async () => {
    const kept = new Map<string, Record<string, string>>()
    const names = { load: (id: string) => ({ ...(kept.get(id) ?? {}) }), save: (id: string, book: Record<string, string>) => void kept.set(id, { ...book }) }
    const projectName = (id: string) => projects.find((p) => p.id === id)?.name
    access.dispose()
    hub.dispose()
    hub = new SessionMiniappsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC,
      toolListWaitMs: 10_000,
      callJoinWaitMs: 300,
      names,
      projectName,
      onDemand: { attached: (id) => access.attached(id), allowed: (s, a) => access.allowed(s, a) },
    })
    access = newAccess()
    const assistant: MiniappSessionKey = { id: 'o', kind: 'orchestrator', projectId: null }
    sessions.set('o', assistant)
    w.plantRoot('p2', 'kit')
    w.rt.refresh()
    expect(await access.attach('o', 'Beta/kit')).toMatchObject({ ok: true, server: 'app-kit' })
    w.store.settings.setAppSetting('session_miniapps:o', '[]')
    access.dispose()
    access = newAccess()
    w.plantRoot('p1', 'kit')
    w.rt.refresh()
    expect(await access.attach('o', 'Alpha/kit')).toMatchObject({ ok: true, server: 'app-kit-2' })
    expect(await access.attach('o', 'Beta/kit')).toMatchObject({ ok: true, server: 'app-kit' })
    const next = new SessionMiniappsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC, names, projectName, onDemand: { attached: (id) => access.attached(id), allowed: (s, a) => access.allowed(s, a) } })
    expect(Object.fromEntries(next.refsFor(assistant).map((h) => [h.server, h.ref.projectId]))).toEqual({ 'app-kit': 'p2', 'app-kit-2': 'p1' })
    next.dispose()
  })

  it('a qualified or numbered name keeps a long id whole, and stays unique by its number', async () => {
    const id = 'quarterly-planning-board-for-tea'
    expect(id).toHaveLength(32)
    projects[1]!.name = 'A project whose name goes on and on'
    access.dispose()
    hub.dispose()
    hub = new SessionMiniappsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC,
      projectName: (pid) => projects.find((p) => p.id === pid)?.name,
      onDemand: { attached: (sid) => access.attached(sid), allowed: (s, a) => access.allowed(s, a) },
    })
    access = newAccess()
    try {
      w.plantRoot('p1', id)
      w.plantRoot('p2', id)
      w.rt.refresh()
      const assistant: MiniappSessionKey = { id: 'o', kind: 'orchestrator', projectId: null }
      sessions.set('o', assistant)
      expect(await access.attach('o', `Alpha/${id}`)).toMatchObject({ ok: true })
      expect(await access.attach('o', `A project whose name goes on and on/${id}`)).toMatchObject({ ok: true })
      const longest = Object.fromEntries(hub.refsFor(assistant).map((h) => [h.server, h.ref.projectId]))
      expect(longest).toEqual({ [`app-${id}`]: 'p1', [`app-${id}-2`]: 'p2' })
      const shorter = 'kit-for-team'
      w.plant('itself', shorter)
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
