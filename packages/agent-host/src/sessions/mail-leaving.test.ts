import { describe, expect, it } from 'vitest'
import { DELIVERY_STEPS, MailNotAtRest } from '../mail/mail.test-helpers.js'
import { SessionEvents, type SessionEventsHost, type SessionEventsOwn } from './session-events.js'
import { modulesOver } from './other-modules.test-helpers.js'

function world() {
  const sent: string[] = []
  const events: unknown[] = []
  let leaving = false
  let atRest = true
  let finishResume!: () => void
  const resumed = new Promise<void>((r) => (finishResume = r))
  const handles = new Map<string, { send(text: string): void }>()
  const host = {
    handles,
    meta: new Map(),
    requireHandle: (id: string) => handles.get(id),
    hook: () => null,
  }
  const own = () => ({
    access: { openSession: () => {}, notBeingRemoved: () => {} },
    apps: { rootAppsNotice: () => null, startTexts: { takeOff: () => [] } },
    cards: { cardRests: { turnAsked: () => {}, resting: () => false } },
    processes: {
      resuming: new Set<string>(),
      processesClosing: new Set<string>(),
      resumeSession: async (id: string) => {
        await resumed
        handles.set(id, { send: (text: string) => void sent.push(text) })
        return { resumed: true }
      },
    },
    record: { closeStream: () => {} },
    restartPolicy: { deferredRestarts: new Map(), applyDeferredRestart: () => {} },
  })
  const sessionEvents = new SessionEvents(host as unknown as SessionEventsHost, own as unknown as () => SessionEventsOwn, modulesOver({ mail: DELIVERY_STEPS }))
  Object.assign(sessionEvents, { onEvent: (e: unknown) => void events.push(e) })
  const gate = { leaving: () => leaving, atRest: () => atRest }
  return { sessionEvents, sent, events, leave: () => (leaving = true), personTypes: () => (atRest = false), gate, finishResume, handles }
}

describe('mail for a session that is being woken', () => {
  const input = { text: 'mail', quiet: false, line: '✉ 1 message' }

  it('is not sent into a turn the person started while the session was waking: it waits for that turn’s end', async () => {
    const w = world()
    const delivery = w.sessionEvents.deliverMail('s1', input, w.gate)
    const refused = expect(delivery).rejects.toBeInstanceOf(MailNotAtRest)
    w.personTypes()
    w.finishResume()
    await refused
    expect(w.sent).toEqual([])
    expect(w.events).toEqual([])
  })

  it('also quiet mail for a process that is live: the check is right before the send', async () => {
    const w = world()
    w.handles.set('s1', { send: (text: string) => void w.sent.push(text) })
    w.personTypes()
    await expect(w.sessionEvents.deliverMail('s1', { ...input, quiet: true }, w.gate)).rejects.toBeInstanceOf(MailNotAtRest)
    expect(w.sent).toEqual([])
  })
})
