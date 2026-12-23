import type { LinkedAppNoticeParams } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import type { CallContext } from '../../transport/server.js'
import type { MiniappsAcrossDoor } from '../port.js'

type HubSide = { hubs?: { appsOn?(client: number): { id: string; name: string } | undefined }; appsAcross?: MiniappsAcrossDoor }

export const miniappsHub = ({ hubs, appsAcross }: HubSide, ctx: CallContext | undefined) => {
  const hub = ctx ? hubs?.appsOn?.(ctx.client) : undefined
  if (!appsAcross || !hub) throw rpcError("Only a hub that offered mini apps on this connection uses this computer's mini apps")
  return { hub, calls: appsAcross.calls, notice: (p: LinkedAppNoticeParams) => appsAcross.notice(hub, p) }
}
