import { chainRoot, errorMessage, notifyPolicyOf, ProtocolErrorCode } from '@cc/protocol/client'
import type { MailItem, MailSecret, NormalizedEvent } from '@cc/protocol/client'
import { mailNotification, mailTitle } from '@cc/core'
import type { Platform } from '@cc/platform/ports'
import { EMPTY_DRAFT, type AppState, type StoreGet, type StoreSet } from './state.js'
import { alertPerson, raiseLine } from './events/notices.js'
import { omitKey, withDraft, withUnsent } from './patch.js'
import { heldPeeks, mailRefused, peekEach, READING, withAnswers, type Peeks } from './mailPeeks.js'
import { unsettled } from './settledHere.js'
import { shownFirst, type Field } from './shownFirst.js'
import { coalescedRead } from './single-flight.js'

const hostAnswered = (e: unknown): e is Error & { code: unknown } => e instanceof Error && 'code' in e && ProtocolErrorCode.safeParse(e.code).success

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

type MailActions = Pick<AppState, 'saveSecrets' | 'loadMail' | 'loadOlderMail' | 'openMail' | 'closeMail' | 'peekMail' | 'peekFailedMail' | 'answerMail' | 'doneMail' | 'setReplyDraft' | 'replyTo' | 'endReply'>

const showsChain = ({ mail, mailOpen }: AppState, chain: string) =>
  [...(mail?.feed ?? []), ...(mail?.waiting ?? []), ...(mailOpen ? [mailOpen.mail] : [])].some((m) => chainRoot(m) === chain)

async function readShown(platform: Platform, shown: number): Promise<NonNullable<AppState['mail']>> {
  let read = await platform.mail.inbox()
  while (read.older && read.feed.length < shown) {
    const page = await platform.mail.inbox({ before: read.feed.at(-1)?.id })
    read = { ...page, feed: [...read.feed, ...page.feed] }
  }
  return read
}

async function rereadSettled(get: StoreGet, set: StoreSet): Promise<void> {
  const { platform, mail, mailPeeks } = get()
  const waiting = new Set(mail?.waiting.map((m) => m.id))
  const settled = Object.entries(mailPeeks).flatMap(([id, p]) => (p.state === 'read' && p.mail.needsReply && p.mail.to.kind === 'person' && !waiting.has(p.mail.id) ? [id] : []))
  if (!platform || settled.length === 0) return
  const news = Object.entries(await peekEach(platform, settled)).filter(([, p]) => p.state === 'read')
  if (get().platform === platform) set((s) => ({ mailPeeks: { ...s.mailPeeks, ...Object.fromEntries(news) } }))
}

export const mailActions = (set: StoreSet, get: StoreGet): MailActions => {
  let missed = false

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

  const settling = async (id: string, acted: Promise<boolean>): Promise<boolean> => {
    set({ settledHere: { id } })
    const settled = await acted
    if (!settled) set((s) => unsettled(s, id))
    return settled
  }

  return {
    loadMail(chain) {
      if (chain !== undefined && !missed && !showsChain(get(), chain)) return Promise.resolve()
      return coalescedRead(
        'mail',
        get,
        async (platform) => {
          missed = true
          let openedMissed = false
          const { mail: held, mailOpen } = get()
          const reopened = mailOpen && platform.mail.read({ id: mailOpen.mail.id }).catch((e: unknown) => {
            openedMissed = !mailRefused(e)
            return null
          })
          const [mail, opened] = await Promise.all([readShown(platform, held?.feed.length ?? 0), reopened])
          missed = openedMissed
          return { mail, opened }
        },
        ({ mail, opened }) => {
          set((s) => ({ mail, ...(opened && s.mailOpen?.mail.id === opened.mail.id ? { mailOpen: opened } : {}) }))
          void rereadSettled(get, set)
        },
      )
    },

    async loadOlderMail() {
      const platform = get().platform
      const mail = get().mail
      const last = mail?.feed.at(-1)?.id
      if (!platform || !mail?.older || last === undefined) return
      try {
        const page = await platform.mail.inbox({ before: last })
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
        const opened = await platform.mail.read({ id: mail.id })
        if (stillShown()) set({ mailOpen: opened })
      } catch (e) {
        if (!stillShown()) return
        missed ||= !mailRefused(e)
        set({ toast: `Could not open this mail: ${errorMessage(e)}` })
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
      const write = (peeks: Peeks) => set((s) => ({ mailPeeks: withAnswers(heldPeeks(s), peeks) }))
      write(Object.fromEntries(asked.map((id) => [id, get().mailPeeks[id] ?? READING])))
      write(await peekEach(platform, asked))
    },

    peekFailedMail() {
      const failed = Object.entries(get().mailPeeks).flatMap(([id, p]) => (p.state === 'failed' ? [id] : []))
      void get().peekMail(failed, true)
    },

    answerMail(id, text, choice) {
      const sent = act('send that', (platform) => platform.mail.answer({ id, text, choice }))
      return choice ? settling(id, sent) : sent
    },

    async saveSecrets(sessionId, secrets) {
      const platform = get().platform
      if (!platform) return null
      const saved: MailSecret[] = []
      try {
        for (const { name, file, value } of secrets) saved.push({ name, ...(await platform.secrets.save({ sessionId, file, value })) })
        return saved
      } catch (e) {
        set({ toast: hostAnswered(e) && e.code !== 'internal' ? errorMessage(e) : 'The secret could not be handed over. Nothing was sent. Send again.' })
        return null
      }
    },

    async doneMail(id) {
      const waiting: Field<boolean> = {
        key: `mail:${id}:waits`,
        read: () => !!get().mail?.waiting.some((m) => m.id === id),
        write: (v) => set((s) => waits(s, id, v)),
      }
      return settling(id, act('mark that done', (platform) => shownFirst(waiting, false, () => platform.mail.done({ id }))))
    },

    setReplyDraft(mailId, draft) {
      set((s) => {
        const replyDrafts = withDraft(s.replyDrafts, mailId, draft)
        return replyDrafts ? { replyDrafts } : {}
      })
    },

    replyTo(sessionId, mail) {
      const kept = get().replyDrafts[mail.id]
      if (kept?.unsent) {
        get().setDraft(sessionId, withUnsent(get().drafts[sessionId] ?? EMPTY_DRAFT, kept.text, kept.attachments))
        get().setReplyDraft(mail.id, { ...kept, ...EMPTY_DRAFT, unsent: false })
      }
      set((s) => ({ replyingTo: { ...s.replyingTo, [sessionId]: mail }, composerFocusFor: sessionId }))
    },

    endReply(sessionId) {
      set((s) => ({ replyingTo: omitKey(s.replyingTo, sessionId) }))
    },
  }
}

export function mailEvent(e: NormalizedEvent, set: StoreSet, get: StoreGet): boolean {
  if (e.type !== 'mail_changed') return false
  const notice = e.arrived ? mailNotification(e.arrived, { appFocused: get().appFocused, policy: notifyPolicyOf(get().prefs) }) : null
  if (notice && e.arrived) alertPerson(notice, 'done', `mail:${e.arrived.messageId}`, set, get)
  void get()
    .loadMail(e.chain)
    .then(() => {
      const id = e.arrived?.messageId
      if (e.arrived && get().mail?.waiting.some((m) => m.id === id)) raiseLine(e.arrived.messageId, mailTitle(e.arrived), set)
    })
  return true
}
