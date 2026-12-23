import { chmod, mkdtemp, readdir, symlink, writeFile, mkdir, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAttachments, readAttachment, saveAttachment, sweepAttachments } from './attachments.js'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cc-att-'))
  vi.stubEnv('CC_DATA_DIR', dir)
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function put(session: string, name: string, bytes: number, ageSec: number): Promise<string> {
  const d = join(dir, 'attachments', session)
  await mkdir(d, { recursive: true })
  const p = join(d, name)
  await writeFile(p, Buffer.alloc(bytes, 1))
  const t = new Date(Date.now() - ageSec * 1000)
  await utimes(p, t, t)
  return p
}

describe('sweepAttachments', () => {
  it('deletes nothing when under the cap', async () => {
    await put('s1', 'a.png', 100, 60)
    expect(await sweepAttachments(1000)).toBe(0)
    expect(await readdir(join(dir, 'attachments', 's1'))).toEqual(['a.png'])
  })

  it('once over the cap, deletes the oldest first, and only until it drops back below', async () => {
    await put('s1', 'old.png', 400, 300)
    await put('s2', 'mid.png', 400, 200)
    await put('s1', 'new.png', 400, 100)
    expect(await sweepAttachments(900)).toBe(1)
    expect(await readdir(join(dir, 'attachments', 's1'))).toEqual(['new.png'])
    expect(await readdir(join(dir, 'attachments', 's2'))).toEqual(['mid.png'])
  })

  const posixUser = process.platform !== 'win32' && process.getuid?.() !== 0 ? it : it.skip

  posixUser('a file that cannot be removed still counts, so the sweep goes on to the next oldest (#841)', async () => {
    await put('held', 'old.png', 400, 300)
    await put('s2', 'mid.png', 400, 200)
    await put('s1', 'new.png', 400, 100)
    const held = join(dir, 'attachments', 'held')
    await chmod(held, 0o500)
    try {
      expect(await sweepAttachments(900)).toBe(1)
      expect(await readdir(held)).toEqual(['old.png'])
      expect(await readdir(join(dir, 'attachments', 's2'))).toEqual([])
      expect(await readdir(join(dir, 'attachments', 's1'))).toEqual(['new.png'])
    } finally {
      await chmod(held, 0o700)
    }
  })

  posixUser('a link in an attachment folder is not counted toward the cap by the size of what it points at', async () => {
    const outside = join(dir, 'big.bin')
    await writeFile(outside, Buffer.alloc(5000, 1))
    await put('s1', 'a.png', 100, 60)
    await symlink(outside, join(dir, 'attachments', 's1', 'linked.png'))
    expect(await sweepAttachments(1000)).toBe(0)
    expect((await readdir(join(dir, 'attachments', 's1'))).sort()).toEqual(['a.png', 'linked.png'])
  })

  it('quietly returns 0 even when the folder does not exist yet', async () => {
    expect(await sweepAttachments(10)).toBe(0)
  })
})

describe('readAttachment', () => {
  it.each([
    ['relative', () => relative(process.cwd(), dir)],
    ['reached through a link', () => `${dir}-link`],
  ])('a data folder that is %s: a saved file reads back, also once the folder is spelled in full', async (_, spelling) => {
    await symlink(dir, `${dir}-link`, 'junction')
    try {
      vi.stubEnv('CC_DATA_DIR', spelling())
      const id = randomUUID()
      const data = Buffer.from('png').toString('base64')
      const saved = await saveAttachment(id, 'shot.png', 'image/png', data)
      expect(await readAttachment(id, saved.path)).toBe(data)
      vi.stubEnv('CC_DATA_DIR', dir)
      expect(await readAttachment(id, saved.path)).toBe(data)
    } finally {
      await rm(`${dir}-link`)
    }
  })
})

describe('a session id that leaves the path is rejected (#94)', () => {
  it('deleting: cannot touch a folder outside the attachments root', async () => {
    const victim = join(dir, 'Documents')
    await mkdir(join(victim, 'nested'), { recursive: true })
    await writeFile(join(victim, 'nested', 'taxes.txt'), 'important')

    await expect(clearAttachments('../../Documents')).rejects.toThrow(/Not a session id/)
    expect(await readdir(join(victim, 'nested'))).toEqual(['taxes.txt'])
  })

  it('writing: cannot create a file outside the attachments root', async () => {
    const outside = join(dir, 'LaunchAgents')
    await expect(
      saveAttachment('../../LaunchAgents', 'x.plist', 'text/plain', Buffer.from('pwned').toString('base64')),
    ).rejects.toThrow(/Not a session id/)
    await expect(readdir(outside)).rejects.toThrow()
  })

  it('an ordinary id works as expected — it saves, and deleting it makes it disappear', async () => {
    const id = randomUUID()
    const att = await saveAttachment(id, 'shot.png', 'image/png', Buffer.from('png').toString('base64'))
    expect(att.path.startsWith(join(dir, 'attachments', id) + sep)).toBe(true)
    expect(await readdir(join(dir, 'attachments', id))).toHaveLength(1)

    await clearAttachments(id)
    await expect(readdir(join(dir, 'attachments', id))).rejects.toThrow()
  })
})
