import { errorMessage } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import type { AppState, StoreGet, StoreSet } from './state.js'
import { gapBetween, newestStretch } from './historyGap.js'
import { HISTORY_PAGE, mergeBySeq, mergePage, pageCursor, prependPage, startsAfter, withPage } from './historyPages.js'
import { fillNear, keepFilledActions, loadLine } from './keepFilled.js'
import { PAGE_OVERLAP, completedBy, keptAbove, noteLeftBy, pageOf } from './missedRows.js'
import { RETRY_MS, retryUntilStopped } from './retry.js'
import { sessionOnScreen } from './screens.js'
import { sendIsUnsure } from './sessions/unsureSends.js'
import { joinedLoad, type Asking } from './single-flight.js'
import { syncInlineViews } from './apps.js'
import { omitKey } from './patch.js'
import { rowsToChat } from './images.js'
import { bumpChatKeysAbove, messagesToChat } from './transcript.js'
import { mailOfPage } from './mailPeeks.js'
import { subagentStepsActions, type SubagentStepsActions } from './subagentSteps.js'

type HistoryActions = Pick<
  AppState,
  | 'loadHistory'
  | 'loadHistoryAt'
  | 'loadOlder'
  | 'keepFilled'
  | 'loadAskBefore'
  | 'setFoldOpen'
> &
  SubagentStepsActions

export const historyActions = (set: StoreSet, get: StoreGet): HistoryActions => ({
  ...subagentStepsActions(set, get),
  ...keepFilledActions(set, get),

  loadHistory(sessionId, { rowsChanged = false } = {}) {
    const platform = get().platform
    if (!platform) return Promise.resolve()
    return joinedLoad(sessionId, platform, rowsChanged, (asking, replaced) => loadNewest(sessionId, platform, asking, replaced, set, get))
  },

  async loadHistoryAt(sessionId, seq) {
    const platform = get().platform
    if (!platform) return
    const held = get().history[sessionId]
    const asked = { ...(held ?? { oldestSeq: seq, more: false, opening: true }), loading: true }
    set((s) => ({ history: { ...s.history, [sessionId]: asked } }))
    const lossWhenAsked = get().missedAfter[sessionId]?.loss
    const giveUp = (s: AppState) => {
      if (s.history[sessionId] !== asked) return {}
      return { history: asked.opening ? omitKey(s.history, sessionId) : { ...s.history, [sessionId]: { ...asked, loading: false } } }
    }
    try {
      const [before, after, newest] = await Promise.all([
        platform.messages.load({ sessionId, limit: HISTORY_PAGE, beforeSeq: seq + 1 }),
        platform.messages.load({ sessionId, limit: HISTORY_PAGE + PAGE_OVERLAP, beforeSeq: seq + HISTORY_PAGE + PAGE_OVERLAP + 1 }),
        asked.opening ? newestWithMail(sessionId, platform, get) : null,
      ])
      const read = mergeBySeq(before, after.filter((m) => m.seq > seq))
      const { msgs, items } = pageOf(read, rowsToChat(sessionId, read), { before: seq + HISTORY_PAGE + 1, rows: 2 * HISTORY_PAGE })
      const mails = await mailOfPage(platform, items, get().mailPeeks)
      if (get().searchTargets[sessionId]?.seq !== seq) return set(giveUp)
      if (newest && get().history[sessionId]?.opening) {
        bumpChatKeysAbove(newest.items)
        set((s) => ({
          ...withPage(s, sessionId, mergePage(s.chat[sessionId] ?? [], newest.items, newest.msgs), newest, pageCursor(newest.msgs)),
          ...noteLeftBy(s, sessionId, newest.msgs, lossWhenAsked),
        }))
      }
      bumpChatKeysAbove(items)
      set((s) => {
        const cur = s.history[sessionId]
        const gap = gapBetween(seq + HISTORY_PAGE, cur?.gap?.before ?? cur?.oldestSeq ?? 0)
        const chat = mergePage(newestStretch(s.chat[sessionId] ?? [], cur?.gap), items, msgs)
        return {
          ...withPage(s, sessionId, chat, { msgs, mails }, { ...pageCursor(before, msgs[0]?.seq), gap }),
          ...noteLeftBy(s, sessionId, msgs),
        }
      })
      await syncInlineViews(get, set, sessionId)
    } catch (e) {
      set(giveUp)
      if (get().searchTargets[sessionId]?.seq === seq) set((s) => ({ searchTargets: omitKey(s.searchTargets, sessionId), toast: `Could not load past conversation: ${errorMessage(e)}` }))
    } finally {
      fillNear(sessionId, set, get)
    }
  },

  async loadOlder(sessionId, gapEdge) {
    const platform = get().platform
    const cur = get().history[sessionId]
    if (!platform || !cur || cur.loading) return
    const missing = gapEdge ? cur.gap : cur.more ? gapBetween(0, cur.oldestSeq) : undefined
    if (!missing) return
    const beforeSeq = gapEdge === 'after' ? missing.after + HISTORY_PAGE + 1 : missing.before
    const asked = { ...cur, loading: true }
    set((s) => ({ history: { ...s.history, [sessionId]: asked } }))
    const stale = () => get().history[sessionId] !== asked
    try {
      const read = await platform.messages.load({ sessionId, limit: HISTORY_PAGE + 2 * PAGE_OVERLAP, beforeSeq: beforeSeq + PAGE_OVERLAP })
      const readItems = rowsToChat(sessionId, read)
      const { msgs, items } = pageOf(read, readItems, { before: beforeSeq })
      const older = items.filter((it) => (it.storedSeq ?? 0) > missing.after)
      const mails = await mailOfPage(platform, older, get().mailPeeks)
      if (stale()) return
      bumpChatKeysAbove(older)
      const page = pageCursor(msgs, missing.before)
      const gapLeft = gapEdge === 'after' ? gapBetween(beforeSeq - 1, missing.before) : page.more ? gapBetween(missing.after, page.oldestSeq) : undefined
      const cursor = gapEdge ? { ...asked, loading: false, gap: gapLeft } : { ...page, gap: cur.gap }
      set((s) => withPage(s, sessionId, prependPage(completedBy(s.chat[sessionId] ?? [], readItems), older, gapEdge && missing), { msgs, mails }, cursor))
    } catch (e) {
      if (!stale()) set((s) => ({ history: { ...s.history, [sessionId]: cur } }))
      throw e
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
})

async function newestWithMail(sessionId: string, platform: Platform, get: StoreGet) {
  const read = await platform.messages.load({ sessionId, limit: HISTORY_PAGE + PAGE_OVERLAP })
  const readItems = rowsToChat(sessionId, read)
  const { msgs, items } = pageOf(read, readItems)
  return { msgs, items, readItems, mails: await mailOfPage(platform, items, get().mailPeeks) }
}

async function loadNewest(sessionId: string, platform: Platform, asking: Asking, replaced: () => boolean, set: StoreSet, get: StoreGet): Promise<void> {
  let before: AppState['history'][string] | undefined
  let lossWhenAsked: number | undefined
  const line = loadLine(set, sessionId, 'newest')
  const wanted = () => sessionOnScreen(get(), sessionId) || sendIsUnsure(sessionId)
  const { done } = retryUntilStopped(
    () => {
      before = get().history[sessionId]
      lossWhenAsked = get().missedAfter[sessionId]?.loss
      return asking(newestWithMail(sessionId, platform, get))
    },
    (failures) => !replaced() && get().platform === platform && !!get().sessions[sessionId] && (failures <= RETRY_MS.length || wanted()),
    {
      asks: () => !replaced() && line.asks(),
      failed(e, inARow) {
        if (replaced()) return
        line.failed(e, inARow)
        set((s) => (before && s.history[sessionId] === before ? { history: omitKey(s.history, sessionId) } : {}))
      },
    },
  )
  const page = await done
  if (!replaced()) line.ends()
  if (!page) return
  const { msgs, items, readItems, mails } = page
  try {
    bumpChatKeysAbove(items)
    set((s) => {
      const have = s.chat[sessionId] ?? []
      const held = s.history[sessionId]
      if (held !== before && startsAfter(held, msgs)) return {}
      const { kept, gap } = keptAbove(have, held, msgs, s.missedAfter[sessionId]?.after)
      const merged = mergePage(have, items, msgs)
      const cursor = kept.length && held ? { ...held, loading: false, gap } : pageCursor(msgs)
      return { ...withPage(s, sessionId, kept.length ? prependPage(merged, completedBy(kept, readItems)) : merged, { msgs, mails }, cursor), ...noteLeftBy(s, sessionId, msgs, lossWhenAsked) }
    })
  } catch {
    return
  }
  await syncInlineViews(get, set, sessionId)
}
