import { describe, expect, it } from 'vitest'
import type { LinkedProject, LinkedSessions } from '../adapters/contract.js'
import type { AcrossFact } from '../mail/across-fact.js'
import { linkedReader } from './linked-reader.test-helpers.js'
import { Qualifier } from './qualifier.js'
import type { RoutedMachine } from './router.js'

/**
 * What every method that acts on a linked machine answers for an id no linked machine owns: the same fact for each kind of id (the tools word it,
 * tools/remote-texts.ts `acrossRefused`). Nothing is sent anywhere.
 */

const sent: string[] = []
const m1: RoutedMachine = {
  id: 'm1',
  name: 'Box',
  q: new Qualifier('m1', 1),
  reachable: true,
  call: async (method) => {
    sent.push(method)
    return []
  },
  lastKnown: () => null,
  observe: () => {},
  hides: () => false,
}

const project: LinkedProject = { id: 'm2.p1', name: 'apps', path: '/srv/apps', defaultTool: 'claude', machine: 'Other', machineId: 'm2' }
const spec = { name: 'x' }

type Call = (r: LinkedSessions) => Promise<unknown>
const NOT_SESSION: AcrossFact = { fact: 'no_session' }
const NOT_PROJECT: AcrossFact = { fact: 'no_project' }
const NO_MACHINE: AcrossFact = { fact: 'unlinked', computer: 'm2' }

const CASES: [string, Call, AcrossFact][] = [
  ['updateSettings', (r) => r.updateSettings('m2.s1', { model: 'opus' }), NOT_SESSION],
  ['interrupt', (r) => r.interrupt('m2.s1'), NOT_SESSION],
  ['deleteSession', (r) => r.deleteSession('m2.s1'), NOT_SESSION],
  ['read', (r) => r.read('m2.s1', 10), NOT_SESSION],
  ['createSession', (r) => r.createSession(project, {}), NOT_PROJECT],
  ['origin', (r) => r.origin(project), NOT_PROJECT],
  ['hubAuto', (r) => r.hubAuto('m2'), NO_MACHINE],
  ['previewProject', (r) => r.previewProject('m2', spec), NO_MACHINE],
  ['createProject', (r) => r.createProject('m2', spec), NO_MACHINE],
  ['inspectFolder', (r) => r.inspectFolder('m2', '/srv'), NO_MACHINE],
  ['addProject', (r) => r.addProject('m2', '/srv'), NO_MACHINE],
]

describe('an id no linked machine owns', () => {
  it.each(CASES)('%s is refused with the same fact, and nothing is sent', async (_name, call, said) => {
    sent.length = 0
    const routed: string[] = []
    const reader = linkedReader(() => [m1], async (method) => {
      routed.push(method)
      return {}
    })
    expect(await call(reader)).toEqual({ ok: false, said })
    expect(sent).toEqual([])
    expect(routed).toEqual([])
  })
})

// A machine's preview refusal reaches the hub as its fact (protocol `projects.createPreview`'s `refusal`), never its sentence
describe("a machine's new project preview refusal", () => {
  const preview = (answer: unknown) => linkedReader(() => [m1], async () => answer).previewProject('m1', spec)

  it('is the fact the machine sent, and an older machine\'s sentence is the cause', async () => {
    const refusal = { reason: 'name_taken', name: 'x', parent: '/srv' }
    expect(await preview({ parent: '/srv', path: null, error: 'Something named "x" is already in /srv — choose another name.', refusal })).toEqual({ ok: false, refusal })
    expect(await preview({ parent: '/srv', path: null, error: 'There is no folder at /srv.' })).toEqual({ ok: false, refusal: { reason: 'failed', cause: 'There is no folder at /srv.' } })
    expect(await preview({ parent: '/srv', path: null, error: 'x', refusal: { reason: 'newer_word' } })).toEqual({ ok: false, refusal: { reason: 'other', word: 'newer_word' } })
  })
})

// A refusal after a passing preview carries the machine's fact (protocol.md §5 `data`), for the call's owner to read with its schema
describe("a machine's refusal of an act on it", () => {
  it('keeps the fact the machine sent, and a code without one as its word alone', async () => {
    const refusing = (err: Error) => linkedReader(() => [m1], async () => Promise.reject(err)).createProject('m1', spec)
    const data = { reason: 'name_taken', name: 'x', parent: '/srv' }
    expect(await refusing(Object.assign(new Error('Something named "x" is already in /srv'), { code: 'refused', data }))).toEqual({ ok: false, said: { fact: 'refused', computer: m1.name, why: 'name_taken', data } })
    expect(await refusing(Object.assign(new Error('Session not found'), { code: 'session_not_found' }))).toEqual({ ok: false, said: { fact: 'refused', computer: m1.name, why: 'session_not_found' } })
  })
})
