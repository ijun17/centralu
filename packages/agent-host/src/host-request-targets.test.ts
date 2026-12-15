import { describe, expect, it } from 'vitest'
import { effectOf } from './host-request-targets.js'

describe("an agent's project delete says what happens to the folder (#2874)", () => {
  it('says the folder stays, or that its computer is asked to move it to its Trash when the delete asks', () => {
    expect(effectOf('projects.delete', { projectId: 'p1' })).toMatch(/Its folder stays\. $/)
    expect(effectOf('projects.delete', { projectId: 'p1', deleteFiles: true })).toMatch(/asks the computer it is on to move its folder to its Trash; the folder stays if that computer cannot\. $/)
  })
})
