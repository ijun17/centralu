import type { LinkedAppNoticeParams } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import type { CallContext } from '../../transport/server.js'
import type { AppsAcrossDoor } from '../port.js'

type HubSide = { hubs?: { appsOn?(client: number): { id: string; name: string } | undefined }; appsAcross?: AppsAcrossDoor }

export const appsHub = ({ hubs, appsAcross }: HubSide, ctx: CallContext | undefined) => {
  const hub = ctx ? hubs?.appsOn?.(ctx.client) : undefined
  if (!appsAcross || !hub) throw rpcError("Only a hub that offered add-ons on this connection uses this computer's add-ons")
  return { hub, calls: appsAcross.calls, notice: (p: LinkedAppNoticeParams) => appsAcross.notice(hub, p) }
}
