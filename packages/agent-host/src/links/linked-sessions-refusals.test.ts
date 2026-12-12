import { describe, expect, it } from 'vitest'
import type { LinkedProject, LinkedSessions } from '../sessions/remote/port.js'
import type { AcrossFact } from '../kernel/across-fact.js'
import { linkedReader } from '../sessions/remote/linked-reader.test-helpers.js'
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
  ['makePlace', (r) => r.makePlace('m2', { project: { id: 'p1', name: 'apps' }, git: 'https://example.com/apps.git', branch: 'b' }), NO_MACHINE],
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

describe('a machine unlinked between its lookup and the act', () => {
  it('is refused as away, and nothing is routed', async () => {
    let looked = 0
    const routed: string[] = []
    const reader = linkedReader(() => (looked++ === 0 ? [m1] : []), async (method) => {
      routed.push(method)
      return {}
    })
    expect(await reader.interrupt('m1.s1')).toEqual({ ok: false, said: expect.objectContaining({ fact: 'away', computer: 'Box' }) })
    expect(routed).toEqual([])
  })
})

// A machine's refusal of a new project reaches the hub in that machine's own sentence (owner 12-05: a rare admin error is not a fact)
describe("a machine's new project refusal", () => {
  it("is the machine's sentence, at the preview and after it", async () => {
    const preview = (answer: unknown) => linkedReader(() => [m1], async () => answer).previewProject('m1', spec)
    expect(await preview({ parent: '/srv', path: null, error: 'There is no folder at /srv.' })).toEqual({ ok: false, error: 'There is no folder at /srv.' })
    const refusing = linkedReader(() => [m1], async () => Promise.reject(new Error('Something named "x" is already in /srv'))).createProject('m1', spec)
    expect(await refusing).toEqual({ ok: false, said: { fact: 'failed', computer: m1.name, cause: 'Something named "x" is already in /srv' } })
  })
})
