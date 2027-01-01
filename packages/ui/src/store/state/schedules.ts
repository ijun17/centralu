import type { RpcParams, RpcResult, ScheduleAct } from '@cc/protocol/client'

export type ScheduleList = RpcResult<'schedules.list'> & { trouble?: string }

export type SchedulesSlice = {
  schedules: ScheduleList | null
  refreshSchedules: () => Promise<void>
  saveSchedule: (wanted: RpcParams<'schedules.save'>) => Promise<void>
  actOnSchedule: (id: string, act: ScheduleAct) => Promise<void>
}
