import { errorMessage } from '@cc/protocol/client'
import type { AppState, StoreGet, StoreSet } from './state.js'
import type { LoadFailure, MissingPlace } from './state/conversation.js'
import { missingAt } from './historyGap.js'
import { omitKey } from './patch.js'
import { retryUntilStopped } from './retry.js'

type Load = () => Promise<void>
type Near = { places: Map<MissingPlace, Load>; askNow: (() => void) | null }

const SAID_FROM_FAILURE = 3
const REASONS: Partial<Record<string, string>> = {
  timeout: 'no answer yet',
  connection_lost: 'the connection was lost',
  connection_closed: 'the connection was lost',
}

export const codeOf = (e: unknown): string | null => (e instanceof Error && 'code' in e && typeof e.code === 'string' ? e.code : null)
export const plainReason = (e: unknown): string | null => REASONS[codeOf(e) ?? ''] ?? null

const nearViews = new Map<string, Near>()

export const fillKey = (sessionId: string, place: MissingPlace | 'newest'): string => `${sessionId} ${place}`

export function loadLine(set: StoreSet, sessionId: string, place: MissingPlace | 'newest') {
  const key = fillKey(sessionId, place)
  const say = (failure: LoadFailure | null) => set((s) => (s.filling[key] === failure ? {} : { filling: { ...s.filling, [key]: failure } }))
  return {
    asks: () => say(null),
    failed(e: unknown, inARow: number) {
      say(inARow < SAID_FROM_FAILURE ? null : { reason: plainReason(e), raw: errorMessage(e) })
    },
    ends: () => set((s) => (key in s.filling ? { filling: omitKey(s.filling, key) } : {})),
  }
}

export const keepFilledActions = (set: StoreSet, get: StoreGet): Pick<AppState, 'keepFilled'> => ({
  keepFilled(sessionId, place, load) {
    const near = nearViews.get(sessionId) ?? { places: new Map(), askNow: null }
    nearViews.set(sessionId, near)
    near.places.set(place, load)
    fillNear(sessionId, set, get)
    return () => {
      if (near.places.get(place) !== load) return
      near.places.delete(place)
      if (near.askNow) near.askNow()
      else forgetLeft(sessionId, near)
    }
  },
})

function forgetLeft(sessionId: string, near: Near): void {
  if (near.places.size === 0) nearViews.delete(sessionId)
}

export function fillNear(sessionId: string, set: StoreSet, get: StoreGet): void {
  const near = nearViews.get(sessionId)
  if (near?.askNow) near.askNow()
  else if (near) void fill(sessionId, near, set, get)
}

async function fill(sessionId: string, near: Near, set: StoreSet, get: StoreGet): Promise<void> {
  near.askNow = () => {}
  const missing = (place: MissingPlace) => {
    const s = get()
    const onItsWay = s.history[sessionId]?.loading || (place === 'gap' && fillKey(sessionId, 'newest') in s.filling)
    return !onItsWay && !!missingAt(s, sessionId, place)
  }
  const next = () => (get().sessions[sessionId] ? [...near.places].find(([place]) => missing(place)) : undefined)
  for (let due = next(); due; due = next()) {
    const [place, load] = due
    const line = loadLine(set, sessionId, place)
    const asking = retryUntilStopped(load, () => next()?.[1] === load, line)
    near.askNow = asking.askNow
    await asking.done
    line.ends()
  }
  near.askNow = null
  forgetLeft(sessionId, near)
}
