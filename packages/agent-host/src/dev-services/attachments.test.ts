import { mkdtemp, readdir, symlink, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAttachments, readAttachment, saveAttachment } from './attachments.js'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cc-att-'))
  vi.stubEnv('CC_DATA_DIR', dir)
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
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
