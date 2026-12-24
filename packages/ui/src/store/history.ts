import { errorMessage, SUBAGENT_STEPS_PAGE } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import type { AppState, StoreGet, StoreSet } from './state.js'
import { HISTORY_PAGE, SUBAGENT_STEPS_UNREAD, mergeBySeq, gapBetween, mergePage, newestStretch, pageCursor, prependPage, putSubagentSteps, readBack, startsAfter, withPage } from './historyPages.js'
import { retryLadder } from './retry.js'
import { joinedLoad, type Asking } from './single-flight.js'
import { syncInlineViews } from './apps.js'
import { omitKey } from './patch.js'
import { rowsToChat } from './images.js'
import { bumpChatKeysAbove, messagesToChat } from './transcript.js'
import { mailOfPage } from './mailPeeks.js'
import { formatCount } from '../app/format.js'

type HistoryActions = Pick<
  AppState,
  | 'loadHistory'
  | 'loadHistoryAt'
  | 'loadOlder'
  | 'loadAskBefore'
  | 'setFoldOpen'
  | 'toggleSubagentSteps'
  | 'loadMoreSubagentSteps'
  | 'trashSubagentSteps'
  | 'restoreSubagentSteps'
>

const notLoaded = (e: unknown) => `Could not load past conversation: ${errorMessage(e)}`

export const historyActions = (set: StoreSet, get: StoreGet): HistoryActions => ({
  loadHistory(sessionId, { rowsChanged = false } = {}) {
    const platform = get().platform
    if (!platform) return Promise.resolve()
    return joinedLoad(sessionId, platform, rowsChanged, (asking) => loadNewest(sessionId, platform, asking, set, get))
  },

  async loadHistoryAt(sessionId, seq) {
    const platform = get().platform
    if (!platform) return
    const held = get().history[sessionId]
    const asked = { ...(held ?? { oldestSeq: seq, more: false, opening: true }), loading: true }
    set((s) => ({ history: { ...s.history, [sessionId]: asked } }))
    const giveUp = (s: AppState) => {
      if (s.history[sessionId] !== asked) return {}
      return { history: asked.opening ? omitKey(s.history, sessionId) : { ...s.history, [sessionId]: { ...asked, loading: false } } }
    }
    try {
      const [before, after, newest] = await Promise.all([
        platform.messages.load({ sessionId, limit: HISTORY_PAGE, beforeSeq: seq + 1 }),
        platform.messages.load({ sessionId, limit: HISTORY_PAGE, beforeSeq: seq + HISTORY_PAGE + 1 }),
        asked.opening ? newestWithMail(sessionId, platform, get) : null,
      ])
      const msgs = mergeBySeq(before, after)
      const items = rowsToChat(sessionId, msgs)
      const mails = await mailOfPage(platform, items, get().mailPeeks)
      if (get().searchTargets[sessionId]?.seq !== seq) return set(giveUp)
      if (newest && get().history[sessionId]?.opening) {
        bumpChatKeysAbove(newest.items)
        set((s) => withPage(s, sessionId, mergePage(s.chat[sessionId] ?? [], newest.items, newest.msgs), newest, pageCursor(newest.msgs)))
      }
      bumpChatKeysAbove(items)
      set((s) => {
        const cur = s.history[sessionId]
        const gap = gapBetween(seq + HISTORY_PAGE, cur?.gap?.before ?? cur?.oldestSeq ?? 0)
        const chat = mergePage(newestStretch(s.chat[sessionId] ?? [], cur?.gap), items, msgs)
        return withPage(s, sessionId, chat, { msgs, mails }, { ...pageCursor(before, msgs[0]?.seq), gap })
      })
      await syncInlineViews(get, set, sessionId)
    } catch (e) {
      set(giveUp)
      if (get().searchTargets[sessionId]?.seq === seq) set((s) => ({ searchTargets: omitKey(s.searchTargets, sessionId), toast: notLoaded(e) }))
    }
  },

  async loadOlder(sessionId, gapEdge) {
    const platform = get().platform
    const cur = get().history[sessionId]
    if (!platform || !cur || cur.loading) return
    const missing = gapEdge ? cur.gap : cur.more ? gapBetween(0, cur.oldestSeq) : undefined
    if (!missing) return
    const beforeSeq = gapEdge === 'after' ? missing.after + HISTORY_PAGE + 1 : missing.before
    const asked = { ...cur, loading: true, failed: false }
    set((s) => ({ history: { ...s.history, [sessionId]: asked } }))
    const stale = () => get().history[sessionId] !== asked
    try {
      const read = await platform.messages.load({ sessionId, limit: HISTORY_PAGE, beforeSeq })
      const msgs = read.filter((m) => m.seq > missing.after)
      const older = rowsToChat(sessionId, msgs)
      const mails = await mailOfPage(platform, older, get().mailPeeks)
      if (stale()) return
      bumpChatKeysAbove(older)
      const page = pageCursor(read, missing.before)
      const gapLeft = gapEdge === 'after' ? gapBetween(beforeSeq - 1, missing.before) : page.more ? gapBetween(missing.after, page.oldestSeq) : undefined
      const cursor = gapEdge ? { ...asked, loading: false, gap: gapLeft } : { ...page, gap: cur.gap }
      set((s) => withPage(s, sessionId, prependPage(s.chat[sessionId] ?? [], older, gapEdge && missing), { msgs, mails }, cursor))
    } catch (e) {
      if (stale()) return
      set((s) => ({
        history: { ...s.history, [sessionId]: { ...cur, loading: false, failed: true } },
        toast: notLoaded(e),
      }))
    }
  },

  async loadAskBefore(sessionId, beforeSeq) {
    const platform = get().platform
    if (!platform || get().askBefore[sessionId]?.beforeSeq === beforeSeq) return
    const asked = { beforeSeq, row: null }
    set((s) => ({ askBefore: { ...s.askBefore, [sessionId]: asked } }))
    const msgs = await platform.messages.load({ sessionId, limit: 1, beforeSeq, role: 'user' }).catch(() => null)
    set((s) => {
      if (s.askBefore[sessionId] !== asked) return {}
      if (!msgs) return { askBefore: omitKey(s.askBefore, sessionId) }
      const row = messagesToChat(msgs).find((i) => i.kind === 'user') ?? null
      return { askBefore: { ...s.askBefore, [sessionId]: { beforeSeq, row } } }
    })
  },

  setFoldOpen(sessionId, keys, open) {
    set((s) => {
      const cur = s.foldOpen[sessionId] ?? {}
      if (open ? keys.every((k) => cur[k]) : !keys.some((k) => cur[k])) return {}
      const next = { ...cur }
      for (const k of keys) {
        if (open) next[k] = true
        else delete next[k]
      }
      return { foldOpen: { ...s.foldOpen, [sessionId]: next } }
    })
  },

  toggleSubagentSteps(sessionId, callId) {
    const cur = get().subagentSteps[sessionId]?.[callId]
    const open = !cur?.open
    set((s) => putSubagentSteps(s.subagentSteps, sessionId, callId, { ...(cur ?? SUBAGENT_STEPS_UNREAD), open }))
    if (open && (!cur || cur.error)) void get().loadMoreSubagentSteps(sessionId, callId)
  },

  async loadMoreSubagentSteps(sessionId, callId) {
    const platform = get().platform
    const cur = get().subagentSteps[sessionId]?.[callId]
    if (!platform || !cur || cur.loading) return
    const after = cur.rows.at(-1)?.seq ?? 0
    set((s) => putSubagentSteps(s.subagentSteps, sessionId, callId, { ...cur, loading: true, error: null }))
    try {
      const [page, trashed] = await Promise.all([
        platform.messages.subagent({ sessionId, parentCallId: callId, afterSeq: after, limit: SUBAGENT_STEPS_PAGE }),
        after === 0 ? platform.messages.subagentTrashed({ sessionId, parentCallId: callId }).then((r) => r.steps, () => cur.trashed) : cur.trashed,
      ])
      set((s) => {
        const now = s.subagentSteps[sessionId]?.[callId] ?? cur
        const rows = mergeBySeq(now.rows, page)
        return putSubagentSteps(s.subagentSteps, sessionId, callId, {
          ...now,
          rows,
          more: page.length >= SUBAGENT_STEPS_PAGE,
          loading: false,
          ...(trashed === undefined ? {} : { trashed }),
        })
      })
    } catch (e) {
      set((s) =>
        putSubagentSteps(s.subagentSteps, sessionId, callId, {
          ...(s.subagentSteps[sessionId]?.[callId] ?? cur),
          loading: false,
          error: errorMessage(e),
        }),
      )
    }
  },

  async trashSubagentSteps(sessionId) {
    const platform = get().platform
    if (!platform) return 'Not connected'
    try {
      const { steps } = await platform.subagents.trash({ sessionId })
      rereadSubagentSteps(sessionId, set, get)
      const name = get().sessions[sessionId]?.name ?? 'the session'
      set({
        toast: `Moved ${formatCount(steps)} subagent ${steps === 1 ? 'step' : 'steps'} of ${name} to the session archive`,
        toastAction: {
          label: 'Undo',
          run: () => {
            void get()
              .restoreSubagentSteps(sessionId)
              .then((error) => {
                if (error) set({ toast: `Could not undo: ${error}` })
              })
          },
        },
      })
      return null
    } catch (e) {
      return errorMessage(e)
    }
  },

  async restoreSubagentSteps(sessionId) {
    const platform = get().platform
    if (!platform) return 'Not connected'
    try {
      await platform.trash.restoreSubagentSteps({ sessionId })
      rereadSubagentSteps(sessionId, set, get)
      return null
    } catch (e) {
      return errorMessage(e)
    }
  },
})

async function newestWithMail(sessionId: string, platform: Platform, get: StoreGet) {
  const msgs = await platform.messages.load({ sessionId, limit: HISTORY_PAGE })
  const items = rowsToChat(sessionId, msgs)
  return { msgs, items, mails: await mailOfPage(platform, items, get().mailPeeks) }
}

async function loadNewest(sessionId: string, platform: Platform, asking: Asking, set: StoreSet, get: StoreGet): Promise<void> {
  let before: AppState['history'][string] | undefined
  const page = await retryLadder(
    () => {
      before = get().history[sessionId]
      return asking(newestWithMail(sessionId, platform, get))
    },
    () => get().platform === platform && !!get().sessions[sessionId],
    () =>
      set((s) => {
        if (!before || s.history[sessionId] !== before) return {}
        const { [sessionId]: _dropped, ...history } = s.history
        return { history }
      }),
  )
  if (!page) return
  const { msgs, items, mails } = page
  try {
    bumpChatKeysAbove(items)
    set((s) => {
      const have = s.chat[sessionId] ?? []
      const held = s.history[sessionId]
      if (held !== before && startsAfter(held, msgs)) return {}
      const read = readBack(have, held, msgs)
      const merged = mergePage(have, items, msgs)
      const gap = held?.gap && gapBetween(held.gap.after, Math.min(held.gap.before, msgs[0]?.seq ?? 0))
      const cursor = read.length && held ? { ...held, loading: false, failed: false, gap } : pageCursor(msgs)
      return withPage(s, sessionId, read.length ? prependPage(merged, read) : merged, { msgs, mails }, cursor)
    })
  } catch {
    return
  }
  await syncInlineViews(get, set, sessionId)
}

function rereadSubagentSteps(sessionId: string, set: StoreSet, get: StoreGet): void {
  const cards = get().subagentSteps[sessionId]
  if (!cards) return
  const open = Object.entries(cards).filter(([, c]) => c.open)
  set((s) => ({
    subagentSteps: { ...s.subagentSteps, [sessionId]: Object.fromEntries(open.map(([callId]) => [callId, { ...SUBAGENT_STEPS_UNREAD, open: true }])) },
  }))
  for (const [callId] of open) void get().loadMoreSubagentSteps(sessionId, callId)
}
