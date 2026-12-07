import { HOST_DEFAULT_PRESET } from '@cc/protocol'
import { asObj } from '../kernel/json-value.js'

/**
 * What a connection holding the limited credential may call (#1405): the classes and their rule are
 * docs/security-boundaries/credentials.md "Who holds full power". `{ asks, when }` asks only for some parameters: it gets them
 * as sent, before parsing, and asks when in doubt. Each method's are in its declaration (rpc/declare.ts); this file judges them
 */
export type Rights =
  | 'everyday'
  | 'asks'
  | { readonly asks: (params: unknown, host: RightsHost | null) => boolean; readonly when: string }
  | 'window'
  | 'link'
  | 'bridge'

/** What of the host's state a conditional right reads (main.ts wires it into the server) */
export type RightsHost = {
  /** An idle update of this machine is the catch-up its automatic updates cover (#1508, `LinkedMachine.followsHub`); false when not linked */
  followsHub(machineId: string): boolean
  /** Automatic updates are on and nothing runs (`hostBusy`, idle.ts; #1509); false while the host drains for a swap */
  updateAtRest(): boolean
}

/**
 * A preset named other than the one a client naming none gets (`HOST_DEFAULT_PRESET`, `ask`) asks, so an unknown value does
 * too: `auto` lets the session run without asking. Setting it on a session asks for the same reason
 */
export const presetAbove = (params: unknown): boolean => {
  const p = asObj(params).permissionPreset
  return p !== undefined && p !== HOST_DEFAULT_PRESET
}

/**
 * Creating asks as `presetAbove` does, and for `fromHub`: a hub's `auto` session starts this one under `auto` while the hub-auto
 * switch is on (`presetFromHub`, protocol entities/presets.ts). Only a hub sends it, and a hub holds the token
 */
export const createAbove = (params: unknown): boolean => 'fromHub' in asObj(params) || presetAbove(params)

/** A switch turned on, or a value that is not plainly `false` */
export const switchedOn = (key: string) => (params: unknown): boolean => asObj(params)[key] !== false

/** Anything but a switch plainly turned on (`apps.setOff`'s `off`: only turning the app off narrows) */
export const notSwitchedOn = (key: string) => (params: unknown): boolean => asObj(params)[key] !== true

/**
 * What widens agents or hides the person's notice of a card, as `set_preferences` cards it: a depth set at all, approval notices
 * or their sound off. Not the hub-auto switch, which runs unasked (owner decision 2026-11-05)
 */
export const prefsWiden = (params: unknown): boolean => {
  const patch = asObj(asObj(params).patch)
  if ('agentDepth' in patch) return true
  const notify = asObj(patch.notifyPolicy)
  return notify.approval === false || notify.sound === false
}

/**
 * A linked machine's update asks unless it is the catch-up automatic updates cover (#1508, owner 2026-10-24): `when` idle or
 * absent, and the machine follows this hub (`RightsHost.followsHub`). `now` stops what runs there, so it always asks
 */
export const updateAsks = (params: unknown, host: RightsHost | null): boolean => {
  const p = asObj(params)
  if (p.when !== undefined && p.when !== 'idle') return true
  return typeof p.machineId !== 'string' || host === null || !host.followsHub(p.machineId)
}

/** Applying an update asks unless the host would install it by itself now (#1509, owner 2026-10-24); a host with no state asks */
export const applyAsks = (_params: unknown, host: RightsHost | null): boolean => host === null || !host.updateAtRest()

/** Every method's rights, by its name: the declarations' (rpc.ts `METHOD_RIGHTS`), which main.ts gives the transport */
export type MethodRights = ReadonlyMap<string, Rights>

/** What a limited call of `method` with `params` comes to: run it, or which class refuses it */
export function limitedRight(table: MethodRights, method: string, params: unknown, host: RightsHost | null = null): 'everyday' | 'asks' | 'window' | 'link' | 'bridge' | 'unknown' {
  const rights = table.get(method)
  if (rights === undefined) return 'unknown'
  if (typeof rights === 'object') return rights.asks(params, host) ? 'asks' : 'everyday'
  return rights
}

/** Whether `method`'s right depends on its parameters or the host (`{ asks, when }`): a limited call of it that runs went without a card */
export function conditionalRight(table: MethodRights, method: string): boolean {
  return typeof table.get(method) === 'object'
}

/**
 * Why a connection holding the limited credential may not make this call, or null if it may: the class
 * that refuses it and a sentence to show. An `asks` call goes to the person's card instead
 * (host-requests.ts) where the host has one; this sentence is for a host without it.
 */
export function limitedRefusal(
  table: MethodRights,
  method: string,
  params: unknown,
  host: RightsHost | null = null,
): { rights: Exclude<ReturnType<typeof limitedRight>, 'everyday'>; message: string } | null {
  const rights = limitedRight(table, method, params, host)
  switch (rights) {
    case 'everyday':
      return null
    case 'asks':
      return { rights, message: `${method} cannot be undone or widens what runs without asking, so it needs the person in the Centralu window` }
    case 'window':
      return { rights, message: `${method} is the person's own answer or the window's own state, so only the Centralu window can call it` }
    case 'link':
      return { rights, message: `${method} is for a computer linked to this one, not for the limited credential` }
    case 'bridge':
      return { rights, message: `${method} is a session's own tool channel, not for the limited credential` }
    case 'unknown':
      return { rights, message: `Unknown method ${method}` }
  }
}
