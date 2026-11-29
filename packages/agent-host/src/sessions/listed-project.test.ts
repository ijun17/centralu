import { describe, expect, it } from 'vitest'
import { listedProject } from './listed-project.js'

describe('listedProject', () => {
  const nameOf = (id: string) => (id === 'p1' ? 'Shop' : undefined)

  it('names a project whose row is there', () => {
    expect(listedProject('p1', nameOf)).toBe('Shop')
  })

  it('says a project id whose row is gone is gone', () => {
    expect(listedProject('p2', nameOf)).toBe('(project no longer exists)')
  })

  it('says (none) for no project, null or empty', () => {
    expect(listedProject(null, nameOf)).toBe('(none)')
    expect(listedProject(undefined, nameOf)).toBe('(none)')
    expect(listedProject('', nameOf)).toBe('(none)')
  })
})
