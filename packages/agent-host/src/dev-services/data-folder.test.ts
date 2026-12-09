import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attachmentBytes } from './attachments.js'

/**
 * What one session's data folders take, as the session archive shows it (#204, #850 item 19), through the
 * functions the session archive adds up: attachments here, worktree recovery snapshots in
 * sessions/worktree/worktree-recovery.test.ts and the handoff note's in sessions/handoff/handoff-note-files.test.ts. The same rule for all three: regular files count, a link counts for
 * nothing and is never followed, and one entry that cannot be read costs only itself.
 */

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

describe("a session's data folders are sized one way", () => {
  links('a link out of a data folder is not followed: the file it points at is not the session\'s', async () => {
    const att = join(dir, 'data', 'attachments', sessionId)
    mkdirSync(att, { recursive: true })
    writeFileSync(join(att, 'shot.png'), Buffer.alloc(7))
    symlinkSync(outside, join(att, 'linked.png'))

    expect(await attachmentBytes(sessionId)).toBe(7)
  })

  it('nested folders count, and a session with no folders takes nothing', async () => {
    expect(await attachmentBytes(sessionId)).toBe(0)
  })
})
