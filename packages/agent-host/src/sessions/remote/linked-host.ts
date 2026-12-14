import type { OrchestratedSession, RecallHit } from '../../kernel/linked-sessions.js'
import type { RemoteAgents } from './remote-agents.js'
import { isAssistantOrCoordinator } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import { budgetOf } from '../session-lines.js'
import type { LinkedEvent } from './remote-agents.js'
import { localDirectory, type LocalPortsHost } from '../local-ports.js'
import { resolve, type SessionRow } from '../../kernel/session-ref.js'

const HOST_READ_MAX_LINES = 200
const HOST_RECALL_MAX_HITS = 50

export type LinkedHostHost = { readonly remoteAgents: Pick<RemoteAgents, 'of' | 'observe'> } &
  Pick<LocalPortsHost, 'sessionReads' | 'meta' | 'store'> & { readonly layout: { handedOff(from: string, to: string): void } }

export class LinkedHost {
  constructor(private readonly host: LinkedHostHost) {}

  sharedId(word: string): string | null {
    return this.shared(word)?.id ?? (this.shared(word, () => true) ? word : null)
  }

  private shared(word: string, reads = (s: SessionRow) => !s.isAssistant): SessionRow | null {
    const named = resolve({ ...localDirectory(this.host), remote: () => [] }, word, reads)
    return named.ok ? named.session : null
  }

  remoteAgentParent(sessionId: string): string | undefined {
    return this.host.remoteAgents.of(sessionId)?.callerId
  }

  observeLinked(e: LinkedEvent): void {
    if (e.type === 'session_handed_off' && typeof e.sessionId === 'string' && typeof e.to === 'string') this.host.layout.handedOff(e.sessionId, e.to)
    this.host.remoteAgents.observe(e)
  }

  directedFromHub(sessionId: string): void {
    const target = this.host.meta.get(sessionId)
    if (!target || isAssistantOrCoordinator(target.kind)) {
      throw rpcError(`Not a session this machine shares: ${sessionId}`, 'session_not_found')
    }
  }

  hostReader(): {
    sessions(): Promise<OrchestratedSession[]>
    read(sessionId: string, limit?: number, opts?: { around?: number; tools?: boolean | 'none' | 'titles' | 'full'; maxChars?: number; before?: number; from?: number }): Promise<{ state: string; lines: string[]; maxChars: number }>
    recall(query: string, limit?: number): Promise<RecallHit[]>
  } {
    const view = this.host.sessionReads('', true)
    return {
      sessions: () => view.listSessions(),
      read: async (sessionId, limit, opts) => {
        const row = this.shared(sessionId)
        const r = await view.readSession(row?.id ?? sessionId, Math.min(limit ?? 40, HOST_READ_MAX_LINES), opts)
        if (!r.ok) throw rpcError(r.error ?? 'Could not read it', 'session_not_found')
        return { state: r.state ?? 'idle', lines: r.lines ?? [], maxChars: budgetOf(opts?.maxChars), ...(row ? { name: row.name } : {}), trusted: !r.untrusted }
      },
      recall: async (query, limit) => (await view.recall(query, Math.min(limit ?? HOST_RECALL_MAX_HITS, HOST_RECALL_MAX_HITS))).hits,
    }
  }
}
