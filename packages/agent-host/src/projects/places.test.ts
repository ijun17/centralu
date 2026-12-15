import { afterEach, describe, expect, it } from 'vitest'
import { errnoCode } from '../os/errors.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { moveAside, type MoveAside } from './places.js'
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

const codeOf = (move: MoveAside | null) => (move && !move.moved ? errnoCode(move.error) : null)

describe('moving a place aside (#2932)', () => {
  it('stops at once on an error no wait clears', async () => {
    const { to } = place()
    const started = Date.now()
    expect(codeOf(await moveAside(join(to, '..', 'missing'), to, () => true, undefined, [0, 60_000]))).toBe('ENOENT')
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it('does not move it once it may not be moved, as when a session has come into it', async () => {
    const { from, to } = place()
    expect(await moveAside(from, to, () => false)).toBeNull()
    expect([existsSync(from), existsSync(to)]).toEqual([true, false])
  })

  it.runIf(process.platform === 'win32')('on Windows, tries again while something still holds it, and moves it once that lets go', async () => {
    const { from, to, inner } = place()
    const holder = watch(inner, { recursive: true }, () => {})
    setTimeout(() => holder.close(), 2_500)
    expect(await moveAside(from, to, () => true, undefined, [0, 3_000])).toEqual({ moved: true })
    expect([existsSync(from), existsSync(to)]).toEqual([false, true])
  })

  it.runIf(process.platform === 'win32')('on Windows, gives up with the error after its last try, or at once and without trying again when the host stops, leaving the place where it was', async () => {
    const { from, to, inner } = place()
    const holder = watch(inner, { recursive: true }, () => {})
    try {
      expect(codeOf(await moveAside(from, to, () => true, undefined, [0, 100]))).toBe('EPERM')
      const stopping = new AbortController()
      setTimeout(() => stopping.abort(), 100)
      const started = Date.now()
      expect(await moveAside(from, to, () => true, stopping.signal, [0, 60_000])).toBeNull()
      expect(Date.now() - started).toBeLessThan(30_000)
      expect([existsSync(from), existsSync(to)]).toEqual([true, false])
    } finally {
      holder.close()
    }
  })
})
