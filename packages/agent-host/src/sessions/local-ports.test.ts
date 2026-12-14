import { afterEach, expect, it } from 'vitest'
import { Store } from '../dev-services/store.js'
import { localDirectory } from './local-ports.js'

const store = new Store()
afterEach(() => store.close())

it('lists a place of this machine with the project it was made of, so sessions find draws it there (#2920)', async () => {
  store.projects.addPlace({ id: 'pl', path: '/x/places/pl/shop', name: 'shop' }, { hub: { id: 'hub', name: 'Mac' }, project: { id: 'p-hub', name: 'shop' } })
  store.projects.addProject({ id: 'own', path: '/x/own', name: 'own' })
  const { projects } = await localDirectory({ meta: new Map(), store }).sidebar()
  expect(projects).toEqual([
    { id: 'pl', name: 'shop', machine: null, machineId: null, trusted: true, placeOf: 'p-hub' },
    { id: 'own', name: 'own', machine: null, machineId: null, trusted: false },
  ])
})
