/**
 * A Codex thread follows the session's folder (#2532). Measured on codex-cli 0.172.0 (Windows signed out, macOS signed in):
 * a resume without `cwd` keeps the folder the thread was started in, and after that folder moved the turn's commands
 * failed; with `cwd` they ran in the new one. Codex stores the folder as `thread/start` was given it but as the canonical
 * path after a resume (macOS `/var/…` became `/private/var/…`), and `thread/list` filters by the stored string.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const listed = vi.hoisted(() => ({ asked: [] as string[], rows: new Map<string, unknown[]>() }))

vi.mock('./short-lived.js', () => ({
  withCodexClient: async (_o: unknown, fn: (c: { request: (m: string, p: { cwd: string }) => Promise<unknown> }) => Promise<unknown>) =>
    fn({
      request: (_m, p) => {
        listed.asked.push(p.cwd)
        return Promise.resolve({ data: listed.rows.get(p.cwd) ?? [] })
      },
    }),
}))

const { resumeThreadParams } = await import('./thread-open.js')
const { listCodexThreads, threadListToSummaries } = await import('./history.js')

let root: string
let real: string
let linked: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'codex-folder-'))
  real = join(root, 'real')
  mkdirSync(real)
  linked = join(root, 'linked')
  // A junction needs no rights on Windows, and is what a link to a folder is there
  symlinkSync(real, linked, process.platform === 'win32' ? 'junction' : 'dir')
  real = realpathSync.native(real)
  listed.asked.length = 0
  listed.rows.clear()
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

const row = (id: string, cwd: string, updatedAt: number) => ({ id, cwd, preview: id, updatedAt })

describe('a resumed Codex thread runs in the session’s folder', () => {
  it('sends the session’s folder on thread/resume', () => {
    const params = resumeThreadParams({ sessionId: 's1', cwd: '/moved/assistant', permissionPreset: 'normal', resumeExternalId: 't1' }, {}, {})
    expect(params).toMatchObject({ threadId: 't1', cwd: '/moved/assistant' })
  })
})

describe('Codex threads listed by a folder reached through a link', () => {
  it('asks under the folder as given and as its real path, and keeps each thread once', async () => {
    listed.rows.set(linked, [row('started', linked, 2), row('both', linked, 1)])
    listed.rows.set(real, [row('resumed', real, 3), row('both', real, 1)])
    const got = await listCodexThreads(linked, 10, 'codex')
    expect(listed.asked).toEqual([linked, real])
    expect(got.map((s) => s.externalId)).toEqual(['resumed', 'started', 'both'])
  })

  it('keeps a row stored under the other form and drops one of another folder', () => {
    const other = join(root, 'other')
    const got = threadListToSummaries([row('a', real, 1), row('b', linked, 1), row('c', other, 1)], linked)
    expect(got.map((s) => s.externalId)).toEqual(['a', 'b'])
  })

  it('cuts the merged list to the limit, newest first', async () => {
    listed.rows.set(linked, [row('old', linked, 1)])
    listed.rows.set(real, [row('new', real, 5)])
    expect((await listCodexThreads(linked, 1, 'codex')).map((s) => s.externalId)).toEqual(['new'])
  })
})
