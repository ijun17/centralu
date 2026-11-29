import { describe, expect, it } from 'vitest'
import { projectLabel } from './project-label.js'

describe('projectLabel', () => {
  const nameOf = (id: string) => (id === 'p1' ? 'Shop' : undefined)

  it('names a project whose row is there', () => {
    expect(projectLabel('p1', nameOf)).toBe('Shop')
  })

  it('says a project id whose row is gone is gone', () => {
    expect(projectLabel('p2', nameOf)).toBe('(project no longer exists)')
  })

  it('says (none) for no project, null or empty', () => {
    expect(projectLabel(null, nameOf)).toBe('(none)')
    expect(projectLabel(undefined, nameOf)).toBe('(none)')
    expect(projectLabel('', nameOf)).toBe('(none)')
  })
})
