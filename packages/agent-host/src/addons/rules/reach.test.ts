import { describe, expect, it } from 'vitest'
import { mayCall } from './reach.js'

describe('who may call an add-on', () => {
  const inner = { projectId: 'p1', root: false }
  const root = { projectId: 'p1', root: true }
  const unsaid = { projectId: 'p1' }
  const homeless = { projectId: null }

  it.each([
    ['an inner add-on, from its own project', inner, 'p1', true],
    ['an inner add-on, from another project', inner, 'p2', false],
    ['an inner add-on, from the Assistant', inner, null, false],
    ['a root add-on, from its own project', root, 'p1', true],
    ['a root add-on, from another project', root, 'p2', true],
    ['a root add-on, from the Assistant', root, null, true],
    ['one not said to be a root, from another project', unsaid, 'p2', false],
    ['one with no project, from the Assistant', homeless, null, false],
    ['one with no project, from a project', homeless, 'p1', false],
  ])('%s', (_, addon, from, may) => {
    expect(mayCall(addon, from)).toBe(may)
  })
})
