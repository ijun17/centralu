import { errorMessage, notifyPolicyOf, ProtocolErrorCode } from '@cc/protocol/client'
import type { MailItem, NormalizedEvent } from '@cc/protocol/client'
import { mailNotification } from '@cc/core'
import type { Platform } from '@cc/platform/ports'
import type { AppState, StoreGet, StoreSet } from './state.js'
import { alertPerson } from './events/notices.js'
import { coalescedRead } from './single-flight.js'
import { withDraft } from './patch.js'
import { shownFirst, type Field } from './shownFirst.js'

// The person's mailbox (design §8): the host owns every fact. Only Done is drawn ahead of its answer, and put back on a refusal.

// An error with the protocol's code, not a link that dropped, timed out or never sent the call
const hostAnswered = (e: unknown): boolean => e instanceof Error && 'code' in e && ProtocolErrorCode.safeParse(e.code).success

/** Mail `id` shown as waiting on the person or not: in the waiting list, newest first, and its needs-reply mark in the feed and the pane */
function waits(s: AppState, id: string, needsReply: boolean): Partial<AppState> {
  const mark = (m: MailItem) => (m.id === id ? { ...m, needsReply } : m)
  const item = s.mail?.feed.find((m) => m.id === id) ?? s.mail?.waiting.find((m) => m.id === id)
  const others = s.mail?.waiting.filter((m) => m.id !== id) ?? []
  // Newest first, as the host lists them; mails of one moment keep the feed's order
  const at = (m: MailItem) => s.mail?.feed.findIndex((f) => f.id === m.id) ?? -1
  const waiting = needsReply && item ? [...others, mark(item)].sort((a, b) => b.createdAt - a.createdAt || at(a) - at(b)) : others
  return {
    mail: s.mail && { ...s.mail, waiting, feed: s.mail.feed.map(mark) },
    mailOpen: s.mailOpen?.mail.id === id ? { ...s.mailOpen, mail: mark(s.mailOpen.mail) } : s.mailOpen,
  }
}

type MailActions = Pick<AppState, 'loadMail' | 'loadOlderMail' | 'openMail' | 'closeMail' | 'readDeliveredMail' | 'answerMail' | 'doneMail' | 'setReplyDraft'>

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
  // The mail last asked to open: a read that comes back after a later ask, or after closing, shows nothing (the Inbox's cursor walks mail)
  let opening: string | null = null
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

    async openMail(id) {
      const platform = get().platform
      if (!platform) return
      opening = id
      try {
        const opened = await platform.mail.read(id)
        if (get().platform !== platform || opening !== id) return
        // Read for the person: the host's `mail_changed` reads the list again
        set({ mailOpen: opened })
      } catch (e) {
        // Only the mail still asked for says it failed: a later ask replaced this one
        if (get().platform !== platform || opening !== id) return
        set({ toast: `Could not open this mail: ${errorMessage(e)}` })
      }
    },

    closeMail() {
      opening = null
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

    async doneMail(id) {
      // Off the waiting list at once; a refusal puts it back in its place, newest first, with the host's words
      const waiting: Field<boolean> = {
        key: `mail:${id}:waits`,
        read: () => !!get().mail?.waiting.some((m) => m.id === id),
        write: (v) => set((s) => waits(s, id, v)),
      }
      return act('mark that done', (platform) => shownFirst(waiting, false, () => platform.mail.done(id)))
    },

    setReplyDraft(mailId, draft) {
      set((s) => {
        const replyDrafts = withDraft(s.replyDrafts, mailId, draft)
        return replyDrafts ? { replyDrafts } : {}
      })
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
  void refreshOpen(get, set)
  return true
}
