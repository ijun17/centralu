import type { Platform } from '@cc/platform/ports'
import { useStore } from '../store/store.js'
import { sessionOnScreen } from '../store/screens.js'
import { viewFrameCounts } from '../store/apps.js'
import { heldEventCounts } from '../store/sessionList.js'
import { storeSubscriptionCount } from '../store/connection.js'
import { localImageCounts } from '../features/session/localImages.js'
import { knownFileCounts } from '../features/session/knownFiles.js'

export const MEMORY_REPORT_MS = 60_000
export const MEMORY_ASK_EVERY = 5

const prefixed = (prefix: string, o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`${prefix}.${k}`, v]))

export function memoryCounts(listeners: () => Record<string, number>): Record<string, number> {
  const s = useStore.getState()
  const chats = Object.values(s.chat)
  const held = { focused: 0, onScreen: 0, offScreen: 0 }
  for (const [id, items] of Object.entries(s.chat)) {
    const where = id === s.focusedSessionId ? 'focused' : sessionOnScreen(s, id) ? 'onScreen' : 'offScreen'
    held[where] += items.length
  }
  return {
    domElements: document.getElementsByTagName('*').length,
    chatStreams: document.querySelectorAll('[data-testid="chat-stream"]').length,
    rowsMounted: document.querySelectorAll('[data-testid="chat-stream"] [data-index]').length,
    images: document.images.length,
    animations: document.getAnimations().length,
    'store.sessions': Object.keys(s.sessions).length,
    'store.chatSessions': chats.length,
    'store.chatItems': chats.reduce((n, items) => n + items.length, 0),
    ...prefixed('store.chatItems', held),
    'store.history': Object.keys(s.history).length,
    'store.subagentSteps': Object.keys(s.subagentSteps).length,
    'store.mailWaiting': s.mail?.waiting.length ?? 0,
    'store.mailFeed': s.mail?.feed.length ?? 0,
    'store.inlineViews': Object.values(s.inlineViews).reduce((n, views) => n + Object.keys(views).length, 0),
    'store.drafts': Object.keys(s.drafts).length,
    'store.raised': s.raised.length,
    'screen.grid': s.view === 'grid' ? 1 : 0,
    'screen.gridPanels': s.gridPanels.length,
    'window.width': window.innerWidth,
    'window.height': window.innerHeight,
    'window.scale100': Math.round(window.devicePixelRatio * 100),
    'window.visible': document.visibilityState === 'visible' ? 1 : 0,
    'window.focused': document.hasFocus() ? 1 : 0,
    composerFocused: document.activeElement?.getAttribute('data-testid') === 'prompt-input' ? 1 : 0,
    ...prefixed('frames', viewFrameCounts()),
    ...prefixed('heldEvents', heldEventCounts()),
    ...prefixed('images', localImageCounts()),
    ...prefixed('knownFiles', knownFileCounts()),
    'listeners.store': storeSubscriptionCount(),
    ...prefixed('listeners', listeners()),
  }
}

export function startMemoryProbe({ ui, events }: Pick<Platform, 'ui' | 'events'>, every = MEMORY_REPORT_MS): () => void {
  let on = false
  let beat = 0
  let stopped = false
  const counts = () => memoryCounts(() => events.listeners())
  const report = (counts?: Record<string, number>) => ui.reportMemory({ counts }).catch(() => ({ on: false }))
  const run = async () => {
    beat++
    if (!on && beat % MEMORY_ASK_EVERY !== 1) return
    const wasOn = on
    const answer = await report(on ? counts() : undefined)
    if (stopped) return
    on = answer.on
    if (on && !wasOn) await report(counts())
  }
  const timer = setInterval(() => void run().catch(() => {}), every)
  return () => {
    stopped = true
    clearInterval(timer)
  }
}
