import { sameApp, type RpcParams } from '@cc/protocol'
import { MailRefused, type ScheduleTo } from './port.js'
import { callsApp, startsNew, type Kept } from './schedule-list.js'
import { momentText } from './schedule-times.js'
import type { ScheduleView, ScheduleViewHost } from './schedule-view.js'

type Given = Pick<RpcParams<'schedules.save'>, 'sessionId' | 'projectId' | 'appId' | 'tool'>

export function targetOf({ sessionId, projectId, appId, tool }: Given, before: Kept | undefined, d: ScheduleViewHost & { now(): number }, view: ScheduleView): ScheduleTo {
  const notThere = (given: string) => new MailRefused({ why: 'bad_schedule', fault: 'target', given, clock: momentText(d.now()) })
  if (before && (sessionId ?? projectId ?? appId ?? null) === null) return before.to
  if (appId !== undefined) {
    const miniapp = { projectId: projectId ?? null, appId }
    if (before && callsApp(before.to) && sameApp(before.to.miniapp, miniapp) && before.to.tool === tool) return before.to
    const name = d.appName(miniapp)
    if (tool === undefined || name === undefined) throw notThere(appId)
    return { miniapp, name, tool }
  }
  if (sessionId !== undefined) {
    if (before && view.aimedAt(before) === sessionId) return before.to
    if (!d.session(sessionId)) throw new MailRefused({ why: 'unknown_session', word: sessionId })
    return { sessionId }
  }
  if (before && startsNew(before.to) && view.shown(before).to.projectId === projectId) return before.to
  if (projectId === undefined || d.projectName(projectId) === undefined) throw notThere(projectId ?? '')
  return { project: projectId }
}
