import { APP_VERSION, applyVerdict, errorMessage, type RelaunchCheck } from '@cc/protocol/client'
import type { RelaunchPort } from '@cc/platform/ports'
import type { AppState, StoreGet, StoreSet } from './state.js'
import { answerOnce, inFlightKey } from './sessions/answers.js'
import { typedWithin, TYPING_QUIET_MS } from '../app/typing.js'

const applyTickets = new Map<string, Promise<string | null>>()
const APPLY_TICKET_MS = 5 * 60_000

async function relaunchFact(relaunch: RelaunchPort | undefined): Promise<RelaunchCheck | null> {
  return relaunch ? relaunch.check().catch((e: unknown): RelaunchCheck => ({ ready: false, reason: String(e) })) : null
}

export function appliedVersionsText(restarted: number, busy: number): string {
  const sessions = (n: number) => (n === 1 ? '1 session' : `${n} sessions`)
  const keep = busy === 1 ? 'keeps its version' : 'keep their version'
  if (restarted === 0 && busy === 0) return 'Every session already runs the installed version'
  if (restarted === 0) return `No session moved: ${sessions(busy)} ${keep} for now`
  const moved = `Restarted ${sessions(restarted)} on the installed version`
  return busy === 0 ? moved : `${moved}; ${busy} ${keep} for now`
}

type UpdateActions = Pick<
  AppState,
  | 'checkUpdate'
  | 'setUpdateAuto'
  | 'setUpdateAutoApply'
  | 'applyUpdate'
  | 'applyUpdateNow'
  | 'answerApplyRequest'
  | 'runApplyRequest'
  | 'checkAgentVersions'
  | 'refreshHostRequests'
  | 'answerHostRequest'
  | 'setAgentAutoApply'
  | 'applyAgentVersions'
>

function answerSeat(set: StoreSet, get: StoreGet): () => { stale: () => boolean; seat: (update: AppState['update']) => void } {
  let asked = 0
  let seated = 0
  return () => {
    const { platform, hostResyncs } = get()
    const n = ++asked
    const stale = () => get().platform !== platform || get().hostResyncs !== hostResyncs || n < seated
    return {
      stale,
      seat: (update) => {
        if (stale()) return
        seated = n
        set({ update })
      },
    }
  }
}

export const updateActions = (set: StoreSet, get: StoreGet, ask = answerSeat(set, get)): UpdateActions => ({
  async checkUpdate(force = true) {
    const platform = get().platform
    if (!platform) return
    const answer = ask()
    try {
      answer.seat(await platform.updates.status({ force }))
    } catch (e) {
      if (answer.stale()) return
      set({ toast: `Could not check for updates: ${errorMessage(e)}` })
    }
  },

  async setUpdateAuto(enabled) {
    const platform = get().platform
    if (!platform) return
    const answer = ask()
    try {
      answer.seat(await platform.updates.setAuto({ enabled }))
    } catch (e) {
      set({ toast: `Could not save that: ${errorMessage(e)}` })
    }
  },

  async setUpdateAutoApply(enabled) {
    const platform = get().platform
    if (!platform) return
    const answer = ask()
    try {
      answer.seat(await platform.updates.setAutoApply({ enabled }))
    } catch (e) {
      set({ toast: `Could not save that: ${errorMessage(e)}` })
    }
  },

  async applyUpdate() {
    const platform = get().platform
    if (!platform) return
    const answer = ask()
    try {
      answer.seat(await platform.updates.apply())
    } catch (e) {
      if (answer.stale()) return
      set({ toast: `Could not update: ${errorMessage(e)}` })
    }
  },

  async applyUpdateNow() {
    const relaunch = get().platform?.relaunch
    if (!relaunch) return 'This window cannot relaunch itself.'
    try {
      await relaunch.relaunch()
      return null
    } catch (e) {
      set({ toast: `Could not apply the update: ${errorMessage(e)}` })
      return errorMessage(e)
    }
  },

  async answerApplyRequest(requestId) {
    const platform = get().platform
    if (!platform) return
    if (applyTickets.has(requestId)) return
    const answer = (async () => {
      const relaunch = await relaunchFact(platform.relaunch)
      const verdict = applyVerdict(get().update, APP_VERSION, relaunch)
      return (await platform.updates.answerApply({ requestId, ...verdict, relaunch, windowVersion: APP_VERSION }).catch(() => ({ ticket: null }))).ticket
    })()
    applyTickets.set(requestId, answer)
    const ticket = await answer
    if (ticket === null) applyTickets.delete(requestId)
    else setTimeout(() => applyTickets.get(requestId) === answer && applyTickets.delete(requestId), APPLY_TICKET_MS)
  },

  async runApplyRequest(requestId, ticket, unasked) {
    const mine = applyTickets.get(requestId)
    if (!mine || (await mine) !== ticket || applyTickets.get(requestId) !== mine) return
    applyTickets.delete(requestId)
    const platform = get().platform
    if (!platform) return
    const status = await platform.updates.status().catch(() => get().update)
    const verdict = applyVerdict(status, APP_VERSION, await relaunchFact(platform.relaunch))
    if (!verdict.ready) return void (await platform.updates.reportApply({ requestId, ticket, error: verdict.reason }).catch(() => {}))
    if (unasked && typedWithin(TYPING_QUIET_MS)) {
      return void (await platform.updates.reportApply({ requestId, ticket, error: 'Someone is typing in Centralu, so nothing was relaunched. Try again in a minute.' }).catch(() => {}))
    }
    await platform.updates.reportApply({ requestId, ticket, started: true }).catch(() => {})
    const error = await get().applyUpdateNow()
    await platform.updates.reportApply({ requestId, ticket, ...(error ? { error } : {}) }).catch(() => {})
  },

  async refreshHostRequests() {
    const platform = get().platform
    if (!platform) return
    const heard = get().hostRequestsHeard
    try {
      const hostRequests = await platform.requests.list()
      if (get().hostRequestsHeard !== heard) return await get().refreshHostRequests()
      set({ hostRequests })
    } catch {}
  },

  async answerHostRequest(requestId, decision) {
    const platform = get().platform
    if (!platform) return
    await answerOnce(inFlightKey('request', requestId), set, get, async () => {
      try {
        const r = await platform.requests.answer({ requestId, decision })
        if (!r.ok) set({ toast: 'That request no longer waits: it was answered in another window, withdrawn by the program, or it expired' })
      } catch (e) {
        set({ toast: errorMessage(e) || 'Could not answer the request' })
      }
      await get().refreshHostRequests()
    })
  },

  async checkAgentVersions(force = false) {
    const platform = get().platform
    if (!platform) return
    try {
      set({ agentVersions: await platform.agents.versions({ force }) })
    } catch {}
  },

  async setAgentAutoApply(enabled) {
    const platform = get().platform
    if (!platform) return
    try {
      set({ agentVersions: await platform.agents.setAutoApplyVersions({ enabled }) })
    } catch (e) {
      set({ toast: `Could not save that: ${errorMessage(e)}` })
    }
  },

  async applyAgentVersions(machine) {
    const platform = get().platform
    if (!platform) return
    try {
      const { restarted, busy } = await platform.agents.applyVersions({ machine })
      set({ toast: appliedVersionsText(restarted.length, busy.length) })
    } catch (e) {
      set({ toast: `Could not restart the sessions: ${errorMessage(e)}` })
    }
  },
})
