import { HubMethods, type LinkedAppNoticeParams, type LinkedApproveParams } from '@cc/protocol'
import type { MailAcross } from '../mail/across.js'
import type { LinkedAppCalls } from './linked-app-calls.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { ReverseCalls } from './link-deps.js'

/**
 * What the hub answers a linked machine's call with (#550, the reverse direction, docs/plans/remote-hub.md §12.7): an
 * allowlist. Nothing else a machine sends reaches this host: not an RPC method, not a read of a session, not the router;
 * the machine is the link's own (`LinkedMachineConnection`), never what the call says.
 *
 * Mail (#2067, docs/plans/linked-mail.md §5 and §6): every agent may mail every other, whichever machine each runs on
 * (owner decision 2026-11-09): `hub.mail` and `hub.mailRows`. The machine's sessions are named by the link's machine, never by what
 * the call says (`MailAcross.fromMachine`). Without `across` they are "Unknown method"
 */
export function reverseCalls(o: {
  /** Mail across linked machines (mail/across.ts): a machine's session's message, and what became of mail */
  across?: Pick<MailAcross, 'fromMachine' | 'rows'>
  /**
   * This computer's apps used from the machine (#1938, docs/plans/remote-hub.md §13.5): answered with no switch,
   * as `LinkedAppCalls` decides who may reach what; a machine's app's notice to a session here that called it; and the machine's ask
   * about a chain hop for a session here, taken only while that session has an app call into the machine (`approveForLinked`)
   */
  apps?: {
    calls: Pick<LinkedAppCalls, 'list' | 'call' | 'cancel'>
    notice(machine: { id: string; name: string }, p: LinkedAppNoticeParams): Promise<void>
    /** A machine's ask about a hop of a chain made for a session here, decided as its own (`hub.approveAppCall`) */
    approve(machine: { id: string; name: string }, p: LinkedApproveParams, signal: AbortSignal): Promise<{ refused: string | null }>
  }
}): ReverseCalls {
  return async (machine, method, params, signal) => {
    const apps = o.apps
    if (apps && method === 'hub.apps') {
      const p = read(HubMethods['hub.apps'].params.safeParse(params))
      return { apps: await apps.calls.list(machine, p.session, p.start) }
    }
    if (apps && method === 'hub.appCall') return apps.calls.call(machine, read(HubMethods['hub.appCall'].params.safeParse(params)))
    if (apps && method === 'hub.appCancel') {
      apps.calls.cancel(machine, read(HubMethods['hub.appCancel'].params.safeParse(params)).call)
      return { ok: true }
    }
    if (apps && method === 'hub.approveAppCall') return apps.approve(machine, read(HubMethods['hub.approveAppCall'].params.safeParse(params)), signal)
    if (apps && method === 'hub.appNotice') {
      await apps.notice(machine, read(HubMethods['hub.appNotice'].params.safeParse(params)))
      return { ok: true }
    }
    const across = o.across
    if (across && method === 'hub.mail') return across.fromMachine(machine, read(HubMethods['hub.mail'].params.safeParse(params)))
    if (across && method === 'hub.mailRows') {
      await across.rows(read(HubMethods['hub.mailRows'].params.safeParse(params)).rows, { machine: machine.id })
      return { ok: true }
    }
    const asks = [across ? 'mail with hub.mail and hub.mailRows' : '', apps ? 'its apps with hub.apps, hub.appCall, hub.appCancel, hub.appNotice and hub.approveAppCall' : ''].filter(Boolean)
    throw rpcError(`Unknown method: ${method}. A linked machine may ask this computer ${asks.length ? asks.join(', and ') : 'nothing'}.`)
  }
}

/** A call's parameters as the schema read them, or the refusal of a call this computer does not read */
function read<T>(parsed: { success: true; data: T } | { success: false }): T {
  if (!parsed.success) throw rpcError('Not a call this computer reads')
  return parsed.data
}
