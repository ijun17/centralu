import { describe, expect, it } from 'vitest'
import { effectOf } from './host-request-targets.js'

describe("an agent's project delete says what happens to the folder (#2874)", () => {
  it('says the folder stays, or that it moves to the Trash of its computer when the delete asks', () => {
    expect(effectOf('projects.delete', { projectId: 'p1' })).toMatch(/Its folder stays\. $/)
    expect(effectOf('projects.delete', { projectId: 'p1', deleteFiles: true })).toMatch(/Its folder moves to the Trash of the computer it is on\. $/)
  })
})
