import { afterAll, beforeAll, expect } from 'vitest'
import { fixtureGit, removeTree, tempRoot } from './temp-dir.test-helpers.js'

export function sharedRepo(fill: (dir: string) => void): () => string {
  let dir = ''
  let made = ''
  const headAndRefs = () => fixtureGit(dir, ['show-ref', '--head'])
  beforeAll(() => {
    dir = tempRoot('cc-shared-repo-')
    fill(dir)
    made = headAndRefs()
  })
  afterAll(async () => {
    const left = headAndRefs()
    await removeTree(dir)
    expect(left, 'a test changed the repository this file shares').toBe(made)
  })
  return () => dir
}
