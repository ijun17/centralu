import { liveBackgroundTasks, sentenceStart, type BackgroundTask } from '@cc/protocol/client'

const tasks = (n: number) => `${n} background task${n === 1 ? '' : 's'}`

export function interruptNotice(all: readonly BackgroundTask[]): string | null {
  const live = liveBackgroundTasks(all)
  if (live.length === 0) return null
  const stops = live.filter((t) => t.stopsWithTurn === true).length
  const keeps = live.filter((t) => t.stopsWithTurn === false).length
  const unknown = live.length - stops - keeps
  const parts: string[] = []
  if (stops > 0) parts.push(`also stops ${tasks(stops)}`)
  if (keeps > 0) parts.push(`${tasks(keeps)} ${keeps === 1 ? 'keeps' : 'keep'} running`)
  if (unknown > 0) parts.push(`${tasks(unknown)} may keep running`)
  return sentenceStart(parts.join(' · '))
}

export function backgroundCount(all: readonly BackgroundTask[]): number {
  return liveBackgroundTasks(all).length
}
