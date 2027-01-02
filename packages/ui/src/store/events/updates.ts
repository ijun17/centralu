import type { NormalizedEvent } from '@cc/protocol/client'
import type { StoreGet, StoreSet } from '../state.js'
import { raiseRequest } from './notices.js'

export function updateEvent(e: NormalizedEvent, set: StoreSet, get: StoreGet): boolean {
  if (e.type === 'update_status') {
    set({ update: e.status })
    return true
  }
  if (e.type === 'update_apply_request') {
    void get().answerApplyRequest(e.requestId)
    return true
  }
  if (e.type === 'page_question') {
    void get().answerPageQuestion(e.requestId, e.name)
    return true
  }
  if (e.type === 'update_apply_go') {
    void get().runApplyRequest(e.requestId, e.ticket, e.unasked === true)
    return true
  }
  if (e.type === 'host_request') {
    const request = e.request
    set((s) => ({ hostRequests: [...s.hostRequests.filter((r) => r.requestId !== request.requestId), request], hostRequestsHeard: s.hostRequestsHeard + 1 }))
    raiseRequest(request.requestId, set, get)
    return true
  }
  if (e.type === 'host_request_resolved') {
    set((s) => ({ hostRequests: s.hostRequests.filter((r) => r.requestId !== e.requestId), hostRequestsHeard: s.hostRequestsHeard + 1 }))
    return true
  }
  if (e.type === 'agent_versions') {
    set({ agentVersions: e.status })
    return true
  }
  if (e.type === 'tool_setup') {
    set((s) => ({ toolSetups: { ...s.toolSetups, [e.tool]: e.setup } }))
    return true
  }
  return false
}
