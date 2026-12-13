import { describe, expect, it, vi } from 'vitest'

const listing = vi.hoisted(() => ({ names: ['proj', 'shot.png'] }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  const entry = (name: string) => ({ name, isSymbolicLink: () => false })
  return {
    ...fs,
    readdirSync: () => listing.names.map(entry),
    readlinkSync: () => {
      throw Object.assign(new Error('not a link'), { code: 'EINVAL' })
    },
    lstatSync: () => {
      throw Object.assign(new Error('no such file'), { code: 'ENOENT' })
    },
  }
})

const { walkLinksSync } = await import('./link-walk.js')

describe('walkLinksSync: a name its folder does not list', () => {
  it('lets a plain name that is simply not there through, as the walk then reaches nothing', () => {
    expect(walkLinksSync('C:/proj/missing.png')).toEqual({ ok: true })
  })

  it.each([
    ['a trailing dot, which Windows trims to the listed name', 'C:/proj/shot.png.'],
    ['a trailing space, which Windows trims to the listed name', 'C:/proj/shot.png '],
    ['an alternate data stream, which opens a hidden stream of the listed file', 'C:/proj/shot.png:payload'],
    ['a short name that matches no entry, which Windows may still resolve to a link', 'C:/proj/SHOT~1.PNG'],
  ])('refuses as unchecked a name with %s', (_why, path) => {
    const walk = walkLinksSync(path)
    expect(walk).toMatchObject({ ok: false, reason: 'unchecked' })
  })
})
