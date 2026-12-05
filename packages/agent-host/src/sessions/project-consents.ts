import type { ProjectConsent, ProjectConsentKind } from '@cc/protocol'
import type { DelegationHost } from './delegation-host.js'
import type { SessionTrashHost } from './session-trash.js'
import { listedProject } from './listed-project.js'

/** The cross-project gate's refusals an agent reads, which the MCP module words (`CONSENT_TEXTS`, tools/project-texts.ts) */
export type ConsentTexts = {
  callerGone: string
  projectGone: string
  /** The person's answer to a cross-project card (#371), for a project here or on a linked machine: denied, or withdrawn (null) */
  reachAnswer(from: string, to: { project: string; machine?: string }, decision: 'deny' | null): string
}

/**
 * What the cross-project consents reach of the session manager (#428), typed as the manager declares each member. The
 * manager builds it with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type ProjectConsentsHost = Pick<DelegationHost, 'hostCards' | 'emit' | 'meta' | 'store'> & { readonly consentTexts: ConsentTexts } &
  Pick<SessionTrashHost, 'appsHub'>

/**
 * Whether a session of one project may reach another (#371): the person's card, a remembered "always" for the pair,
 * the list Settings shows and its revoke. Moved out of the session manager as it was (#428); what it reaches of the
 * manager is `ProjectConsentsHost`.
 */
export class ProjectConsents {
  /** A session outside any project allowed into a project, `<session>><project>`: its card comes the first time only (design §12) */
  private readonly projectless = new Set<string>()

  constructor(private readonly host: ProjectConsentsHost) {}

  /** Whether `ensureProjectAccess` passes now without a card: the same project, a remembered "always", or a projectless session's first card answered */
  given(callerSessionId: string, toProjectId: string, access: ProjectConsentKind, machine: boolean): boolean {
    if (machine) return false
    const fromId = this.host.meta.get(callerSessionId)?.projectId
    if (fromId === undefined) return false
    if (fromId === null) return this.projectless.has(`${callerSessionId}>${toProjectId}`)
    return fromId === toProjectId || !!this.host.store.permissions.getProjectConsent(fromId, toProjectId, access)
  }

  /**
   * Whether a session of one project may reach another (#371): 'apps', another project's app tools. Same project needs no consent. A remembered "always" for
   * the pair and kind passes at once; otherwise a card stands in the calling session (the same slot as an approval,
   * so it waits behind one already up) until the person answers or `signal` fires.
   *
   *   allow once   passes this call only
   *   always       remembered for (caller's project, target, kind) — listed and revoked in Settings
   *   deny         refused, and not remembered: the next call asks again, like a denied approval
   *
   * The refusal is worded for the model that called: what happened and that it should not retry on its own.
   */
  async ensureProjectAccess(
    callerSessionId: string,
    toProjectId: string,
    access: ProjectConsentKind,
    what: { text: string; app?: { appId: string; name: string }; session?: { id: string; name: string }; machine?: { name: string; project: string } },
    signal?: AbortSignal,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const caller = this.host.meta.get(callerSessionId)
    if (!caller) return { ok: false, error: this.host.consentTexts.callerGone }
    const fromId = caller.projectId
    if (fromId === toProjectId) return { ok: true }
    const projects = this.host.store.projects.listProjects()
    // A session outside any project is asked as itself, once per project (design §12)
    const from = fromId ? projects.find((p) => p.id === fromId) : { id: '', name: caller.name }
    if (from && what.machine) return this.ensureLinkedAccess(callerSessionId, from, toProjectId, access, { ...what, machine: what.machine }, signal)
    const to = projects.find((p) => p.id === toProjectId)
    if (!from || !to) return { ok: false, error: this.host.consentTexts.projectGone }
    if (this.given(callerSessionId, toProjectId, access, false)) return { ok: true }
    const decision = await this.host.hostCards.askHost(
      callerSessionId,
      {
        kind: 'project_access',
        access,
        from: { id: from.id, name: from.name },
        // Said on the card (#382): the selected session there follows its trust, so the person should know before allowing
        to: { id: to.id, name: to.name, trusted: to.trusted },
        text: what.text,
        ...(what.app ? { app: what.app } : {}),
        ...(what.session ? { session: what.session } : {}),
      },
      signal,
    )
    // Either project may have been removed while the card stood: nothing is remembered for a pair that no longer exists
    const both = this.host.store.projects.listProjects()
    if (decision !== null && ((fromId && !both.some((p) => p.id === fromId)) || !both.some((p) => p.id === toProjectId))) {
      return { ok: false, error: this.host.consentTexts.projectGone }
    }
    if (!fromId && (decision === 'always' || decision === 'allow')) {
      this.projectless.add(`${callerSessionId}>${toProjectId}`)
      return { ok: true }
    }
    if (fromId && decision === 'always') {
      this.host.store.permissions.setProjectConsent(fromId, toProjectId, access)
      this.host.emit({ type: 'project_consents_changed' })
      return { ok: true }
    }
    if (decision === 'allow') return { ok: true }
    return { ok: false, error: this.host.consentTexts.reachAnswer(from.name, { project: to.name }, decision === 'deny' ? 'deny' : null) }
  }

  /**
   * The same card for a project on a linked machine (#1938, docs/plans/remote-hub.md §13.4): it
   * names the machine, and "always" is read as allow once, since a remembered consent is a row tied to two projects of
   * this computer
   */
  private async ensureLinkedAccess(
    callerSessionId: string,
    from: { id: string; name: string },
    toProjectId: string,
    access: ProjectConsentKind,
    what: { text: string; app?: { appId: string; name: string }; machine: { name: string; project: string } },
    signal?: AbortSignal,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const decision = await this.host.hostCards.askHost(
      callerSessionId,
      {
        kind: 'project_access',
        access,
        from: { id: from.id, name: from.name },
        to: { id: toProjectId, name: what.machine.project, machine: what.machine.name },
        text: what.text,
        ...(what.app ? { app: what.app } : {}),
      },
      signal,
    )
    if (decision === 'allow' || decision === 'always') return { ok: true }
    return { ok: false, error: this.host.consentTexts.reachAnswer(from.name, { project: what.machine.project, machine: what.machine.name }, decision === 'deny' ? 'deny' : null) }
  }

  /**
   * Every remembered cross-project consent, with the projects' names as they are now (#371, Settings). A 'delegate' row an older build kept
   * lets nothing now (a session starts only in its own project, owner 12-05 B-21), so it is not listed
   */
  projectConsents(): ProjectConsent[] {
    const name = this.host.store.projects.nameById()
    return this.host.store.permissions.listProjectConsents().filter((c) => c.kind !== 'delegate').map((c) => ({ ...c, fromName: listedProject(c.fromProjectId, name), toName: listedProject(c.toProjectId, name) }))
  }

  /**
   * Revokes one remembered consent (#371) — the next reach asks again. A delegation already running is left to finish,
   * and so is an ask already sent as mail to a busy session: the consent held when it was sent (docs/plans/mailbox.md §10.6.2)
   */
  revokeProjectConsent(fromProjectId: string, toProjectId: string, kind: ProjectConsentKind): void {
    if (!this.host.store.permissions.forgetProjectConsent(fromProjectId, toProjectId, kind)) return
    this.host.emit({ type: 'project_consents_changed' })
    // Apps attached under that "always" step back now (#371 part A): the sessions recount, and the app is gone from them
    if (kind === 'apps') this.host.appsHub?.rt.appSettingsChanged()
  }
}
