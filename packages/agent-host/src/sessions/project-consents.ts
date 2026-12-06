import type { DelegationHost } from './delegation-host.js'

/** The cross-project gate's refusals an agent reads, which the MCP module words (`CONSENT_TEXTS`, tools/project-texts.ts) */
export type ConsentTexts = {
  callerGone: string
  projectGone: string
  /** The person's answer to a cross-project card (#371), for a project on a linked machine: denied, or withdrawn (null) */
  reachAnswer(from: string, to: { project: string; machine: string }, decision: 'deny' | null): string
}

/**
 * What the cross-project card reaches of the session manager (#428), typed as the manager declares each member. The
 * manager builds it with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type ProjectConsentsHost = Pick<DelegationHost, 'hostCards' | 'meta' | 'store'> & { readonly consentTexts: ConsentTexts }

/**
 * Whether a session of one project may use an app of a project on a linked machine (#1938, docs/plans/remote-hub.md
 * §13.4): the person's card in the calling session. Moved out of the session manager as it was (#428); what it reaches of
 * the manager is `ProjectConsentsHost`.
 */
export class ProjectConsents {
  constructor(private readonly host: ProjectConsentsHost) {}

  /**
   * A card stands in the calling session (the same slot as an approval, so it waits behind one already up) until the
   * person answers or `signal` fires. It names the machine, and "always" is read as allow once: nothing is remembered.
   * Deny is not remembered either; the next call asks again, like a denied approval. The refusal is worded for the model
   * that called: what happened and that it should not retry on its own.
   */
  async ensureProjectAccess(
    callerSessionId: string,
    toProjectId: string,
    what: { text: string; app?: { appId: string; name: string }; machine?: { name: string; project: string } },
    signal?: AbortSignal,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const caller = this.host.meta.get(callerSessionId)
    if (!caller) return { ok: false, error: this.host.consentTexts.callerGone }
    const fromId = caller.projectId
    if (fromId === toProjectId) return { ok: true }
    // A session outside any project is asked as itself
    const from = fromId ? this.host.store.projects.listProjects().find((p) => p.id === fromId) : { id: '', name: caller.name }
    if (!from || !what.machine) return { ok: false, error: this.host.consentTexts.projectGone }
    const decision = await this.host.hostCards.askHost(
      callerSessionId,
      {
        kind: 'project_access',
        from: { id: from.id, name: from.name },
        to: { id: toProjectId, name: what.machine.project, machine: what.machine.name },
        text: what.text,
        ...(what.app ? { app: what.app } : {}),
      },
      signal,
      { action: 'projectAccess' },
    )
    if (decision === 'allow' || decision === 'always') return { ok: true }
    return { ok: false, error: this.host.consentTexts.reachAnswer(from.name, { project: what.machine.project, machine: what.machine.name }, decision === 'deny' ? 'deny' : null) }
  }
}
