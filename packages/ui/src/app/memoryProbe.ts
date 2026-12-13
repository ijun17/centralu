import type { Platform } from '@cc/platform/ports'
import { useStore } from '../store/store.js'
import { viewFrameCounts } from '../store/apps.js'
import { heldEventCounts } from '../store/sessionList.js'
import { storeSubscriptionCount } from '../store/connection.js'
import { localImageCounts } from '../features/session/localImages.js'
import { knownFileCounts } from '../features/session/knownFiles.js'

/**
 * The window's side of the host's memory probe (#2792, docs/agent-host/host-process.md "Memory probe"): while the probe is
 * on, what the window holds, a line a minute beside the host's own. Counts only, never text, an id or a path. WebKit gives a
 * page no heap size, so the counts are what a jump in its memory is lined up against.
 */

/** The host's beat (memory-probe.ts `PROBE_TICK_MS`) */
export const MEMORY_REPORT_MS = 60_000
/** While the probe is off the window only asks, on every fifth beat, and counts nothing */
export const MEMORY_ASK_EVERY = 5

const prefixed = (prefix: string, o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`${prefix}.${k}`, v]))

/** What the window holds now: its DOM, the store's entries, the caches outside the store, and the handlers on the connection */
export function memoryCounts(listeners: () => Record<string, number>): Record<string, number> {
  const s = useStore.getState()
  const chats = Object.values(s.chat)
  return {
    domElements: document.getElementsByTagName('*').length,
    chatStreams: document.querySelectorAll('[data-testid="chat-stream"]').length,
    rowsMounted: document.querySelectorAll('[data-testid="chat-stream"] [data-index]').length,
    images: document.images.length,
    animations: document.getAnimations().length,
    'store.sessions': Object.keys(s.sessions).length,
    'store.chatSessions': chats.length,
    'store.chatItems': chats.reduce((n, items) => n + items.length, 0),
    'store.history': Object.keys(s.history).length,
    'store.subagentSteps': Object.keys(s.subagentSteps).length,
    'store.mailWaiting': s.mail?.waiting.length ?? 0,
    'store.mailFeed': s.mail?.feed.length ?? 0,
    'store.inlineViews': Object.values(s.inlineViews).reduce((n, views) => n + Object.keys(views).length, 0),
    'store.drafts': Object.keys(s.drafts).length,
    'store.notices': s.notices.length,
    'screen.grid': s.view === 'grid' ? 1 : 0,
    'screen.gridPanels': s.gridPanels.length,
    'window.width': window.innerWidth,
    'window.height': window.innerHeight,
    'window.scale100': Math.round(window.devicePixelRatio * 100),
    'window.visible': document.visibilityState === 'visible' ? 1 : 0,
    ...prefixed('frames', viewFrameCounts()),
    ...prefixed('heldEvents', heldEventCounts()),
    ...prefixed('images', localImageCounts()),
    ...prefixed('knownFiles', knownFileCounts()),
    'listeners.store': storeSubscriptionCount(),
    ...prefixed('listeners', listeners()),
  }
}

/**
 * Asks the host whether its probe is on, and while it is reports the counts on every beat. An older host has no probe and
 * answers off, as does one out of reach: the window goes on asking now and then, and counts nothing meanwhile.
 */
export function startMemoryProbe(diagnostics: Platform['diagnostics'], every = MEMORY_REPORT_MS): () => void {
  let on = false
  let beat = 0
  let stopped = false
  const counts = () => memoryCounts(() => diagnostics.listeners())
  const run = async () => {
    beat++
    if (!on && beat % MEMORY_ASK_EVERY !== 1) return
    const wasOn = on
    const answer = await diagnostics.reportMemory(on ? counts() : undefined)
    if (stopped) return
    on = answer.on
    // Switched on since the last ask: the first counts go now, not a beat later
    if (on && !wasOn) await diagnostics.reportMemory(counts())
  }
  const timer = setInterval(() => void run().catch(() => {}), every)
  return () => {
    stopped = true
    clearInterval(timer)
  }
}
