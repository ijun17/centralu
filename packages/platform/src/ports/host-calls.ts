import type { RpcMethodName, RpcParams, RpcResult } from '@cc/protocol/client'
import type { MachineRef } from './common.js'

type NeverCalledByScreens =
  | 'agents.account'
  | 'agents.startForHub'
  | 'miniapps.check'
  | 'miniapps.errors'
  | 'miniapps.viewDocument'
  | 'assistant.tool'
  | 'assistant.tools'
  | 'host.activity'
  | 'host.appCall'
  | 'host.appCancel'
  | 'host.appNotice'
  | 'host.approveAppCall'
  | 'host.apps'
  | 'host.credentials'
  | 'host.handover'
  | 'host.hubOffer'
  | 'host.mail'
  | 'host.mailMove'
  | 'host.mailRows'
  | 'host.readSession'
  | 'host.recall'
  | 'host.sessions'
  | 'host.stop'
  | 'host.systemEnding'
  | 'places.make'
  | 'projects.inspect'
  | 'projects.origin'
  | 'reports.document'
  | 'themes.remove'

type CalledByAppViewsAndDesktopFiles =
  | 'miniapps.inlineReopen'
  | 'miniapps.invoke'
  | 'miniapps.openView'
  | 'miniapps.recoverView'
  | 'messages.resolveFile'
  | 'reports.folder'
  | 'themes.resolve'

export type ScreenMethod = Exclude<RpcMethodName, NeverCalledByScreens | CalledByAppViewsAndDesktopFiles>

type ReadsMergedRowsAlone = 'miniapps.list' | 'reports.list'
type WindowAnswer<M extends RpcMethodName> = M extends ReadsMergedRowsAlone ? Extract<RpcResult<M>, readonly unknown[]> : RpcResult<M>

type Params<P> = string extends keyof P ? object : 'machine' extends keyof P ? Omit<P, 'machine'> & { machine?: MachineRef } : P
type Answer<R> = [R] extends [{ ok: true }] ? (keyof R extends 'ok' ? void : R) : R
type Call<P, R> = Partial<P> extends P ? (params?: P) => Promise<R> : (params: P) => Promise<R>
type GroupOf<M> = M extends `${infer G}.${string}` ? G : never

export type HostCalls = {
  [G in GroupOf<ScreenMethod>]: {
    [M in ScreenMethod as M extends `${G}.${infer Name}` ? Name : never]: Call<Params<RpcParams<M>>, Answer<WindowAnswer<M>>>
  }
}
