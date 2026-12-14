import { afterEach, describe, expect, it } from 'vitest'
import { errnoCode } from '../os/errors.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { moveAside } from './places.js'
import { realOs } from '../os/real.js'

const { files: { mkdirSync, existsSync, watch, writeFileSync }, paths: { path: { join } } } = realOs()

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(removeTree))
})

const place = () => {
  const root = tempRoot('cc-move-aside-')
  roots.push(root)
  mkdirSync(join(root, 'place', 'clone', 'sub'), { recursive: true })
  writeFileSync(join(root, 'place', 'clone', 'sub', 'f.txt'), '')
  return { from: join(root, 'place'), to: join(root, '.gone-place'), inner: join(root, 'place', 'clone') }
}

describe('moving a place aside (#2932)', () => {
  it('stops at once on an error no wait clears', async () => {
    const { to } = place()
    const started = Date.now()
    expect(errnoCode(await moveAside(join(to, '..', 'missing'), to, [0, 60_000]))).toBe('ENOENT')
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it.runIf(process.platform === 'win32')('on Windows, tries again while something still holds it, and moves it once that lets go', async () => {
    const { from, to, inner } = place()
    const holder = watch(inner, { recursive: true }, () => {})
    setTimeout(() => holder.close(), 2_500)
    expect(await moveAside(from, to, [0, 3_000])).toBeNull()
    expect([existsSync(from), existsSync(to)]).toEqual([false, true])
  })

  it.runIf(process.platform === 'win32')('on Windows, gives up with the error after its last try, leaving the place where it was', async () => {
    const { from, to, inner } = place()
    const holder = watch(inner, { recursive: true }, () => {})
    try {
      expect(errnoCode(await moveAside(from, to, [0, 100]))).toBe('EPERM')
      expect([existsSync(from), existsSync(to)]).toEqual([true, false])
    } finally {
      holder.close()
    }
  })
})
