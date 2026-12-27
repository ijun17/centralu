import { errorMessage } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import type { SessionSummary } from '@cc/core'
import type { AppState, StoreGet, StoreSet } from './state.js'
import { liesApart, withStretch } from './heldRows.js'
import { missingAt } from './historyGap.js'
import { HISTORY_PAGE, PAGE_OVERLAP, completedBy, mergeBySeq, pageOf, placeRows, pageReach, withPage, withRead } from './historyPages.js'
import { fillKey, fillNear, keepFilledActions, loadLine } from './keepFilled.js'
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
    const opened = !!get().history[sessionId]
    const asked = { loading: true }
    if (opened) set((s) => ({ history: { ...s.history, [sessionId]: asked } }))
    try {
      const [before, after] = await Promise.all([
        platform.messages.load({ sessionId, limit: HISTORY_PAGE, beforeSeq: seq + 1 }),
        platform.messages.load({ sessionId, limit: HISTORY_PAGE + PAGE_OVERLAP, beforeSeq: seq + HISTORY_PAGE + PAGE_OVERLAP + 1 }),
        opened ? null : get().loadHistory(sessionId),
      ])
      const read = mergeBySeq(before, after.filter((m) => m.seq > seq))
      const page = pageOf(read, rowsToChat(sessionId, read), { before: seq + HISTORY_PAGE + 1, rows: 2 * HISTORY_PAGE })
      const mails = await mailOfPage(platform, page.items, get().mailPeeks)
      if (get().searchTargets[sessionId]?.seq !== seq) return set((s) => loadEnded(s, sessionId, asked))
      bumpChatKeysAbove(page.items)
      set((s) => {
        const { from } = pageReach(before)
        const held = withStretch((s.held[sessionId] ?? []).slice(-1).filter((h) => h.to >= from), { from, to: pageReach(page.msgs).to })
        return {
          ...withPage(s, sessionId, withRead(s.chat[sessionId] ?? [], page), { msgs: page.msgs, mails }, held),
          history: { ...s.history, [sessionId]: { loading: false } },
        }
      })
      await syncInlineViews(get, set, sessionId)
    } catch (e) {
      set((s) => loadEnded(s, sessionId, asked))
      if (get().searchTargets[sessionId]?.seq === seq) set((s) => ({ searchTargets: omitKey(s.searchTargets, sessionId), toast: `Could not load past conversation: ${errorMessage(e)}` }))
    } finally {
      fillNear(sessionId, set, get)
    }
  },

  async loadOlder(sessionId, gapEdge) {
    const platform = get().platform
    const missing = missingAt(get(), sessionId, gapEdge ? 'gap' : 'top')
    if (!platform || !missing || get().history[sessionId]?.loading) return
    const beforeSeq = gapEdge === 'after' ? Math.min(missing.after + HISTORY_PAGE + 1, missing.before) : missing.before
    const asked = { loading: true }
    set((s) => ({ history: { ...s.history, [sessionId]: asked } }))
    try {
      const read = await platform.messages.load({ sessionId, limit: HISTORY_PAGE + 2 * PAGE_OVERLAP, beforeSeq: beforeSeq + PAGE_OVERLAP })
      const { msgs, items, readItems } = pageOf(read, rowsToChat(sessionId, read), { before: beforeSeq })
      const reach = { from: Math.max(pageReach(msgs).from, missing.after + 1), to: beforeSeq - 1 }
      const older = items.filter((it) => (it.storedSeq ?? 0) >= reach.from)
      const mails = await mailOfPage(platform, older, get().mailPeeks)
      bumpChatKeysAbove(older)
      set((s) => {
        const held = s.held[sessionId] ?? []
        if (!s.history[sessionId] || liesApart(held, reach)) return loadEnded(s, sessionId, asked)
        const chat = placeRows(completedBy(s.chat[sessionId] ?? [], readItems), older)
        return { ...withPage(s, sessionId, chat, { msgs, mails }, withStretch(held, reach)), ...loadEnded(s, sessionId, asked) }
      })
    } catch (e) {
      set((s) => loadEnded(s, sessionId, asked))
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

const loadEnded = (s: AppState, sessionId: string, asked: object): Partial<AppState> =>
  s.history[sessionId] === asked ? { history: { ...s.history, [sessionId]: { loading: false } } } : {}

export function rereadConversations(get: StoreGet, wanted: (session: SessionSummary) => boolean): void {
  const s = get()
  for (const session of Object.values(s.sessions).filter(wanted)) {
    const { id } = session
    if (s.chat[id] || id === s.focusedSessionId || fillKey(id, 'newest') in s.filling) void s.loadHistory(id, { rowsChanged: true })
  }
}

async function newestWithMail(sessionId: string, platform: Platform, get: StoreGet) {
  const read = await platform.messages.load({ sessionId, limit: HISTORY_PAGE + PAGE_OVERLAP })
  const page = pageOf(read, rowsToChat(sessionId, read))
  return { ...page, mails: await mailOfPage(platform, page.items, get().mailPeeks) }
}

async function loadNewest(sessionId: string, platform: Platform, asking: Asking, replaced: () => boolean, set: StoreSet, get: StoreGet): Promise<void> {
  let before: AppState['history'][string] | undefined
  const line = loadLine(set, sessionId, 'newest')
  const wanted = () => sessionOnScreen(get(), sessionId) || sendIsUnsure(sessionId)
  const { done } = retryUntilStopped(
    () => {
      before = get().history[sessionId]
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
  try {
    bumpChatKeysAbove(page.items)
    set((s) => {
      const held = s.held[sessionId] ?? []
      const reach = pageReach(page.msgs)
      const history = { ...s.history, [sessionId]: s.history[sessionId] ?? { loading: false } }
      if (liesApart(held, reach)) return { history }
      const all = withStretch(held, reach)
      return { ...withPage(s, sessionId, withRead(s.chat[sessionId] ?? [], page), page, all.length > 2 ? [...all.slice(0, 1), ...all.slice(-1)] : all), history }
    })
    fillNear(sessionId, set, get)
  } catch {
    return
  }
  await syncInlineViews(get, set, sessionId)
}
