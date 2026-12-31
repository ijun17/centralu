import { RpcMethods, parseTolerant } from '@cc/protocol'
import type { RemoteViews } from '../views/remote-documents.js'
import { MachineUnreachableError, type RpcHandler } from '../../links/router.js'
import { rpcError } from '../../kernel/rpc-error.js'

export function linkedViews(call: RpcHandler): RemoteViews {
  return {
    async document(instanceId) {
      let answer: unknown
      try {
        answer = await call('miniapps.viewDocument', { instanceId })
      } catch (err) {
        if (err instanceof MachineUnreachableError) throw new MachineUnreachableError(err.machine, true)
        throw err
      }
      const d = parseTolerant(RpcMethods['miniapps.viewDocument'].result, answer)
      const projectId: unknown = d?.projectId
      if (typeof d?.appId !== 'string' || typeof d.uri !== 'string' || !(typeof projectId === 'string' || projectId === null) || !Array.isArray(d.resource?.contents)) {
        throw rpcError("The machine's answer for this mini app view could not be read. Update Centralu on both computers to the same version.")
      }
      return { app: { appId: d.appId, projectId: d.projectId }, uri: d.uri, origin: d.origin === 'app' ? 'app' : 'opaque', resource: d.resource }
    },
  }
}
