import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { NormalizedEvent, eventEnum } from './events.js'
import { nextStateFor } from './session-state.js'

/** The enums on events dropped whole on a word they do not know, on purpose, by path */
const DROPPED = [
  // An unknown step of a view's life is safest dropped: every word closes, reopens or rewrites a view (ui/src/store/apps.ts)
  'app_view.phase',
]

/**
 * The enums on events with no fallback yet, by path (#2734): a newer host's word in one drops the whole event in an older
 * window. This list may only shrink; a field leaves it by taking `eventEnum`.
 */
const HELD = [
  'user_message.attachments[].kind',
  'approval_request.detail.change',
  'approval_request.detail.difficulty',
  'approval_request.detail.preset',
  'approval_request.detail.autoWithheld',
  'approval_request.detail.action',
  'approval_resolved.decision',
  'usage_update.request.cacheTtl',
  'activity.activity',
  'settings_changed.permissionPreset',
  'tool_setup.setup.state',
  'tool_setup.setup.install',
  'tool_setup.setup.signIn',
  'tool_setup.setup.failure.reason',
  'machine_status.machine.versions.older',
  'machine_status.machine.handover.state',
  'host_handover.handover.state',
  'error.error.code',
]

/** Every enum under `schema` that no `.catch` wraps, by path; a kind of schema the walk does not know fails it */
function enumsWithoutFallback(schema: z.core.$ZodType, path: string, found: Set<string>, caught = false): Set<string> {
  if (schema instanceof z.ZodEnum) {
    if (!caught) found.add(path)
  } else if (schema instanceof z.ZodCatch) enumsWithoutFallback(schema.unwrap(), path, found, true)
  else if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable || schema instanceof z.ZodDefault) {
    enumsWithoutFallback(schema.unwrap(), path, found, caught)
  } else if (schema instanceof z.ZodObject) {
    for (const [key, field] of Object.entries(schema.shape)) enumsWithoutFallback(field, `${path}.${key}`, found)
  } else if (schema instanceof z.ZodUnion) {
    // Words written as literals are an enum by another name; one literal alone is a fixed value
    if (schema.options.length > 1 && schema.options.every((o) => o instanceof z.ZodLiteral)) {
      if (!caught) found.add(path)
      return found
    }
    for (const option of schema.options) {
      const type = option instanceof z.ZodObject ? option.shape.type : undefined
      // An event's own branch is named by its type; a union inside one keeps the path it is at
      enumsWithoutFallback(option, path === '' && type instanceof z.ZodLiteral ? String(type.value) : path, found)
    }
  } else if (schema instanceof z.ZodArray) enumsWithoutFallback(schema.element, `${path}[]`, found)
  else if (schema instanceof z.ZodRecord) {
    enumsWithoutFallback(schema.keyType, `${path}{key}`, found)
    enumsWithoutFallback(schema.valueType, `${path}{}`, found)
  }
  else if (![z.ZodString, z.ZodNumber, z.ZodBoolean, z.ZodLiteral, z.ZodUnknown].some((leaf) => schema instanceof leaf)) {
    throw new Error(`${path}: a ${schema._zod.def.type} schema the walk does not read`)
  }
  return found
}

describe('an enum on an event has a fallback (#2734, protocol.md §4)', () => {
  it('every enum on every event takes eventEnum, but those dropped on purpose and those held', () => {
    expect([...enumsWithoutFallback(NormalizedEvent, '', new Set())].sort()).toEqual([...DROPPED, ...HELD].sort())
  })

  it('reads words written as literals and an enum of record keys, not one literal alone', () => {
    const shape = z.object({ words: z.union([z.literal('x'), z.literal('y')]), keyed: z.record(z.enum(['k']), z.string()), fixed: z.literal('one') })
    expect([...enumsWithoutFallback(shape, '', new Set())].sort()).toEqual(['.keyed{key}', '.words'])
  })

  it('a newer host`s word reads as the fallback, an absent optional one stays absent, and a known word as itself', () => {
    const state = z.object({ s: eventEnum(['idle', 'working'], 'working'), o: eventEnum(['a', 'b'], undefined) })
    expect(state.parse({ s: 'paused', o: 'c' })).toEqual({ s: 'working', o: undefined })
    expect(state.parse({ s: 'idle' })).toEqual({ s: 'idle' })
    expect(state.parse({ s: 'idle', o: 'b' })).toEqual({ s: 'idle', o: 'b' })
  })

  it('an older window keeps a state_change with a state it does not know, as no change', () => {
    const e = NormalizedEvent.parse({ type: 'state_change', sessionId: 's1', state: 'some_new_state' })
    expect(e).toMatchObject({ type: 'state_change', state: 'unchanged' })
    expect(nextStateFor(e)).toBeNull()
  })
})
