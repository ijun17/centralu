import { errorMessage, notifyPolicyOf, ProtocolErrorCode } from '@cc/protocol/client'
import type { NormalizedEvent } from '@cc/protocol/client'
import { mailNotification } from '@cc/core'
import type { Platform } from '@cc/platform/ports'
import type { AppState, StoreGet, StoreSet } from './state.js'
import { alertPerson } from './events/notices.js'
import { coalescedRead } from './single-flight.js'

// The person's mailbox (design §8): the host owns every fact, and nothing is drawn ahead of its answer.

const NO_TASKS = { tasks: [], capped: null, unreached: [] }

// An error with the protocol's code, not a link that dropped, timed out or never sent the call
const hostAnswered = (e: unknown): boolean => e instanceof Error && 'code' in e && ProtocolErrorCode.safeParse(e.code).success

type MailActions = Pick<AppState, 'loadMail' | 'loadOlderMail' | 'loadTasks' | 'openMail' | 'closeMail' | 'readDeliveredMail' | 'answerMail' | 'doneMail'>

/** The open mail read again, as another window or the host changed it; a mail gone since (retention) leaves it as it was */
async function refreshOpen(get: StoreGet, set: StoreSet): Promise<void> {
  const platform = get().platform
  const id = get().mailOpen?.mail.id
  if (!platform || id === undefined) return
  try {
    const opened = await platform.mail.read(id)
    if (get().platform === platform && get().mailOpen?.mail.id === id) set({ mailOpen: opened })
  } catch {
    /* the list says what is left when it is read */
  }
}

export const mailActions = (set: StoreSet, get: StoreGet): MailActions => {
  /*
   * The host's refusal is its own sentence (the agent's tool says the same one); any other failure says what was tried. What changed
   * comes back as the host's `mail_changed`, which reads the list and the open mail again (`mailEvent`)
   */
  const act = async (what: string, run: (platform: Platform) => Promise<unknown>): Promise<boolean> => {
    const platform = get().platform
    if (!platform) return false
    try {
      await run(platform)
      return true
    } catch (e) {
      set({ toast: hostAnswered(e) ? errorMessage(e) : `Could not ${what}: ${errorMessage(e)}` })
      return false
    }
  }

  return {
    // `mail_changed` during a read asks for one more read after it, not one each. The pages read so far are read again as one
    loadMail() {
      return coalescedRead(
        'mail',
        get,
        async (platform) => {
          const shown = get().mail?.feed.length ?? 0
          let read = await platform.mail.inbox()
          while (read.older && read.feed.length < shown) {
            const page = await platform.mail.inbox(read.feed.at(-1)?.id)
            read = { ...page, feed: [...read.feed, ...page.feed] }
          }
          return read
        },
        (mail) => void set({ mail }),
      )
    },

    async loadOlderMail() {
      const platform = get().platform
      const mail = get().mail
      const last = mail?.feed.at(-1)?.id
      if (!platform || !mail?.older || last === undefined) return
      try {
        const page = await platform.mail.inbox(last)
        const now = get().mail
        if (get().platform !== platform || now?.feed.at(-1)?.id !== last) return
        set({ mail: { ...now, feed: [...now.feed, ...page.feed], older: page.older } })
      } catch (e) {
        set({ toast: `Could not load earlier mail: ${errorMessage(e)}` })
      }
    },

    loadTasks() {
      /*
       * A first read the host refuses lists none; one the link failed stays unread, with no count, for the read after the
       * reconnect; a later failure keeps the list it had.
       */
      const read = async (platform: Platform) => {
        try {
          return await platform.mail.tasks()
        } catch (e) {
          if (get().mailTasks === null && hostAnswered(e)) return NO_TASKS
          throw e instanceof Error ? e : new Error(errorMessage(e))
        }
      }
      return coalescedRead('mailTasks', get, read, (mailTasks) => void set({ mailTasks }))
    },

    async openMail(id) {
      const platform = get().platform
      if (!platform) return
      try {
        const opened = await platform.mail.read(id)
        if (get().platform !== platform) return
        // Read for the person: the host's `mail_changed` reads the list again
        set({ mailOpen: opened })
      } catch (e) {
        set({ toast: `Could not open this mail: ${errorMessage(e)}` })
      }
    },

    closeMail() {
      set({ mailOpen: null })
    },

    async readDeliveredMail(delivered) {
      const platform = get().platform
      if (!platform) throw new Error('Centralu is not connected')
      const read = await Promise.allSettled(delivered.map((d) => platform.mail.read(d.messageId)))
      // The host's refusal (a mail swept by retention) leaves it gone; a link that failed is the reader's to say
      const lost = read.find((r): r is PromiseRejectedResult => r.status === 'rejected' && !hostAnswered(r.reason))
      if (lost) throw lost.reason instanceof Error ? lost.reason : new Error(errorMessage(lost.reason))
      const messages = read.flatMap((r) => (r.status === 'fulfilled' ? [r.value.mail] : []))
      return { messages, gone: delivered.length - messages.length }
    },

    answerMail(id, text, choice) {
      return act('send that', (platform) => platform.mail.answer(id, text, choice))
    },

    doneMail(id) {
      return act('mark that done', (platform) => platform.mail.done(id))
    },
  }
}

// docs/state-management.md §3: the inbox's count of mail and the header badge's solid edge (#2227): mail that waits on the person's reply
export function mailWaiting(mail: AppState['mail']): number {
  return mail ? mail.waiting.length : 0
}

export function mailEvent(e: NormalizedEvent, set: StoreSet, get: StoreGet): boolean {
  if (e.type !== 'mail_changed') return false
  // A new mail the person can read: one notification each (#1630)
  const notice = e.arrived ? mailNotification(e.arrived, { appFocused: get().appFocused, policy: notifyPolicyOf(get().prefs) }) : null
  if (notice && e.arrived) alertPerson(notice, `mail:${e.arrived.messageId}`, set, get)
  void get().loadMail()
  // Tasks, the whole host's work, are read only while someone can see them
  if (get().inboxOpen) void get().loadTasks()
  void refreshOpen(get, set)
  return true
}
