import { errorMessage, SUBAGENT_STEPS_PAGE } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import type { AppState, StoreGet, StoreSet } from './state.js'
import { HISTORY_PAGE, SUBAGENT_STEPS_UNREAD, mergeBySeq, mergePage, pageCursor, prependPage, putSubagentSteps, readBack, startsAfter, withPage } from './historyPages.js'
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
    const asked = { ...(held ?? { oldestSeq: seq, more: false }), loading: true }
    set((s) => ({ history: { ...s.history, [sessionId]: asked } }))
    const giveUp = (s: AppState) => {
      if (s.history[sessionId] !== asked) return {}
      return { history: held ? { ...s.history, [sessionId]: { ...asked, loading: false } } : omitKey(s.history, sessionId) }
    }
    try {
      const [before, after] = await Promise.all([
        platform.messages.load({ sessionId, limit: HISTORY_PAGE, beforeSeq: seq + 1 }),
        platform.messages.load({ sessionId, limit: HISTORY_PAGE, beforeSeq: seq + HISTORY_PAGE + 1 }),
      ])
      const msgs = mergeBySeq(before, after)
      const items = rowsToChat(sessionId, msgs)
      const mails = await mailOfPage(platform, items, get().mailPeeks)
      if (get().searchTargets[sessionId]?.seq !== seq) return set(giveUp)
      bumpChatKeysAbove(items)
      set((s) => withPage(s, sessionId, mergePage(s.chat[sessionId] ?? [], items, msgs), { msgs, mails }, pageCursor(msgs)))
      await syncInlineViews(get, set, sessionId)
    } catch (e) {
      set(giveUp)
      if (get().searchTargets[sessionId]?.seq === seq) set((s) => ({ searchTargets: omitKey(s.searchTargets, sessionId), toast: notLoaded(e) }))
    }
  },

  async loadOlder(sessionId) {
    const platform = get().platform
    const cur = get().history[sessionId]
    if (!platform || !cur?.more || cur.loading || cur.oldestSeq <= 1) return
    const asked = { ...cur, loading: true }
    set((s) => ({ history: { ...s.history, [sessionId]: asked } }))
    const stale = () => get().history[sessionId] !== asked
    try {
      const msgs = await platform.messages.load({ sessionId, limit: HISTORY_PAGE, beforeSeq: cur.oldestSeq })
      const older = rowsToChat(sessionId, msgs)
      const mails = await mailOfPage(platform, older, get().mailPeeks)
      if (stale()) return
      bumpChatKeysAbove(older)
      set((s) => withPage(s, sessionId, prependPage(s.chat[sessionId] ?? [], older), { msgs, mails }, pageCursor(msgs, cur.oldestSeq)))
    } catch (e) {
      if (stale()) return
      set((s) => ({
        history: { ...s.history, [sessionId]: { ...cur, loading: false } },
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
      const cursor = read.length && held ? { ...held, loading: false } : pageCursor(msgs)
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
