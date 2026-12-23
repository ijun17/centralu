import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../../dev-services/store.js'
import { UsedIn } from './used-in.js'
import type { MiniappIdent, UsedInChange } from './port.js'

const root: MiniappIdent = { projectId: 'p1', appId: 'memory', root: true }
const inner: MiniappIdent = { projectId: 'p1', appId: 'notes' }

let store: Store
let list: UsedIn
let changes: UsedInChange[]

beforeEach(() => {
  store = new Store(':memory:')
  list = new UsedIn(store.settings)
  changes = []
  list.onChanged((c) => changes.push(c))
})
afterEach(() => {
  vi.restoreAllMocks()
  store.close()
})

const stored = () => ['used_in:', 'miniapp_off:'].flatMap((p) => store.settings.settingKeys(p))

describe('the projects a mini app is used in', () => {
  it('is its own project until the person changes it, and nothing is stored for that', () => {
    expect(list.projectsOf(root)).toEqual(['p1'])
    expect([list.isOnFor(root, 'p1'), list.isOnFor(root, 'p2'), list.isOnFor(root, null)]).toEqual([true, false, false])
    list.write(root, ['p1', 'p2'])
    expect(new UsedIn(store.settings).projectsOf(root)).toEqual(['p1', 'p2'])
    list.write(root, ['p1'])
    expect(stored()).toEqual([])
  })

  it('may leave out its own project', () => {
    list.write(root, ['p2'])
    expect(list.projectsOf(root)).toEqual(['p2'])
    expect(list.isOnFor(root, 'p1')).toBe(false)
  })

  it('gives a mini app without a project no project of its own', () => {
    expect(list.projectsOf({ projectId: null, appId: 'helper' })).toEqual([])
  })

  it('keeps a mini app inside a project to that project, whatever was stored while it was a root mini app', () => {
    expect(() => list.write(inner, ['p1', 'p2'])).toThrow('A mini app inside a project can only be used in that project')
    expect(list.projectsOf(inner)).toEqual(['p1'])
    list.write({ ...inner, root: true }, ['p2'])
    expect(list.projectsOf(inner)).toEqual(['p1'])
    list.write(inner, [])
    expect([list.projectsOf(inner), list.isOff(inner)]).toEqual([[], false])
  })

  it('tells what was added and what was removed, and nothing when nothing changed', () => {
    list.write(root, ['p1', 'p2', 'p2'])
    list.write(root, ['p2', 'p1'])
    list.write(root, ['p2'])
    expect(changes).toEqual([
      { miniapp: root, added: ['p2'], removed: [] },
      { miniapp: root, added: [], removed: ['p1'] },
    ])
  })

  it('reads a list it cannot read as no project', () => {
    store.settings.setAppSetting('used_in:p1/memory', '{broken')
    expect(list.projectsOf(root)).toEqual([])
  })
})

describe('off and an empty list are two things (#3018)', () => {
  it('off is used in no project and keeps the list, which on again gives back', () => {
    list.write(root, ['p1', 'p2'])
    list.setOff(root, true)
    expect([list.isOff(root), list.projectsOf(root), list.isOnFor(root, 'p1')]).toEqual([true, ['p1', 'p2'], false])
    list.setOff(root, false)
    expect([list.isOff(root), list.projectsOf(root), list.isOnFor(root, 'p2')]).toEqual([false, ['p1', 'p2'], true])
  })

  it('an empty list is not off, and a list changed while off stays off', () => {
    list.write(root, [])
    expect([list.isOff(root), list.projectsOf(root)]).toEqual([false, []])
    list.setOff(root, true)
    list.write(root, ['p2'])
    expect([list.isOff(root), list.isOnFor(root, 'p2')]).toEqual([true, false])
  })

  it('tells of the switch as of the projects it takes away and gives back, also when there are none', () => {
    list.setOff(root, true)
    list.setOff(root, true)
    list.write(root, ['p2'])
    list.setOff(root, false)
    list.write(root, [])
    list.setOff(root, true)
    expect(changes).toEqual([
      { miniapp: root, added: [], removed: ['p1'] },
      { miniapp: root, added: [], removed: [] },
      { miniapp: root, added: ['p2'], removed: [] },
      { miniapp: root, added: [], removed: ['p2'] },
      { miniapp: root, added: [], removed: [] },
    ])
  })

  it.each([['1', true], ['true', false], ['', false]] as const)('reads what an earlier build stored as %j', (value, off) => {
    store.settings.setAppSetting('miniapp_off:p1/memory', value)
    expect([list.isOff(root), list.projectsOf(root)]).toEqual([off, ['p1']])
  })

  it('stores an empty list as a list, which an earlier build reads as no project, so as off', () => {
    list.write(root, [])
    expect(stored()).toEqual(['used_in:p1/memory'])
    expect(store.settings.appSetting('used_in:p1/memory')).toBe('[]')
  })
})

describe('a deleted project', () => {
  it('leaves every list, and takes the lists of its own mini apps with it', () => {
    const other: MiniappIdent = { projectId: 'p2', appId: 'board', root: true }
    list.write(root, ['p1', 'p2'])
    list.write(other, ['p1'])
    list.setOff({ projectId: 'p2', appId: 'gone' }, true)
    list.forgetProject('p2')
    expect(list.projectsOf(root)).toEqual(['p1'])
    expect(stored()).toEqual([])
  })

  it('that was the only one on a list leaves the mini app on, with an empty list', () => {
    list.write(root, ['p2'])
    list.forgetProject('p2')
    expect([list.projectsOf(root), list.isOff(root)]).toEqual([[], false])
  })

  it('that an earlier build deleted leaves every list at the next start', () => {
    const elsewhere: MiniappIdent = { projectId: 'p1', appId: 'board', root: true }
    list.write(root, ['p1', 'gone', 'p2'])
    list.write(elsewhere, ['gone'])
    list.forgetProjectsNotIn(['p1', 'p2'])
    expect(list.projectsOf(root)).toEqual(['p1', 'p2'])
    expect(list.projectsOf(elsewhere)).toEqual([])
  })
})
