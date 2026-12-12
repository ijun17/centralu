import { describe, expect, it } from 'vitest'
import type { LinkedSessions } from '../kernel/linked-sessions.js'
import { PROJECT_LOOKUP_TEXTS } from '../tools/project-texts.js'
import { projectNamed as lookup } from './project-lookup.js'

const projectNamed = (...a: Parameters<typeof lookup> extends [...infer A, unknown] ? A : never) => lookup(...a, PROJECT_LOOKUP_TEXTS)

/** How a start reads the project it is given (sessions find shows each project with its name and short id) */

const SHOP = { id: '1f2e3d4c-0000-4000-8000-000000000000', name: 'web-shop' }
const NOTES = { id: '9a8b7c6d-0000-4000-8000-000000000000', name: 'notes' }

describe('projectNamed', () => {
  it('takes a project by its id, its short id as find shows it, or its name in any case', async () => {
    for (const ref of [SHOP.id, 'p_1f2e3d4c', 'web-shop', 'Web-Shop']) expect(await projectNamed(ref, [SHOP, NOTES], null), ref).toEqual({ ok: true, here: SHOP })
    // Only the id as find shows it (design §0 C): neither fewer characters nor the bare short id without its p_
    for (const ref of [SHOP.id.slice(0, 4), SHOP.id.slice(0, 8)]) expect(await projectNamed(ref, [SHOP, NOTES], null), ref).toMatchObject({ ok: false })
  })

  it('answers a name no project has with the names like it, as the project argument takes them', async () => {
    expect(await projectNamed('web', [SHOP, NOTES], null)).toEqual({ ok: false, error: 'no project is named "web". Projects with similar names:\n- web-shop', like: ['web-shop'] })
    expect(await projectNamed('zzz', [SHOP, NOTES], null)).toEqual({ ok: false, error: 'no project is named "zzz".', like: [] })
  })
})

/*
 * #1547: a start names a project by `matchProjects` (one tiered match, exact then any case, over this computer and the
 * machines), and a qualified name speaks only of its own machine.
 */
describe('projectNamed across machines (#1547)', () => {
  const SITE = { id: 'p1', name: 'site' }
  const desk = (name: string) => ({ id: 'm2.pd', name, machine: 'Desk', machineId: 'm2', path: '/d', defaultTool: null })
  const laptopDown = { machine: 'Laptop', machineId: 'm1', said: { fact: 'away' as const, computer: 'Laptop' } }
  const deskUp = { machine: 'Desk', machineId: 'm2' }
  type Lookup = Awaited<ReturnType<LinkedSessions['projects']>>
  const reader = (projects: Lookup['projects'], away: Lookup['away'] = []) => {
    const lookups: unknown[] = []
    const fake: Pick<LinkedSessions, 'projects'> = {
      projects: async (need) => {
        lookups.push(need)
        return { projects, away, machines: [deskUp] }
      },
    }
    const r = fake as LinkedSessions
    return { r, lookups }
  }

  it("takes the machine's exact name before this computer's name in another case", async () => {
    expect(await projectNamed('Site', [SITE], reader([desk('Site')]).r)).toMatchObject({ ok: true, there: { id: 'm2.pd' } })
  })

  it("finds a machine's project in another case at once, without trying a machine that is down", async () => {
    const { r, lookups } = reader([desk('Notes')], [laptopDown])
    expect(await projectNamed('notes', [SITE], r)).toMatchObject({ ok: true, there: { id: 'm2.pd' } })
    expect(lookups).toHaveLength(1)
  })

  // A place is named as its project; find and the window draw it inside that project, so a name means that project alone
  it('takes the project here for a name its place on a machine shares, and the place once that project is gone (#2677)', async () => {
    const place = { ...desk('site'), id: 'm2.pl', placeOf: SITE.id }
    expect(await projectNamed('site', [SITE], reader([place]).r)).toEqual({ ok: true, here: SITE })
    expect(await projectNamed('m2.pl', [SITE], reader([place]).r)).toMatchObject({ ok: false })
    expect(await projectNamed('site', [], reader([place]).r)).toMatchObject({ ok: true, there: { id: 'm2.pl' } })
  })

  it('still refuses one name that is on this computer and on a machine, in the same case', async () => {
    expect(await projectNamed('site', [SITE], reader([desk('site')]).r)).toMatchObject({ ok: false, error: expect.stringContaining('More than one project is called that') })
  })

  it('refuses two projects of one name on this computer and lists both', async () => {
    const r = await projectNamed('site', [SITE, { id: 'p2', name: 'site' }], reader([]).r)
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('More than one project is called that') })
    expect(r.ok ? '' : r.error).toContain('[p1]')
    expect(r.ok ? '' : r.error).toContain('[p2]')
  })

  it('a qualified id of a machine that is up with no projects speaks of no other machine', async () => {
    const r = await projectNamed('m2.typo', [SITE], reader([], [laptopDown]).r)
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('no project is named') })
    expect(r.ok ? '' : r.error).not.toContain('Laptop')
  })

  it('a qualified name that is nowhere speaks only of its own machine, not of another that is down', async () => {
    const r = await projectNamed('Desk/typo', [SITE], reader([desk('apps')], [laptopDown]).r)
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('no project is named') })
    expect(r.ok ? '' : r.error).not.toContain('Laptop')
  })
})
