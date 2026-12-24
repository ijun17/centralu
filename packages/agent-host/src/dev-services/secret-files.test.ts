import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DAY_MS } from '../kernel/time-constants.js'
import { closingFiles, withMailFiles } from '@cc/protocol'
import { HOST_PLATFORM, traitsFor } from '../os.js'
import { realOs } from '../os/real.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { saveSecret as saveSecretAs, sweepSecrets } from './secret-files.js'

const { chmod, lstat, mkdir, readdir, readFile, symlink, utimes, writeFile } = realOs().files.promises
const { isAbsolute, join, relative } = realOs().paths.path

const MARKER = 'marker-value-3014'
const saveSecret = (value: string, file = randomBytes(16).toString('hex')) => saveSecretAs(file, value)
let dir: string
beforeEach(() => {
  dir = tempRoot('cc-secret-')
  vi.stubEnv('CC_DATA_DIR', dir)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await removeTree(dir)
})

const folder = () => join(dir, 'secrets')
const aged = async (path: string, ms: number) => {
  const t = new Date(Date.now() - ms)
  await utimes(path, t, t)
  return path
}
const linkedElsewhere = async () => {
  const elsewhere = join(dir, 'elsewhere')
  await mkdir(elsewhere)
  await symlink(elsewhere, folder(), 'junction')
  return elsewhere
}
const failure = (code: string, path: string) => Object.assign(new Error(`${code}: refused, '${path}'`), { code })

describe('a secret written to its file (#3014)', () => {
  it.each([
    ['LF and a last line break', '-----BEGIN KEY-----\nabc\ndef\n-----END KEY-----\n'],
    ['CRLF', 'one\r\ntwo\r\n'],
    ['spaces, tabs and blank lines around it', '\n\n  \tvalue \t \n '],
    ['a lone CR, a NUL and a byte order mark', '\uFEFFa\rb\u0000c'],
    ['letters outside ASCII', '비밀 🔑 é'],
  ])('holds the value byte for byte: %s', async (_, value) => {
    const { path } = await saveSecret(value)
    expect(await readFile(path)).toEqual(Buffer.from(value, 'utf8'))
  })

  it('is named by nothing of the value, in full, so a mail finds it again, also from a data folder given relative', async () => {
    vi.stubEnv('CC_DATA_DIR', relative(realOs().paths.path.resolve(), dir))
    const { path } = await saveSecret(MARKER)
    expect(isAbsolute(path)).toBe(true)
    expect(path).not.toContain(MARKER)
    expect(closingFiles({ body: withMailFiles('', { attachments: [], secrets: [{ name: 'KEY', path }] }).trim() }).secrets).toEqual([{ name: 'KEY', path }])
  })

  it.runIf(traitsFor(HOST_PLATFORM).modesGuardFiles)('is readable by its owner only, in a folder that is, though the folder was open before', async () => {
    await mkdir(folder(), { mode: 0o755 })
    await chmod(folder(), 0o755)
    const { path } = await saveSecret(MARKER)
    expect((await lstat(path)).mode & 0o777).toBe(0o600)
    expect((await lstat(folder())).mode & 0o777).toBe(0o700)
  })

  it('leaves no half of itself and no word of the value when the disk fails in the middle', async () => {
    const files = realOs().files.promises
    const write = files.writeFile.bind(files)
    vi.spyOn(files, 'writeFile').mockImplementationOnce(async (path) => {
      await write(path, MARKER.slice(0, 5))
      throw failure('ENOSPC', String(path))
    })
    const said = await saveSecret(MARKER).then(() => '', String)
    expect(said).toContain('ENOSPC')
    expect(said).not.toContain(MARKER)
    expect(await readdir(folder())).toEqual([])
  })

  it('written again keeps its place and its value whole, and its 24 hours start again', async () => {
    const { path } = await saveSecret(MARKER, 'ab'.repeat(16))
    await aged(path, DAY_MS)
    expect(await saveSecret(MARKER, 'ab'.repeat(16))).toEqual({ path })
    await sweepSecrets()
    expect(await readFile(path, 'utf8')).toBe(MARKER)
    expect(await readdir(folder())).toEqual(['ab'.repeat(16)])
  })

  it('that cannot be written again leaves the one an agent may be reading as it is', async () => {
    const { path } = await saveSecret(MARKER, 'ab'.repeat(16))
    const files = realOs().files.promises
    const write = files.writeFile.bind(files)
    vi.spyOn(files, 'writeFile').mockImplementationOnce(async (to) => {
      await write(to, MARKER.slice(0, 5))
      throw failure('ENOSPC', String(to))
    })
    await expect(saveSecret(MARKER, 'ab'.repeat(16))).rejects.toThrow('ENOSPC')
    expect(await readFile(path, 'utf8')).toBe(MARKER)
    expect(await readdir(folder())).toHaveLength(1)
  })

  it('is refused by a folder that is a link, and nothing is written where it leads', async () => {
    const elsewhere = await linkedElsewhere()
    await expect(saveSecret(MARKER)).rejects.toThrow('The secret could not be written to its file (ENOTDIR). Nothing was sent.')
    expect(await readdir(elsewhere)).toEqual([])
  })
})

describe('the sweep of the secrets’ files (#3014)', () => {
  it('deletes a file 24 hours after it was written, not a minute before; one dated a day ahead by a changed clock goes too', async () => {
    const paths = await Promise.all([MARKER, MARKER, MARKER, MARKER].map(async (v) => (await saveSecret(v)).path))
    const [old, young, ahead, soon] = paths as [string, string, string, string]
    await aged(old, DAY_MS)
    await aged(young, DAY_MS - 60_000)
    await aged(ahead, -DAY_MS - 60_000)
    await aged(soon, -60_000)
    await sweepSecrets()
    expect((await readdir(folder())).map((n) => join(folder(), n)).sort()).toEqual([young, soon].sort())
  })

  it('does nothing while no secret was ever given, and makes no folder', async () => {
    await sweepSecrets()
    expect(await readdir(dir)).toEqual([])
  })

  it('goes on past a file it cannot delete, and says how many stayed without their path', async () => {
    const [held, free] = await Promise.all([saveSecret(MARKER), saveSecret(MARKER)])
    for (const { path } of [held, free]) await aged(path, DAY_MS)
    const files = realOs().files.promises
    const remove = files.rm.bind(files)
    vi.spyOn(files, 'rm').mockImplementation(async (path, o) => {
      if (String(path) === held.path) throw failure('EBUSY', held.path)
      await remove(path, o)
    })
    await expect(sweepSecrets()).rejects.toThrow(/^1 secret file\(s\) older than a day could not be deleted \(EBUSY\)$/)
    expect(await readdir(folder())).toHaveLength(1)
    vi.restoreAllMocks()
    await sweepSecrets()
    expect(await readdir(folder())).toEqual([])
  })

  const NAME = '0a'.repeat(16)
  const oldFiles = async (at: string, names: string[]) => {
    for (const n of names) await aged(await writeFile(join(at, n), 'x').then(() => join(at, n)), DAY_MS * 2)
  }

  it('deletes only what was written as a secret: no other file in its folder or beside it, and no folder under such a name', async () => {
    await saveSecret(MARKER)
    await oldFiles(dir, ['store.db'])
    await oldFiles(folder(), ['notes.txt', `${NAME}.bak`])
    await mkdir(join(folder(), NAME))
    await oldFiles(join(folder(), NAME), ['kept'])
    await aged(join(folder(), NAME), DAY_MS * 2)
    await sweepSecrets()
    expect((await readdir(dir)).sort()).toEqual(['secrets', 'store.db'])
    expect(await readdir(folder())).toHaveLength(4)
    expect(await readdir(join(folder(), NAME))).toEqual(['kept'])
  })

  it('follows no link in the place of its folder', async () => {
    const elsewhere = await linkedElsewhere()
    await oldFiles(elsewhere, [NAME])
    await sweepSecrets()
    expect(await readdir(elsewhere)).toEqual([NAME])
  })
})
