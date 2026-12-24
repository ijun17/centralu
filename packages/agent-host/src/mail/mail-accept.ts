import type { SessionHandle } from '../adapters/contract.js'

export const MAIL_ACCEPT_MS = 90_000
export const MAIL_KEPT_MS = 5_000

export async function takeInput(handle: SessionHandle, text: string, o: { late?: (e: Error) => void; id?: string; taken?: () => void; read?: () => void; unread?: () => void } = {}): Promise<'taken' | 'counted'> {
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
    const waited = () => {
      if (state !== 'waiting') return
      const unread = handle.tellsReads?.()
      console.error(`[mail] ${handle.sessionId.slice(0, 8)}: the tool has not taken the wake in ${MAIL_ACCEPT_MS / 1000} s (it waits behind a running turn, or no turn runs it); ${unread ? 'it stays undelivered until the tool reads it' : 'counted as delivered'}`)
      if (unread) return o.unread?.()
      took('counted')
    }
    let timer = setTimeout(waited, MAIL_ACCEPT_MS).unref()
    const reads = () => {
      if (state === 'waiting') {
        clearTimeout(timer)
        timer = setTimeout(() => took('taken'), MAIL_KEPT_MS).unref()
      }
      o.read?.()
    }
    const done = () => took('taken')
    const fail = (e: Error) => {
      clearTimeout(timer)
      const was = state
      if (was === 'waiting' || was === 'counted') state = 'failed'
      if (was === 'waiting') reject(e)
      else if (was === 'counted') o.late?.(e)
    }
    tracked(text, { accepted: done, complete: done, fail, read: reads }, { origin, ...(o.id ? { id: o.id } : {}) }).then(done, fail)
  })
}
