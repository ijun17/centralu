import { describe, expect, it } from 'vitest'
import { appTitleOf, blockProjectIds, blockProjectOf, machineNameOf, projectMachineOf, sessionNameOf, sidebarProjectIdOf } from './names.js'

describe('the names the screen shows (#2174)', () => {
  it('an app without a name shows its id', () => {
    expect(appTitleOf({ name: 'Notes', appId: 'notes' })).toBe('Notes')
    expect(appTitleOf({ name: null, appId: 'notes' })).toBe('notes')
    expect(appTitleOf({ appId: 'notes' })).toBe('notes')
  })

  it('a machine the list does not hold yet shows its id', () => {
    expect(machineNameOf({ m1: { name: 'Studio' } }, 'm1')).toBe('Studio')
    expect(machineNameOf({}, 'm1')).toBe('m1')
  })

  it('a session on another computer says which one', () => {
    const machines = { m1: { name: 'Studio' } }
    expect(sessionNameOf(machines, { name: 'Parser' })).toBe('Parser')
    expect(sessionNameOf(machines, { name: 'Parser', machine: 'm1' })).toBe('Parser on Studio')
  })

  it('a project lives on this computer unless it names a machine', () => {
    const projects = { local: {}, away: { machine: 'm1' } }
    expect(projectMachineOf(projects, 'away')).toBe('m1')
    expect(projectMachineOf(projects, 'local')).toBeNull()
    expect(projectMachineOf(projects, 'gone')).toBeNull()
    expect(projectMachineOf(projects, null)).toBeNull()
  })

  it('a place is drawn in the project it was made of while that is listed, else in the one block its places share, never one of its own (#2677, #2920)', () => {
    const place = { machine: 'm1', placeOf: { hubId: 'hub', projectId: 'app' } }
    expect(sidebarProjectIdOf({ app: {}, 'm1.pl': place }, 'm1.pl')).toBe('app')
    expect(blockProjectIds({ 'm1.pl': place, app: {}, 'm1.own': {} })).toEqual(['app', 'm1.own'])
    const one = { placeOf: { hubId: 'hub', projectId: 'app', hubName: 'Mac' } }
    const two = { placeOf: { hubId: 'hub', projectId: 'app', hubName: 'Mac' } }
    const other = { placeOf: { hubId: 'hub', projectId: 'web' } }
    const away = { machine: 'm1', placeOf: { hubId: 'hub', projectId: 'app' } }
    const projects = { own: {}, p1: one, p2: two, p3: other, 'm1.p4': away }
    expect(blockProjectIds(projects)).toEqual(['own', 'places::hub:app', 'places::hub:web', 'places:m1:hub:app'])
    expect(sidebarProjectIdOf(projects, 'p2')).toBe('places::hub:app')
    expect(blockProjectOf(projects, 'places::hub:app')).toBe(one)
    expect(blockProjectIds({ p2: two })).toEqual(['places::hub:app'])
    expect(blockProjectOf({ p2: two }, 'places::hub:app')).toBe(two)
    expect([projectMachineOf(projects, 'places:m1:hub:app'), projectMachineOf(projects, 'places::hub:app')]).toEqual(['m1', null])
  })
})
