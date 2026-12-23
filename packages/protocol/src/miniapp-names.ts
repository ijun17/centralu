import type { NormalizedEvent } from './events.js'
import { rpcMethodNames } from './rpc-results.js'
import { isRecord } from './tolerant.js'

export const SHOWS_MINIAPP_NAMES = 'miniapp_names'

const EVENT_NAMES = [
  ['external_app_state_changed', 'miniapp_state_changed'],
  ['external_app_runs_changed', 'miniapp_runs_changed'],
  ['external_apps_changed', 'miniapps_changed'],
  ['app_view', 'miniapp_view'],
] as const satisfies readonly (readonly [NormalizedEvent['type'], string])[]

const METHOD_NAMES = rpcMethodNames
  .filter((name) => name.startsWith('apps.'))
  .map((name) => [name, `miniapps.${name.slice('apps.'.length)}`] as const)

const miniappMethods = new Map<string, string>(METHOD_NAMES)
const handledMethods = new Map<string, string>(METHOD_NAMES.map(([app, miniapp]) => [miniapp, app]))
const miniappEvents = new Map<string, string>(EVENT_NAMES)
const handledEvents = new Map<string, string>(EVENT_NAMES.map(([app, miniapp]) => [miniapp, app]))

export const miniappMethodName = (method: string): string => miniappMethods.get(method) ?? method

export const handledMethodName = (method: string): string => handledMethods.get(method) ?? method

export const miniappEventName = (type: string): string => miniappEvents.get(type) ?? type

export function withHandledEventName(frame: unknown): unknown {
  if (!isRecord(frame) || frame.kind !== 'event' || !isRecord(frame.event) || typeof frame.event.type !== 'string') return frame
  const type = handledEvents.get(frame.event.type)
  return type === undefined ? frame : { ...frame, event: { ...frame.event, type } }
}
