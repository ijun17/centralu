import type { SessionHandle } from '../adapters/contract.js'

export const MAIL_ACCEPT_MS = 90_000

export async function takeInput(handle: SessionHandle, text: string, o: { late?: (e: Error) => void; id?: string; taken?: () => void } = {}): Promise<'taken' | 'counted'> {
  const origin = { kind: 'channel', server: 'centralu' } as const
  if (!handle.sendTracked) {
    handle.send(text, { origin, ...(o.id ? { id: o.id } : {}) })
    o.taken?.()
    return 'taken'
  }
  const tracked = handle.sendTracked.bind(handle)
  let state: 'waiting' | 'counted' | 'taken' | 'failed' = 'waiting'
  return new Promise<'taken' | 'counted'>((resolve, reject) => {
    const took = (as: 'taken' | 'counted') => {
      clearTimeout(timer)
      if (state === 'counted' && as === 'taken') state = 'taken'
      if (state !== 'waiting') return
      state = as
      o.taken?.()
      resolve(as)
    }
    const timer = setTimeout(() => {
      if (state !== 'waiting') return
      console.error(`[mail] ${handle.sessionId.slice(0, 8)}: the tool has not taken the wake in ${MAIL_ACCEPT_MS / 1000} s (it waits behind a running turn, or no turn runs it); counted as delivered`)
      took('counted')
    }, MAIL_ACCEPT_MS)
    timer.unref()
    const done = () => took('taken')
    const fail = (e: Error) => {
      clearTimeout(timer)
      const was = state
      if (was === 'waiting' || was === 'counted') state = 'failed'
      if (was === 'waiting') reject(e)
      else if (was === 'counted') o.late?.(e)
    }
    tracked(text, { accepted: done, complete: done, fail }, { origin, ...(o.id ? { id: o.id } : {}) }).then(done, fail)
  })
}
