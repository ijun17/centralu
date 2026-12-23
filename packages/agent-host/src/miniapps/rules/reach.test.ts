import { describe, expect, it } from 'vitest'
import { mayCall } from './reach.js'

describe('who may call a mini app', () => {
  const inner = { projectId: 'p1', root: false }
  const root = { projectId: 'p1', root: true }
  const unsaid = { projectId: 'p1' }
  const homeless = { projectId: null }

  it.each([
    ['an inner mini app, from its own project', inner, 'p1', true],
    ['an inner mini app, from another project', inner, 'p2', false],
    ['an inner mini app, from the Assistant', inner, null, false],
    ['a root mini app, from its own project', root, 'p1', true],
    ['a root mini app, from another project', root, 'p2', true],
    ['a root mini app, from the Assistant', root, null, true],
    ['one not said to be a root, from another project', unsaid, 'p2', false],
    ['one with no project, from the Assistant', homeless, null, false],
    ['one with no project, from a project', homeless, 'p1', false],
  ])('%s', (_, miniapp, from, may) => {
    expect(mayCall(miniapp, from)).toBe(may)
  })
})
