import { describe, expect, it } from 'vitest'
import { projectNamed } from './project-lookup.js'

/** How a start reads the project it is given (sessions find shows each project with its name and short id) */

const SHOP = { id: '1f2e3d4c-0000-4000-8000-000000000000', name: 'web-shop' }
const NOTES = { id: '9a8b7c6d-0000-4000-8000-000000000000', name: 'notes' }

describe('projectNamed', () => {
  it('takes a project by its id, its short id as find shows it, or its name in any case', async () => {
    for (const ref of [SHOP.id, SHOP.id.slice(0, 8), 'web-shop', 'Web-Shop']) expect(await projectNamed(ref, [SHOP, NOTES], null), ref).toEqual({ ok: true, here: SHOP })
    // Fewer characters than find shows are not an id
    expect(await projectNamed(SHOP.id.slice(0, 4), [SHOP, NOTES], null)).toMatchObject({ ok: false })
  })

  it('answers a name no project has with the names like it, as the project argument takes them', async () => {
    expect(await projectNamed('web', [SHOP, NOTES], null)).toEqual({ ok: false, error: 'no project is named "web". Projects with similar names:\n- web-shop', like: ['web-shop'] })
    expect(await projectNamed('zzz', [SHOP, NOTES], null)).toEqual({ ok: false, error: 'no project is named "zzz".', like: [] })
  })
})
