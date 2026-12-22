import { errorMessage, notifyPolicyOf, ProtocolErrorCode } from '@cc/protocol/client'
import type { MailItem, NormalizedEvent } from '@cc/protocol/client'
import { mailNotification } from '@cc/core'
import type { Platform } from '@cc/platform/ports'
import type { AppState, StoreGet, StoreSet } from './state.js'
import type { MailPeek } from './state/mail.js'
import { alertPerson } from './events/notices.js'
import { coalescedRead } from './single-flight.js'
import { withDraft } from './patch.js'
import { shownFirst, type Field } from './shownFirst.js'

const hostAnswered = (e: unknown): boolean => e instanceof Error && 'code' in e && ProtocolErrorCode.safeParse(e.code).success

const READING: MailPeek = { state: 'reading' }

function peeked(r: PromiseSettledResult<{ mail: MailItem }>): MailPeek {
  if (r.status === 'fulfilled') return { state: 'read', mail: r.value.mail }
  const refused = r.reason instanceof Error && 'code' in r.reason && r.reason.code === 'refused'
  return refused ? { state: 'gone' } : { state: 'failed', reason: errorMessage(r.reason) }
}

function waits(s: AppState, id: string, needsReply: boolean): Partial<AppState> {
  const mark = (m: MailItem) => (m.id === id ? { ...m, needsReply } : m)
  const item = s.mail?.feed.find((m) => m.id === id) ?? s.mail?.waiting.find((m) => m.id === id)
  const others = s.mail?.waiting.filter((m) => m.id !== id) ?? []
  const at = (m: MailItem) => s.mail?.feed.findIndex((f) => f.id === m.id) ?? -1
  const waiting = needsReply && item ? [...others, mark(item)].sort((a, b) => b.createdAt - a.createdAt || at(a) - at(b)) : others
  return {
    mail: s.mail && { ...s.mail, waiting, feed: s.mail.feed.map(mark) },
    mailOpen: s.mailOpen?.mail.id === id ? { ...s.mailOpen, mail: mark(s.mailOpen.mail) } : s.mailOpen,
  }
}

type MailActions = Pick<AppState, 'loadMail' | 'loadOlderMail' | 'openMail' | 'closeMail' | 'peekMail' | 'peekFailedMail' | 'answerMail' | 'doneMail' | 'setReplyDraft'>

async function refreshOpen(get: StoreGet, set: StoreSet): Promise<void> {
  const platform = get().platform
  const id = get().mailOpen?.mail.id
  if (!platform || id === undefined) return
  try {
    const opened = await platform.mail.read(id)
    if (get().platform === platform && get().mailOpen?.mail.id === id) set({ mailOpen: opened })
  } catch {}
}

export const mailActions = (set: StoreSet, get: StoreGet): MailActions => {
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

    async openMail(mail) {
      const platform = get().platform
      if (!platform) return
      const stillShown = () => get().platform === platform && get().mailOpen?.mail.id === mail.id
      if (!stillShown()) set({ mailOpen: { mail, answers: null, replies: [], chain: [] } })
      try {
        const opened = await platform.mail.read(mail.id)
        if (stillShown()) set({ mailOpen: opened })
      } catch (e) {
        if (stillShown()) set({ toast: `Could not open this mail: ${errorMessage(e)}` })
      }
    },

    closeMail() {
      set({ mailOpen: null })
    },

    async peekMail(ids, failedToo = false) {
      const platform = get().platform
      const asked = [...new Set(ids)].filter((id) => {
        const peek = get().mailPeeks[id]
        return peek === undefined || (failedToo && peek.state === 'failed')
      })
      if (!platform || asked.length === 0) return
      const write = (peekOf: (i: number) => MailPeek) =>
        set((s) => ({ mailPeeks: { ...s.mailPeeks, ...Object.fromEntries(asked.map((id, i) => [id, peekOf(i)])) } }))
      write(() => READING)
      const read = await Promise.allSettled(asked.map((id) => platform.mail.peek(id)))
      write((i) => peeked(read[i]!))
    },

    peekFailedMail() {
      const failed = Object.entries(get().mailPeeks).flatMap(([id, p]) => (p.state === 'failed' ? [id] : []))
      void get().peekMail(failed, true)
    },

    answerMail(id, text, choice) {
      return act('send that', (platform) => platform.mail.answer(id, text, choice))
    },

    async doneMail(id) {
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

export function mailWaiting(mail: AppState['mail']): number {
  return mail ? mail.waiting.length : 0
}

export function mailEvent(e: NormalizedEvent, set: StoreSet, get: StoreGet): boolean {
  if (e.type !== 'mail_changed') return false
  const notice = e.arrived ? mailNotification(e.arrived, { appFocused: get().appFocused, policy: notifyPolicyOf(get().prefs) }) : null
  if (notice && e.arrived) alertPerson(notice, `mail:${e.arrived.messageId}`, set, get)
  void get().loadMail()
  void refreshOpen(get, set)
  return true
}
