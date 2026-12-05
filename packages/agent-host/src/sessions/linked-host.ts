import type { OrchestratedSession, RecallHit } from '../adapters/contract.js'
import { oneLineText, isAssistantKind, isAssistantOrCoordinator } from '@cc/protocol'
import { rpcError } from '../rpc-error.js'
import { budgetOf } from './session-lines.js'
import type { DelegationHost } from './delegation-host.js'
import type { HandoffFlowHost } from './handoff-flow.js'
import { HUB_SENDER } from './hub-sender.js'
import type { LinkedEvent, LinkedReports } from './linked-reports.js'
import type { SessionTrashHost } from './session-trash.js'
import { localDirectory, type LocalPortsHost } from './local-ports.js'
import { resolve, type SessionRow } from '../session-ref.js'
import { lastResponse, lastResponseSeq } from './turn-answer.js'

/** The most a hub's Assistant reads of this host in one call (`hostReader`, #82): above the tools' default of 40 lines, below a whole store over the link */
const HOST_READ_MAX_LINES = 200
/** The longest last response a hub reads of this host in one call (`host.lastAnswer`, #1186) */
const HOST_ANSWER_MAX_CHARS = 100_000
const HOST_RECALL_MAX_HITS = 50

/**
 * What the linked-machine side reaches of the session manager (#1143), typed as the manager declares each member. The
 * manager builds it with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type LinkedHostHost = Pick<DelegationHost, 'meta' | 'store' | 'children'> &
  Pick<SessionTrashHost, 'delegationFlow'> &
  Pick<HandoffFlowHost, 'send'> &
  Pick<LocalPortsHost, 'sessionReads' | 'meta' | 'store'> & {
    /** Each linked machine's session's own background work, as the hub last heard it (linked-reports.ts) */
    readonly linkedReports: LinkedReports
  }

/**
 * This host as a linked machine's hub and as a hub's linked machine (#82, #1038): the events a linked machine's sessions send,
 * and what a hub's Assistant reads of and sends to this host's sessions. What it reaches of the manager is `LinkedHostHost`.
 */
export class LinkedHost {
  constructor(private readonly host: LinkedHostHost) {}

  /**
   * The session here an id names as another computer's results show it, whole or short (design §3 "보인 그대로"), found as every tool
   * finds one here (`resolve`), an Assistant's never; else the word as given, which the call it goes to refuses as it refuses any
   */
  sharedId(word: string): string {
    return this.shared(word)?.id ?? word
  }

  private shared(word: string): SessionRow | null {
    const named = resolve({ ...localDirectory(this.host), remote: () => [] }, word, (s) => !s.isAssistant)
    return named.ok ? named.session : null
  }

  /**
   * The session here that started a linked machine's session with start_agent (#1038), by its hub-side id; none for any
   * other. The links name it as the session's `askedBy` (`LinkDeps.ownerOf`), so the sidebar hangs it under its parent.
   */
  remoteAgentParent(sessionId: string): string | undefined {
    return this.host.delegationFlow.remote.of(sessionId)?.callerId
  }

  /**
   * A linked machine's event, as the hub relays it to its windows (qualified, links.ts): what its sessions' own background work is (`LinkedReports`,
   * #723). The work given a session there is the mailbox's, reported by its machine (#1948 step 6).
   */
  observeLinked(e: LinkedEvent): void {
    // A child start_agent started there that was deleted, or a machine whose link is back (#1038)
    this.host.delegationFlow.remote.observe(e)
    this.host.linkedReports.observe(e)
  }

  /**
   * Refuses a session a hub's Assistant may not direct (`sendFromHub`, a settings change `by: 'assistant'`): this
   * host's assistant or a coordinator, which a hub is not shown (remote-hub.md §3.4), or none at all
   */
  directedFromHub(sessionId: string): void {
    const target = this.host.meta.get(sessionId)
    if (!target || isAssistantOrCoordinator(target.kind)) {
      throw rpcError(`Not a session this machine shares: ${sessionId}`, 'session_not_found')
    }
  }

  /** `host.stopTask` (#2485) from an older hub: no turn is a task's any more (#2633), so none is stopped for one */
  hubStopTask(sessionId: string): { stopped: boolean } {
    this.directedFromHub(sessionId)
    return { stopped: false }
  }

  /**
   * A hub's Assistant's instruction to one of this host's sessions (`host.send`, #82), delivered as `send_to_session`
   * delivers one here, recorded as sent by `fromName`, to a session a hub is shown and no other.
   *
   * It stays an instruction, not someone else's words (#120): the hub holds this host's token, so it could send the
   * same text as the person; marking it as a relay would only hide the words from a manager it was meant for.
   */
  async sendFromHub(sessionId: string, text: string, fromName: string): Promise<void> {
    this.directedFromHub(sessionId)
    const name = oneLineText(fromName, 120) || 'Assistant on a linked computer'
    return this.host.send(sessionId, text, undefined, { sessionId: HUB_SENDER, name })
  }

  /**
   * What this host answers a hub's Assistant about its own sessions (`host.sessions`, `host.readSession`,
   * `host.recall`; docs/plans/remote-hub.md §12). The Assistant's own code, over the view a hub's window has of this
   * host: no calling session, and this host's assistant left out (§3.4, #1941): its coordinators are read, though the
   * hub's window does not show them. Bounded per call, since the caller is another machine.
   */
  hostReader(): {
    sessions(): Promise<OrchestratedSession[]>
    read(sessionId: string, limit?: number, opts?: { around?: number; tools?: boolean | 'none' | 'titles' | 'full'; maxChars?: number; before?: number; from?: number }): Promise<{ state: string; lines: string[]; maxChars: number }>
    recall(query: string, limit?: number): Promise<RecallHit[]>
    lastAnswer(sessionId: string, maxChars?: number, turn?: boolean, since?: number): Promise<{ text: string; length: number; seq: number | null }>
  } {
    const view = this.host.sessionReads('', true)
    return {
      /*
       * A session's last response, whole (#1186), not read's lines, which are cut at 2,000 characters; only of a session a hub's
       * window is shown. `turn` (#1604): the answer of the last turn that ended, from the row it began after, so a note stored
       * between two turns joins neither's words; a turn with nothing to say has no answer, never the turn before's. `since`
       * (#1812): the turn the hub was told ended, though a later one has
       */
      lastAnswer: async (sessionId, maxChars, turn, since) => {
        const m = this.host.meta.get(sessionId)
        if (!m || isAssistantKind(m.kind)) throw rpcError(`Not a session this machine shares: ${sessionId}`, 'session_not_found')
        const rows = this.host.store.messages.loadMessages(sessionId, 200)
        const span = turn ? this.host.children.turnRows(sessionId, since) : undefined
        const text = lastResponse(rows, span)
        return { text: text.slice(0, Math.min(maxChars ?? HOST_ANSWER_MAX_CHARS, HOST_ANSWER_MAX_CHARS)), length: text.length, seq: lastResponseSeq(rows, span) }
      },
      sessions: () => view.listSessions(),
      read: async (sessionId, limit, opts) => {
        // A session the hub no longer lists, archived here, comes by its short id too, with its name and its project's trust (owner 12-05)
        const row = this.shared(sessionId)
        const r = await view.readSession(row?.id ?? sessionId, Math.min(limit ?? 40, HOST_READ_MAX_LINES), opts)
        // The one refusal of a hub's view: not a session it may read (`session_not_found`, the fact a hub words); the sentence is for an older hub
        if (!r.ok) throw rpcError(r.error ?? 'Could not read it', 'session_not_found')
        return { state: r.state ?? 'idle', lines: r.lines ?? [], maxChars: budgetOf(opts?.maxChars), ...(row ? { name: row.name } : {}), trusted: !r.untrusted }
      },
      recall: async (query, limit) => (await view.recall(query, Math.min(limit ?? HOST_RECALL_MAX_HITS, HOST_RECALL_MAX_HITS))).hits,
    }
  }
}
