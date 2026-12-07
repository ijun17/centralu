import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { repairWorktreeRecoveryRemovals, worktreeRecoveryBytes, worktreeRecoveryDir } from './worktree-recovery.js'

describe('recovery folders a crashed purge left aside (#647)', () => {
  let dir: string

  beforeEach(() => {
    dir = tempRoot('cc-recovery-')
    vi.stubEnv('CC_DATA_DIR', join(dir, 'data'))
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await removeTree(dir)
  })

  it('repairs the other folders when one folder left by a purge cannot be repaired (#647)', async () => {
    const root = join(dir, 'data', 'worktree-recovery')
    const [blocked, other] = [randomUUID(), randomUUID()].sort() as [string, string]
    // The blocked session's own name is taken by a file, so its snapshots cannot be moved back
    mkdirSync(join(root, `${blocked}.purging-1`, 'snap'), { recursive: true })
    writeFileSync(join(root, blocked), '')
    mkdirSync(join(root, `${other}.purging-2`, 'snap'), { recursive: true })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await repairWorktreeRecoveryRemovals(() => true)
      expect(log).toHaveBeenCalledWith(expect.stringContaining(`${blocked}.purging-1`))
    } finally {
      log.mockRestore()
    }
    expect(existsSync(join(root, other, 'snap'))).toBe(true)
    expect(existsSync(join(root, `${other}.purging-2`))).toBe(false)
    expect(existsSync(join(root, `${blocked}.purging-1`, 'snap'))).toBe(true)
  })
})

describe("a session's recovery snapshots are sized as its other data folders (#204, #850 item 19)", () => {
  // Windows needs a privilege to create a symbolic link; the rule is the same there
  const links = process.platform === 'win32' ? it.skip : it
  let dir = ''
  let outside = ''
  const sessionId = randomUUID()

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-data-bytes-')))
    vi.stubEnv('CC_DATA_DIR', join(dir, 'data'))
    outside = join(dir, 'outside.bin')
    writeFileSync(outside, Buffer.alloc(10_000))
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  function plantRecovery(): string {
    const snap = join(worktreeRecoveryDir(sessionId), randomUUID())
    mkdirSync(snap, { recursive: true })
    writeFileSync(join(snap, 'snapshot.json'), Buffer.alloc(100))
    writeFileSync(join(snap, '0.patch'), Buffer.alloc(23))
    return snap
  }

  links('a link to nothing inside a recovery snapshot costs only itself, not the snapshot beside it', async () => {
    const snap = plantRecovery()
    symlinkSync(join(dir, 'gone'), join(snap, 'dangling'))

    expect(await worktreeRecoveryBytes(sessionId)).toBe(123)
  })

  links('a link out of a recovery snapshot is not followed: the file it points at is not the session\'s', async () => {
    const snap = plantRecovery()
    symlinkSync(outside, join(snap, 'out'))
    symlinkSync(dir, join(snap, 'out-dir'))

    expect(await worktreeRecoveryBytes(sessionId)).toBe(123)
  })

  it('nested snapshots count, and a session with none takes nothing', async () => {
    expect(await worktreeRecoveryBytes(sessionId)).toBe(0)

    plantRecovery()
    plantRecovery()
    expect(await worktreeRecoveryBytes(sessionId)).toBe(246)
  })
})
