import type { AppState, StoreGet, StoreSet } from '../state.js'
import { liveEventWatchers } from '../sessionList.js'
import { appEvent, appViewEvent } from './apps.js'
import { conversationEvent, subagentStepEvent } from './conversation.js'
import { rereadFor } from './rereads.js'
import { mailEvent } from '../mail.js'
import { machineEvent } from './machines.js'
import { turnEnded } from './notices.js'
import { sessionEvent, sessionListEvent } from './sessions.js'
import { updateEvent } from './updates.js'

export const eventActions = (set: StoreSet, get: StoreGet): Pick<AppState, 'dispatchEvent'> => ({
  dispatchEvent(e, id) {
    if (updateEvent(e, set, get) || rereadFor(e, set, get) || machineEvent(e, set, get) || mailEvent(e, set, get) || appEvent(e, set) || subagentStepEvent(e, set, get)) return

    const sessionId = e.sessionId
    if (!sessionId) return
    for (const touched of liveEventWatchers) if (!touched.has(sessionId)) touched.set(sessionId, new Set())

    if (sessionEvent(e, sessionId, set, get)) return
    turnEnded(e, sessionId, set, get)
    if (sessionListEvent(e, sessionId, set, get)) return
    if (e.type === 'miniapp_view') appViewEvent(e, sessionId, set, get)
    conversationEvent(e, sessionId, set, get, id)
  },
})
