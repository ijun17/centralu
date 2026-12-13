import { describe, expect, it } from 'vitest'
import { cloneOfOrigin } from './place-copy.js'

describe('how a place gets its project', () => {
  it('sends an http(s) origin without its user or token and shows the repository by its key alone, so no answer carries a credential', () => {
    const copy = cloneOfOrigin({ isRepo: true, origin: 'https://me:ghp_secret@github.com/me/app.git' })
    expect(copy).toEqual({ git: 'https://github.com/me/app.git', key: 'github.com/me/app' })
    expect(JSON.stringify(copy)).not.toContain('ghp_secret')
  })

  it('keeps the user of an ssh origin, which is how ssh signs in', () => {
    expect(cloneOfOrigin({ isRepo: true, origin: 'git@github.com:me/app.git' })).toMatchObject({ git: 'git@github.com:me/app.git' })
  })

  it('says why a project cannot be copied: not a repository, no origin, an origin only this computer reaches', () => {
    expect(cloneOfOrigin({ isRepo: false, origin: null })).toEqual({ cannot: 'not_git' })
    expect(cloneOfOrigin({ isRepo: true, origin: null })).toEqual({ cannot: 'no_origin' })
    expect(cloneOfOrigin({ isRepo: true, origin: '/home/me/app' })).toEqual({ cannot: 'local_origin' })
  })
})
