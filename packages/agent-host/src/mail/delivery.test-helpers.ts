import { MailWithdrawn, type MailDeliveryOptions, type MailInput, type MailSessions, type ReceiverState } from './delivery.js'

/**
 * What every delivery test world has: a scheduler that moves only when the test moves `clock` (`advance` runs what falls due, in order, letting each
 * delivery finish), the receivers' states, and the sessions' side of a delivery, which records what it was given and fails or waits as `behaviour` says
 */
export function deliveryCore(clock: { t: number }) {
  const timers: { at: number; fn: () => void; id: number }[] = []
  let nextId = 1
  const states = new Map<string, ReceiverState>()
  const delivered: { sessionId: string; input: MailInput }[] = []
  const behaviour: { fail: Error | null; hold: Promise<void> | null } = { fail: null, hold: null }
  const lates: ((e: Error) => void)[] = []
  const deliver: MailSessions['deliver'] = async (sessionId, input, late) => {
    delivered.push({ sessionId, input })
    if (late) lates.push(late)
    if (behaviour.hold) await behaviour.hold
    // The session's gate, right before the send (`SessionEvents.deliverMail`)
    if (input.wanted && !input.wanted()) throw new MailWithdrawn()
    if (behaviour.fail) throw behaviour.fail
  }
  const schedule: NonNullable<MailDeliveryOptions['schedule']> = (ms, fn) => {
    const id = nextId++
    timers.push({ at: clock.t + ms, fn, id })
    return () => {
      const i = timers.findIndex((t) => t.id === id)
      if (i >= 0) timers.splice(i, 1)
    }
  }
  const advance = async (ms: number) => {
    const end = clock.t + ms
    for (;;) {
      timers.sort((a, b) => a.at - b.at)
      const next = timers[0]
      if (!next || next.at > end) break
      timers.shift()
      clock.t = Math.max(clock.t, next.at)
      next.fn()
      await settle()
    }
    clock.t = end
    await settle()
  }
  const to = (sessionId: string) => delivered.filter((d) => d.sessionId === sessionId)
  return { timers, states, delivered, behaviour, lates, deliver, schedule, advance, to }
}

export const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
  await new Promise<void>((r) => setImmediate(r))
}
