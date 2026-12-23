import type { NormalizedEvent } from './events.js'
import { rpcMethodNames } from './rpc-results.js'
import { isRecord } from './tolerant.js'

export const SHOWS_ADDON_NAMES = 'addon_names'

const EVENT_NAMES = [
  ['external_app_state_changed', 'addon_state_changed'],
  ['external_app_runs_changed', 'addon_runs_changed'],
  ['external_apps_changed', 'addons_changed'],
  ['app_view', 'addon_view'],
] as const satisfies readonly (readonly [NormalizedEvent['type'], string])[]

const METHOD_NAMES = rpcMethodNames
  .filter((name) => name.startsWith('apps.'))
  .map((name) => [name, `addons.${name.slice('apps.'.length)}`] as const)
  .filter(([, name]) => !rpcMethodNames.includes(name))

const addonMethods = new Map<string, string>(METHOD_NAMES)
const handledMethods = new Map<string, string>(METHOD_NAMES.map(([app, addon]) => [addon, app]))
const addonEvents = new Map<string, string>(EVENT_NAMES)
const handledEvents = new Map<string, string>(EVENT_NAMES.map(([app, addon]) => [addon, app]))

export const addonMethodName = (method: string): string => addonMethods.get(method) ?? method

export const handledMethodName = (method: string): string => handledMethods.get(method) ?? method

export const addonEventName = (type: string): string => addonEvents.get(type) ?? type

export function withHandledEventName(frame: unknown): unknown {
  if (!isRecord(frame) || frame.kind !== 'event' || !isRecord(frame.event) || typeof frame.event.type !== 'string') return frame
  const type = handledEvents.get(frame.event.type)
  return type === undefined ? frame : { ...frame, event: { ...frame.event, type } }
}
