import { find } from '../find.js'
import { APP_SERVER_PREFIX, appKeyOf, type ExternalAppInfo, isAssistantKind, sameApp } from '@cc/protocol'
import { unusableAs, type AppRef } from '../apps/external/runtime.js'
import { TOOL_LIST_WAIT_MS } from './app-call-bounds.js'
import type { AppSessionKey, OnDemandApps, SessionAppsHub } from './session-apps.js'
import { withTimeout } from '../timing.js'
import { listSetting } from '../dev-services/store/settings.js'
import { LinkedApps } from '../links/linked-apps.js'
import { matchProjects } from './project-match.js'
import type { ProjectChoice } from './project-lookup.js'

/**
 * Another project's app tools, on demand (#371 part A): `app` find and an `app` call. A session reaches further
 * than its own project's apps only while it needs to: it searches the apps it could attach, attaches one (its tools join this
 * session); an app not attached costs no context. Which app goes to which session (project, share
 * switch, consent, trust): apps/attaching.md "Which session gets which apps"; an untrusted project's apps attach nowhere, as
 * its repository's text could be the one asking. Decided here and asked again on every count of a session's apps; `auto` opens
 * project trust and pair consent through the caller-preset policy (#603), never sharing or remembered grants. The attachment is
 * kept per session in the store's settings table (a JSON list under one key), so it survives a host restart and the session's
 * resume, and lasts until the session is deleted. The app is unchanged: it runs where it lives, and every call
 * goes through the runtime's one path with the calling session recorded (§5). This module knows the runtime only through the
 * hub (`host-core-blind-to-apps`).
 */

/** One app a session attached itself — kept in the store, so it outlives the host process */
type Record_ = {
  projectId: string | null
  appId: string
  /** The server name chosen when it was attached (`app-<id>`, or `app-<id>-2` if that was taken) — fixed for the session */
  server: string
  /** Auto grants count only while the caller is auto; remembered and one-time grants retain their own lifetime. */
  consent: 'always' | 'once' | 'none' | 'auto'
  at: number
}

/** The part of the store this module uses — the generic settings table and part B's consent rows */
export type AppAccessStore = {
  settings: {
    appSetting(key: string): string | null
    setAppSetting(key: string, value: string): void
    deleteAppSetting(key: string): void
  }
  permissions: { getProjectConsent(from: string, to: string, kind: 'apps'): unknown }
}

/** Why an app is not attached, as an agent reads it; the MCP module words it (`ATTACH_TEXTS`, tools/app-call-texts.ts) */
export type AttachTexts = {
  cannotAttach: string
  attachNeedsProject: string
  appAmbiguous(id: string, refs: readonly string[]): string
  appProjectAmbiguous(project: string, choices: readonly ProjectChoice[]): string
}

export type AppAccessDeps = {
  hub: SessionAppsHub
  texts: AttachTexts
  /** The manager reads the calling session's preset at each boundary. */
  /** Whether the session's preset reaches another project with no card (`PRESET_ASKS.projectAccess`) */
  reachUnasked?(sessionId: string): boolean
  /** The project-trust gate (`ProjectRegistry.trustGate`, #2159) */
  trustGate(sessionId: string, projectId: string, boundary: string): string | null
  store: AppAccessStore
  /** The session as decision 4 sees it, or null for one that gets no apps at all (a session an app stood up) */
  session(sessionId: string): AppSessionKey | null
  projects(): readonly { id: string; name: string }[]
  /**
   * Asks the person for this pair of projects, unless an "always" is remembered (part B's
   * `ensureProjectAccess`): the consent card in the calling session, Allow once / Always / Deny.
   */
  ensureAccess(
    sessionId: string,
    toProjectId: string,
    what: { text: string; app: { appId: string; name: string }; machine?: { name: string; project: string } },
    signal?: AbortSignal,
  ): Promise<{ ok: true } | { ok: false; error: string }>
  /** How long to wait for an app's tool list when it is attached (the hub's own cap by default) */
  toolListWaitMs?: number
}

/** One app `app` find offers */
export type FoundApp = {
  /** What an `app` call takes: `<project name>/<app id>` for a project app, `<app id>` for a user-folder app */
  ref: string
  name: string
  /** The project it lives in, or null for the person's own folder */
  project: string | null
  /** The linked machine it runs on (#1938); absent for this computer's */
  machine?: string
  description: string
  /** The tool names the agent would get, if the app has listed them since the host started (finding starts no app) */
  tools: string[] | null
}

/**
 * Why an app cannot be attached to a session, which the app tool words: turned off here, the caller's project's own, in an
 * untrusted project, unable to run now (its status and the first line of its error), inside a project (to an Assistant), not shared
 */
export type NotAttachable =
  | { ref: string; why: 'off' | 'own' | 'untrusted' | 'insideProject' | 'notShared' | 'other' }
  | { ref: string; why: 'cannotRun'; status: string; error: string | null }

/** A refused attach: in words, no app of that name (the app tool says which are named like it), or one that cannot be attached */
export type AttachRefused = { ok: false; error: string } | { ok: false; unknown: true } | { ok: false; notAttachable: NotAttachable }

export type AttachOutcome = { ok: true; server: string; tools: string[]; already?: boolean } | AttachRefused


const KEY = (sessionId: string) => `session_apps:${sessionId}`
/**
 * A switch the person sets on one project app, stored as `app_<flag>:<project>/<app>` = `1` and absent when not set:
 *   shared  shared with their other projects (#371 part A), the runtime's `shared` dep
 *   off     turned off on this computer (#1938, docs/plans/remote-hub.md §13.7): the copy its project's checkout here
 *           carries of an app another computer runs, the runtime's `off` dep
 * A user-folder app has neither.
 */
export type AppFlag = 'shared' | 'off'

const FLAG_KEY = (flag: AppFlag, ref: { projectId: string; appId: string }) => `app_${flag}:${appKeyOf(ref)}`

export function readAppFlag(store: Pick<AppAccessStore['settings'], 'appSetting'>, flag: AppFlag, ref: AppRef): boolean {
  return ref.projectId !== null && store.appSetting(FLAG_KEY(flag, { projectId: ref.projectId, appId: ref.appId })) === '1'
}

export function writeAppFlag(store: Pick<AppAccessStore['settings'], 'setAppSetting' | 'deleteAppSetting'>, flag: AppFlag, ref: { projectId: string; appId: string }, on: boolean): void {
  if (on) store.setAppSetting(FLAG_KEY(flag, ref), '1')
  else store.deleteAppSetting(FLAG_KEY(flag, ref))
}

export class AppAccess implements OnDemandApps {
  /** session id → its attachments, read from the store once and written through */
  private cache = new Map<string, Record_[]>()
  private stopGone: () => void

  constructor(private deps: AppAccessDeps) {
    // A deleted session's attachments go with it — an asleep one keeps them (it attaches them again when it wakes)
    this.stopGone = deps.hub.onSessionGone((id) => this.forget(id))
  }

  // ── OnDemandApps (the hub asks these on every count) ──

  attached(sessionId: string): readonly { ref: AppRef; server: string }[] {
    return this.records(sessionId).map((r) => ({ ref: { projectId: r.projectId, appId: r.appId }, server: r.server }))
  }

  allowed(session: AppSessionKey, app: ExternalAppInfo): boolean {
    // The Assistant (#1205): a user-folder app, or a root app of a trusted project, and no other
    if (isAssistantKind(session.kind)) return app.projectId === null || (app.root === true && app.status !== 'untrusted')
    const from = session.projectId
    // Re-read on every count: the crossing was logged when the app was attached
    if (from === null || this.deps.trustGate(session.id, from, 'attaching apps')) return false
    // A user-folder app, or another project's root app (#1141, which took the user-folder app's place): no switch, no card
    if (app.projectId === null) return true
    // Another project's root app follows its project's trust (owner, #1141): never one of an untrusted project, even under auto
    if (app.root === true && app.projectId !== from) return app.status !== 'untrusted'
    if (app.projectId === from || app.shared !== true) return false
    const r = this.records(session.id).find((x) => sameApp(x, app))
    if (!r) return false
    // "Once" was this attachment's own answer; "always" holds only while the person keeps it (revoking detaches)
    return !!this.deps.reachUnasked?.(session.id) || r.consent === 'once' || !!this.deps.store.permissions.getProjectConsent(from, app.projectId, 'apps')
  }

  // ── Find and attach ──

  /**
   * Asks the session's linked hosts for the apps it may reach there (#1938), so `find` and `attach` name them: the hosts
   * that could not be asked, each with why
   */
  async refreshLinked(sessionId: string): Promise<{ name: string; why: string }[]> {
    return (await this.deps.hub.opts.linked?.refresh(sessionId))?.away ?? []
  }

  /** The apps it may reach, matched by the one find (design §4④) */
  find(sessionId: string, words?: readonly string[]): { ok: true; apps: FoundApp[] } | { ok: false; error: string } {
    const gate = this.gate(sessionId)
    if (!gate.ok) return gate
    const reachable = this.candidates(gate.session)
    const all = reachable.map((a) => this.describe(gate.session.id, a, reachable))
    return { ok: true, apps: find(words, all, (f) => [f.ref, f.name, f.project, f.description, ...(f.tools ?? [])]) }
  }

  async attach(sessionId: string, ref: string, signal?: AbortSignal): Promise<AttachOutcome> {
    const gate = this.gate(sessionId)
    if (!gate.ok) return gate
    const { session } = gate
    if (ref.includes('/')) await this.refreshLinked(sessionId)
    const already = this.deps.hub.refsFor(session)
    const named = this.resolve(session, ref)
    if (!named.ok) return named
    const app = named.app
    const target: AppRef = { projectId: app.projectId, appId: app.appId }
    const has = already.find((h) => sameApp(h.ref, target))
    if (has) return { ok: true, server: has.server, tools: await this.toolNames(sessionId, target), already: true }
    if (!this.candidates(session).some((a) => sameApp(a, app))) {
      return { ok: false, notAttachable: this.whyNot(session, app) }
    }

    let consent: Record_['consent'] = 'none'
    // A root app is reached the way a user-folder app is (#1141): no consent card
    if (app.projectId !== null && app.root !== true) {
      // One on a linked machine (#1938): the card names the machine, and its "always" is read as once (§13.4)
      const machine = this.linkedMachine(app.projectId)
      const res = await this.deps.ensureAccess(
        sessionId,
        app.projectId,
        { text: `use its app ${app.name ?? app.appId}`, app: { appId: app.appId, name: app.name ?? app.appId }, ...(machine ? { machine } : {}) },
        signal,
      )
      if (!res.ok) return res
      consent = this.deps.reachUnasked?.(sessionId) ? 'auto' : this.deps.store.permissions.getProjectConsent(session.projectId!, app.projectId, 'apps') ? 'always' : 'once'
      // The card showed the pair and the app, which stay what they were: whether the app is still shared is read on every count (`allowed`)
    }

    // A record the person's revoked "always" left hidden is replaced, not doubled
    const kept = this.records(sessionId).filter((r) => !(sameApp(r, app)))
    // Nor a name the session's book gives another app, one gone for the moment included (#1141): it gets that name back
    const inUse = [...this.deps.hub.refsFor(session).map((h) => h.server), ...kept.map((r) => r.server)]
    const server = this.deps.hub.claimAttachName(sessionId, target, inUse)
    this.save(sessionId, [...kept, { projectId: app.projectId, appId: app.appId, server, consent, at: Date.now() }])
    return { ok: true, server, tools: await this.toolNames(sessionId, target) }
  }

  /**
   * Forgets the attachments allowed with "Allow once" (owner decision 2026-10-11, #382). Turning the session tools off
   * takes every attachment away; when they come back, an "always" (still listed in Settings), a user-folder app (no
   * card) and nothing else return. "Once" was an answer for that moment, so it does not outlive the person switching
   * the set off.
   */
  dropOnce(sessionIds: Iterable<string>): void {
    for (const id of sessionIds) {
      const mine = this.records(id)
      const kept = mine.filter((r) => r.consent !== 'once')
      if (kept.length !== mine.length) this.save(id, kept)
    }
  }

  /**
   * A handoff's successor starts with the apps its original attached itself (#1638): each keeps its server name and its consent. What the
   * successor may use is still asked again on every count (`allowed`), under its own preset, trust and the person's consent: `always` against
   * the pair's consent, `auto` only while it is `auto`, `none` for an app of the person's own folder. A copy: the original keeps its own, which go
   * when it is deleted (`forget`). An "Allow once" answer was for the original's attachment alone (`dropOnce`), so it is copied only when
   * `keepOnce`: the original goes, and the copy is in effect a move. Otherwise the successor attaches it again and the person is asked. An
   * attachment this build cannot read is not copied: a consent it cannot read grants nothing here. Returns the refs of the ones left behind.
   */
  carry(from: string, to: string, keepOnce: boolean): string[] {
    const mine = this.records(from)
    const left = keepOnce ? [] : mine.filter((r) => r.consent === 'once')
    const copy = mine.filter((r) => !left.includes(r))
    if (copy.length > 0) this.save(to, copy)
    return left.map((r) => this.refOf(r))
  }

  /** What this session attached itself and may use now, as `app` find names it and the server its tools come under — the handoff note lists them */
  held(sessionId: string): { ref: string; server: string }[] {
    return this.seen(sessionId).filter((x) => x.usable).map((x) => ({ ref: x.ref, server: x.server }))
  }

  /** What this session attached itself and cannot use now (a consent that does not apply to it, a project no longer trusted), by ref */
  notHeld(sessionId: string): string[] {
    return this.seen(sessionId).filter((x) => !x.usable).map((x) => x.ref)
  }

  private seen(sessionId: string): { ref: string; server: string; usable: boolean }[] {
    const session = this.deps.session(sessionId)
    const have = session ? this.deps.hub.refsFor(session) : []
    return this.records(sessionId).map((r) => ({ ref: this.refOf(r), server: r.server, usable: have.some((h) => h.server === r.server) }))
  }

  /** The apps this session attached itself, as `app` find names them — for the tool texts */
  attachedRefs(sessionId: string): string[] {
    return this.records(sessionId).map((r) => this.refOf(r))
  }

  /**
   * The records changed behind this module (#1141: an app moved into a project carries its attachments to its new key,
   * and the Assistant's to an attachment of its own, #1205): read them again.
   */
  reload(): void {
    this.cache.clear()
  }

  dispose(): void {
    this.stopGone()
  }

  // ── Inside ──

  private gate(sessionId: string): { ok: true; session: AppSessionKey } | { ok: false; error: string } {
    const session = this.deps.session(sessionId)
    if (!session) return { ok: false, error: this.deps.texts.cannotAttach }
    // The Assistant attaches the root apps (#1205): it has no project whose trust would gate it
    if (isAssistantKind(session.kind)) return { ok: true, session }
    if (session.projectId === null) return { ok: false, error: this.deps.texts.attachNeedsProject }
    const untrusted = this.deps.trustGate(sessionId, session.projectId, 'attaching apps')
    return untrusted ? { ok: false, error: untrusted } : { ok: true, session }
  }

  /**
   * What this session could attach now: shared apps and root apps (#1141) of other trusted projects, and user-folder apps,
   * minus what it has. The Assistant's (#1205): the root apps and user-folder apps, never a project's inner app.
   */
  private candidates(session: AppSessionKey): ExternalAppInfo[] {
    const have = this.deps.hub.refsFor(session)
    const assistant = isAssistantKind(session.kind)
    return this.deps.hub
      .appsOf(session.id)
      // An untrusted project's apps attach nowhere, auto included (owner, #1141)
      .filter((a) => unusableAs(a) === null)
      .filter((a) => a.projectId === null || (assistant ? a.root === true : a.projectId !== session.projectId && (a.shared === true || a.root === true)))
      .filter((a) => !have.some((h) => sameApp(h.ref, a)))
      .sort((x, y) => this.refOf(x).localeCompare(this.refOf(y)))
  }

  private whyNot(session: AppSessionKey, app: ExternalAppInfo): NotAttachable {
    const ref = this.refOf(app)
    if (app.off === true) return { ref, why: 'off' }
    if (app.projectId !== null && app.projectId === session.projectId) return { ref, why: 'own' }
    if (app.status === 'untrusted') return { ref, why: 'untrusted' }
    if (unusableAs(app) !== null) return { ref, why: 'cannotRun', status: app.status, error: app.error ? (app.error.split('\n')[0] ?? '') : null }
    if (isAssistantKind(session.kind) && app.projectId !== null && app.root !== true) return { ref, why: 'insideProject' }
    if (app.projectId !== null && app.shared !== true && app.root !== true) return { ref, why: 'notShared' }
    return { ref, why: 'other' }
  }

  private resolve(session: AppSessionKey, ref: string): { ok: true; app: ExternalAppInfo } | AttachRefused {
    const sessionId = session.id
    const want = ref.trim()
    const all = this.deps.hub.appsOf(sessionId)
    const slash = want.lastIndexOf('/')
    let app: ExternalAppInfo | undefined
    if (slash === -1) {
      const id = want.startsWith(APP_SERVER_PREFIX) && !all.some((a) => a.appId === want) ? want.slice(APP_SERVER_PREFIX.length) : want
      /*
       * An app by its id alone, while no other app it can use has that id (design §12, two shared apps with one id): two that do are
       * named "project/app", and the call is refused with both. A user-folder app has no project to be named by, so its id alone
       * names it (provisional, owner question). One it cannot use is still found by its id, so the refusal says why
       */
      const have = this.deps.hub.refsFor(session)
      const usable = this.candidates(session)
      const named = all.filter((a) => a.appId === id)
      const mine = named.filter((a) => usable.some((u) => sameApp(u, a)) || have.some((h) => sameApp(h.ref, a)))
      const userFolder = mine.find((a) => a.projectId === null)
      if (mine.length > 1 && !userFolder) {
        return { ok: false, error: this.deps.texts.appAmbiguous(id, mine.map((a) => this.refOf(a))) }
      }
      app = userFolder ?? mine[0] ?? (named.length === 1 ? named[0] : undefined)
    } else {
      const project = want.slice(0, slash).trim()
      const id = want.slice(slash + 1).trim()
      /*
       * A project here first, as before; else one of a linked machine's that has an app this session may reach (#1938), named
       * as a start names it (`matchProjects`): `<machine>/<project>`, its qualified id, or its name alone when no other machine has one
       */
      const p = this.deps.projects().find((x) => x.id === project) ?? this.deps.projects().find((x) => x.name === project)
      const there = p ? [] : matchProjects(project, this.deps.hub.opts.linked?.projects(sessionId) ?? [])
      if (there.length > 1) {
        return { ok: false, error: this.deps.texts.appProjectAmbiguous(project, there.map((t) => ({ name: t.name, id: t.id, machine: t.machine }))) }
      }
      const projectId = p?.id ?? there[0]?.id
      app = projectId ? all.find((a) => a.projectId === projectId && a.appId === id) : undefined
    }
    if (!app) return { ok: false, unknown: true }
    return { ok: true, app }
  }

  private match(mine: Record_[], ref: string): Record_ | undefined {
    return mine.find((r) => r.server === ref || this.refOf(r) === ref || (r.projectId !== null && appKeyOf(r.projectId, r.appId) === ref)) ?? mine.find((r) => r.appId === ref)
  }

  /** `among`: the apps it is listed with; it is named "project/app" only when another of them has its id (design §12) */
  private describe(sessionId: string, a: ExternalAppInfo, among: readonly ExternalAppInfo[]): FoundApp {
    const known = this.deps.hub.knownTools(sessionId, { projectId: a.projectId, appId: a.appId })
    const there = this.linkedMachine(a.projectId)
    const line = (a.description ?? '').split('\n')[0]!.trim()
    return {
      ref: among.some((x) => x.appId === a.appId && !sameApp(x, a)) ? this.refOf(a) : a.appId,
      name: a.name ?? a.appId,
      project: a.projectId === null ? null : (there?.project ?? this.projectName(a.projectId)),
      ...(there ? { machine: there.name } : {}),
      description: line.length > 140 ? `${line.slice(0, 139)}…` : line,
      tools: known ? known.map((t) => t.name) : null,
    }
  }

  private refOf(a: { projectId: string | null; appId: string }): string {
    return a.projectId === null ? a.appId : `${this.projectName(a.projectId)}/${a.appId}`
  }

  /** A project's name as an agent writes it: a linked machine's as `<machine>/<project>` (#1938), which `resolve` reads back */
  private projectName(id: string): string {
    return this.deps.projects().find((p) => p.id === id)?.name ?? (LinkedApps.owns({ projectId: id }) ? this.deps.hub.opts.linked?.label(id) : undefined) ?? id
  }

  /** A linked machine's project (#1938): the machine's name and the project's there, as last listed */
  private linkedMachine(projectId: string | null): { name: string; project: string } | undefined {
    const label = projectId !== null && LinkedApps.owns({ projectId }) ? this.deps.hub.opts.linked?.label(projectId) : undefined
    const slash = label?.indexOf('/') ?? -1
    return label && slash > 0 ? { name: label.slice(0, slash), project: label.slice(slash + 1) } : undefined
  }

  /** The app's agent tools for the tool result — started here if never listed, within the hub's cap; empty on failure */
  private async toolNames(sessionId: string, ref: AppRef): Promise<string[]> {
    const known = this.deps.hub.knownTools(sessionId, ref)
    if (known) return known.map((t) => t.name)
    try {
      return (await withTimeout(this.deps.hub.listTools(sessionId, ref), this.deps.toolListWaitMs ?? TOOL_LIST_WAIT_MS, 'Its tool list')).map((t) => t.name)
    } catch {
      return []
    }
  }

  private records(sessionId: string): Record_[] {
    let r = this.cache.get(sessionId)
    if (!r) {
      r = this.stored(sessionId).read()
      this.cache.set(sessionId, r)
    }
    return r
  }

  private save(sessionId: string, list: Record_[]): void {
    this.cache.set(sessionId, list)
    this.stored(sessionId).write(list)
  }

  /**
   * The session's row, read and rewritten by more than one build (#384, `listSetting`): an attachment this build cannot
   * read (a consent a newer build added) is not used, a consent that cannot be read granting nothing, and is kept when
   * the list is written back
   */
  private stored(sessionId: string) {
    return listSetting<Record_>(this.deps.store.settings, KEY(sessionId), isUsableRecord)
  }

  private forget(sessionId: string): void {
    this.cache.delete(sessionId)
    this.deps.store.settings.deleteAppSetting(KEY(sessionId))
  }
}

/** An element of the stored list this build can use — anything else is not trusted (the row is ours, but a hand edit or a newer build is possible) */
function isUsableRecord(x: Record<string, unknown>): boolean {
  return (
    (typeof x.projectId === 'string' || x.projectId === null) &&
    typeof x.appId === 'string' &&
    typeof x.server === 'string' &&
    x.server.startsWith(APP_SERVER_PREFIX) &&
    (x.consent === 'always' || x.consent === 'once' || x.consent === 'none' || x.consent === 'auto')
  )
}
