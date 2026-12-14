import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { Store } from './store.js'

const PLACE_FROM = { hub: { id: 'hub-1', name: 'hub' }, project: { id: 'p-hub', name: 'proj' } }

let store: Store
let raised: number
const db = () => (store as unknown as { db: Database.Database }).db
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  store = new Store(':memory:')
  raised = 0
  store.projectRoots.onChanged(() => raised++)
})
afterEach(() => store.close())

describe("the store's project roots signal (#2879)", () => {
  it.each([
    ['a project added', () => store.projects.addProject({ id: 'p2', path: '/tmp/p2', name: 'p2' })],
    ['a place made', () => store.projects.addPlace({ id: 'p2', path: '/tmp/p2', name: 'p2' }, PLACE_FROM)],
    ['a trust change', () => store.projects.setProjectTrusted('p1', true)],
    ['a project deleted', () => store.trash.deleteProject('p1')],
    ['a user-folder app carried into a project', () => store.adoption.carry('notes', { path: '/tmp/notes', name: 'notes', newId: 'p2' }, 'mark')],
  ])('is raised once, after the write, for %s', async (_what, write) => {
    store.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    await settled()
    raised = 0
    write()
    expect(raised).toBe(0)
    await settled()
    expect(raised).toBe(1)
  })

  it('is raised once for a burst of writes in one task', async () => {
    for (const id of ['a', 'b', 'c']) store.projects.addProject({ id, path: `/tmp/${id}`, name: id })
    store.projects.setProjectTrusted('a', true)
    await settled()
    expect(raised).toBe(1)
  })

  it('is not raised for a trust change of a project that is not there', async () => {
    expect(store.projects.setProjectTrusted('missing', true)).toBe(false)
    await settled()
    expect(raised).toBe(0)
  })

  it('is not raised when a place is rolled back', async () => {
    db().exec(`CREATE TEMP TRIGGER refuse_place BEFORE INSERT ON app_settings BEGIN SELECT RAISE(ABORT, 'refused'); END`)
    expect(() => store.projects.addPlace({ id: 'p2', path: '/tmp/p2', name: 'p2' }, PLACE_FROM)).toThrow(/refused/)
    await settled()
    expect(store.projects.projectRoots()).toEqual([])
    expect(raised).toBe(0)
  })

  it('is not raised when a project delete is rolled back', async () => {
    store.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    await settled()
    raised = 0
    db().exec(`CREATE TEMP TRIGGER refuse_delete BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT, 'refused'); END`)
    expect(() => store.trash.deleteProject('p1')).toThrow(/refused/)
    await settled()
    expect(store.projects.projectRoots().map((p) => p.id)).toEqual(['p1'])
    expect(raised).toBe(0)
  })
})
