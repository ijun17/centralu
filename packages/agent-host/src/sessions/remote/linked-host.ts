import type { OrchestratedSession, RecallHit } from '../../kernel/linked-sessions.js'
import type { RemoteAgents } from './remote-agents.js'
import { isAssistantOrCoordinator } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import { budgetOf } from '../session-lines.js'
import type { LinkedEvent } from './remote-agents.js'
import { localDirectory, type LocalPortsHost } from '../local-ports.js'
import { resolve, type SessionRow } from '../../kernel/session-ref.js'

/** The most a hub's Assistant reads of this host in one call (`hostReader`, #82): above the tools' default of 40 lines, below a whole store over the link */
const HOST_READ_MAX_LINES = 200
const HOST_RECALL_MAX_HITS = 50

/** What the linked-machine side reaches of the sessions (#1143), read through the sessions module's getters when used */
export type LinkedHostHost = { readonly remoteAgents: Pick<RemoteAgents, 'of' | 'observe'> } &
  Pick<LocalPortsHost, 'sessionReads' | 'meta' | 'store'> & { readonly layout: { handedOff(from: string, to: string): void } }

/** This host as a linked machine's hub and as a hub's linked machine (#82, #1038): what a hub's Assistant reads of this host's sessions */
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
    return this.host.remoteAgents.of(sessionId)?.callerId
  }

  /**
   * A linked machine's event, as the hub relays it to its windows: a child it started deleted there, or a machine whose link is back
   * (#1038); a session handed off there, whose panel in this hub's grid the successor takes
   */
  observeLinked(e: LinkedEvent): void {
    if (e.type === 'session_handed_off' && typeof e.sessionId === 'string' && typeof e.to === 'string') this.host.layout.handedOff(e.sessionId, e.to)
    this.host.remoteAgents.observe(e)
  }

  /**
   * Refuses a session a hub's Assistant may not direct (a settings change `by: 'assistant'`): this
   * host's Assistant (or a session an older build kept as a coordinator), which a hub is not shown (remote-hub.md §3.4), or none at all
   */
  directedFromHub(sessionId: string): void {
    const target = this.host.meta.get(sessionId)
    if (!target || isAssistantOrCoordinator(target.kind)) {
      throw rpcError(`Not a session this machine shares: ${sessionId}`, 'session_not_found')
    }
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
  } {
    const view = this.host.sessionReads('', true)
    return {
      sessions: () => view.listSessions(),
      read: async (sessionId, limit, opts) => {
        // A session the hub no longer lists, archived here, comes by its short id too, with its name and its project's trust (owner 12-05)
        const row = this.shared(sessionId)
        const r = await view.readSession(row?.id ?? sessionId, Math.min(limit ?? 40, HOST_READ_MAX_LINES), opts)
        // The one refusal of a hub's view: not a session it may read (`session_not_found`, the fact a hub words)
        if (!r.ok) throw rpcError(r.error ?? 'Could not read it', 'session_not_found')
        return { state: r.state ?? 'idle', lines: r.lines ?? [], maxChars: budgetOf(opts?.maxChars), ...(row ? { name: row.name } : {}), trusted: !r.untrusted }
      },
      recall: async (query, limit) => (await view.recall(query, Math.min(limit ?? HOST_RECALL_MAX_HITS, HOST_RECALL_MAX_HITS))).hits,
    }
  }
}
