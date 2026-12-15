import { afterEach, describe, expect, it } from 'vitest'
import { memoryOs, type MemoryOs } from './memory.js'
import { realOs } from './real.js'
import { systemTool } from './rules.js'
import { errnoCode } from './errors.js'
import { recycleRecord, trashFolder, trashInfo, TrashRefused, type TrashOs } from './trash.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { powershell } from '../os.js'
import { SLOW } from '../../../../tooling/test-timing.js'

const SID = 'S-1-5-21-1-2-3-1001'

function windows(): MemoryOs {
  const os = memoryOs({ as: 'windows' })
  os.programs.add(systemTool(['whoami.exe'], os.env.all()), (ctx) => void ctx.stdout.write(`"pc\\person","${SID}"\r\n`))
  return os
}

function project(os: TrashOs, at: string): void {
  os.files.mkdirSync(os.paths.path.join(at, 'src'), { recursive: true })
  os.files.writeFileSync(os.paths.path.join(at, 'src', 'a.txt'), 'hello')
  os.files.writeFileSync(os.paths.path.join(at, 'b.txt'), 'hi')
}

const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof TrashRefused ? 'refused' : String(e)))

describe('moving a folder to the Recycle Bin, in the form Explorer reads (#2874)', () => {
  const bin = `C:\\$Recycle.Bin\\${SID}`

  it('moves it to $R<id> first and writes the $I<id> record beside it, with its size, time and path', async () => {
    const os = windows()
    project(os, 'C:\\work\\shop')
    os.files.mkdirSync(bin, { recursive: true })
    await trashFolder(os, 'recycle-bin', 'C:\\work\\shop')
    const names = os.files.readdirSync(bin).sort()
    expect(names.map((n) => n.slice(0, 2))).toEqual(['$I', '$R'])
    expect(names[0]!.slice(2)).toBe(names[1]!.slice(2))
    expect(os.files.existsSync('C:\\work\\shop')).toBe(false)
    expect(os.files.readFileSync(os.paths.path.join(bin, names[1]!, 'src', 'a.txt'), 'utf8')).toBe('hello')
    expect(os.files.readFileSync(os.paths.path.join(bin, names[0]!))).toEqual(recycleRecord('C:\\work\\shop', 7, os.clock.now()))
  })

  it('refuses, leaving the folder where it is, with no Recycle Bin for the account, one that is a link, or no account to read', async () => {
    const os = windows()
    project(os, 'C:\\work\\shop')
    expect(await refusal(trashFolder(os, 'recycle-bin', 'C:\\work\\shop'))).toBe('refused')
    os.files.mkdirSync('C:\\elsewhere', { recursive: true })
    os.files.mkdirSync('C:\\$Recycle.Bin', { recursive: true })
    os.files.symlinkSync('C:\\elsewhere', bin, 'junction')
    expect(await refusal(trashFolder(os, 'recycle-bin', 'C:\\work\\shop'))).toBe('refused')
    const nobody = memoryOs({ as: 'windows' })
    project(nobody, 'C:\\work\\shop')
    nobody.files.mkdirSync(bin, { recursive: true })
    expect(await refusal(trashFolder(nobody, 'recycle-bin', 'C:\\work\\shop'))).toBe('refused')
    expect([os.files.existsSync('C:\\work\\shop\\b.txt'), nobody.files.existsSync('C:\\work\\shop\\b.txt'), os.files.readdirSync('C:\\elsewhere')]).toEqual([true, true, []])
  })

  it('moves nothing when its record cannot be written, and leaves no record behind', async () => {
    const os = windows()
    project(os, 'C:\\work\\shop')
    os.files.mkdirSync(bin, { recursive: true })
    const partly = (path: string) => (os.files.writeFileSync(path, 'half'), Promise.reject(Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' })))
    const failing: TrashOs = { ...os, files: { ...os.files, promises: { ...os.files.promises, writeFile: partly } } }
    expect(await refusal(trashFolder(failing, 'recycle-bin', 'C:\\work\\shop'))).toBe('refused')
    expect([os.files.readFileSync('C:\\work\\shop\\src\\a.txt', 'utf8'), os.files.readdirSync(bin)]).toEqual(['hello', []])
  })

  it('takes its record back when the move fails, so the bin lists nothing that is not there', async () => {
    const os = windows()
    project(os, 'C:\\work\\shop')
    os.files.mkdirSync(bin, { recursive: true })
    const failing: TrashOs = { ...os, files: { ...os.files, promises: { ...os.files.promises, rename: () => Promise.reject(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })) } } }
    const said = await trashFolder(failing, 'recycle-bin', 'C:\\work\\shop').then(() => null, (e: unknown) => errnoCode(e))
    expect([said, os.files.readdirSync(bin), os.files.existsSync('C:\\work\\shop\\b.txt')]).toEqual(['EPERM', [], true])
  })
})

describe('moving a folder to the freedesktop trash (#2874)', () => {
  it('moves it to the home trash with a record of where it was and when, and numbers a second one of the same name', async () => {
    const os = memoryOs({ as: 'posix' })
    const trash = '/home/person/.local/share/Trash'
    for (const n of [1, 2]) {
      project(os, '/home/person/work/shop')
      os.files.writeFileSync('/home/person/work/shop/n.txt', String(n))
      await trashFolder(os, 'freedesktop', '/home/person/work/shop')
    }
    expect(os.files.readdirSync(`${trash}/files`).sort()).toEqual(['shop', 'shop.2'])
    expect(os.files.readFileSync(`${trash}/files/shop.2/n.txt`, 'utf8')).toBe('2')
    expect(os.files.readFileSync(`${trash}/info/shop.2.trashinfo`, 'utf8')).toBe(trashInfo('/home/person/work/shop', os.clock.now()))
    expect(os.files.existsSync('/home/person/work/shop')).toBe(false)
  })

  it('writes the path percent-encoded and the time as the spec has it', () => {
    expect(trashInfo('/home/a b/ü', new Date(2026, 11, 15, 9, 5, 7).getTime())).toBe('[Trash Info]\nPath=/home/a%20b/%C3%BC\nDeletionDate=2026-12-15T09:05:07\n')
  })

  it('refuses a folder on a Windows drive under WSL, whose bin neither side would show', async () => {
    const os = memoryOs({ as: 'posix' })
    os.files.mkdirSync('/proc/sys/kernel', { recursive: true })
    os.files.writeFileSync('/proc/sys/kernel/osrelease', '5.15.167.4-microsoft-standard-WSL2')
    project(os, '/mnt/c/work/shop')
    expect(await refusal(trashFolder(os, 'freedesktop', '/mnt/c/work/shop'))).toBe('refused')
    expect(await refusal(trashFolder(os, 'freedesktop', '/mnt/c'))).toBe('refused')
    expect(os.files.existsSync('/mnt/c/work/shop/b.txt')).toBe(true)
  })

  it('takes its record back and leaves the folder when the move fails', async () => {
    const os = memoryOs({ as: 'posix' })
    project(os, '/home/person/work/shop')
    const failing: TrashOs = { ...os, files: { ...os.files, promises: { ...os.files.promises, rename: () => Promise.reject(Object.assign(new Error('EXDEV'), { code: 'EXDEV' })) } } }
    expect(await refusal(trashFolder(failing, 'freedesktop', '/home/person/work/shop'))).toBe('refused')
    expect([os.files.existsSync('/home/person/work/shop/b.txt'), os.files.readdirSync('/home/person/.local/share/Trash/info')]).toEqual([true, []])
  })
})

describe('moving a folder to the macOS Trash (#2874)', () => {
  it("asks NSFileManager through osascript with the folder's path, and refuses with what it said when it fails", async () => {
    const os = memoryOs({ as: 'posix' })
    project(os, '/Users/person/shop')
    const asked: string[][] = []
    let answer: 'trashed' | 'fail' = 'trashed'
    os.programs.add('/usr/bin/osascript', (ctx) => {
      asked.push([...ctx.args])
      if (answer === 'trashed') return void ctx.stdout.write('trashed\n')
      ctx.stderr.write('execution error: Error: The volume does not have a trash. (-2700)\n')
      return 1
    })
    await trashFolder(os, 'mac', '/Users/person/shop')
    answer = 'fail'
    const said = await trashFolder(os, 'mac', '/Users/person/shop').then(() => '', (e: unknown) => String(e))
    expect(asked.map((a) => [a[0], a[1], a[2], a[4]])).toEqual([['-l', 'JavaScript', '-e', '/Users/person/shop'], ['-l', 'JavaScript', '-e', '/Users/person/shop']])
    expect(asked[0]![3]).toContain('trashItemAtURLResultingItemURLError')
    expect(said).toContain('does not have a trash')
  })
})

describe.runIf(process.platform === 'win32')("on Windows, this account's own Recycle Bin (#2874)", () => {
  const roots: string[] = []
  afterEach(async () => {
    await Promise.all(roots.splice(0).map(removeTree))
  })

  const inBin = async (original: string): Promise<string[]> => {
    const script = `$b = (New-Object -ComObject Shell.Application).Namespace(10); $b.Items() | ForEach-Object { $_.Path + '|' + $b.GetDetailsOf($_, 1) + '\\' + $_.Name }`
    const run = await realOs().processes.run(powershell(), ['-NoProfile', '-NonInteractive', '-Command', script], { timeoutMs: 60_000 })
    return run.stdout.toString('utf8').split(/\r?\n/).filter((l) => l.endsWith(`|${original}`))
  }

  it('puts the folder in the Recycle Bin, where the shell lists it with the place it came from', async () => {
    const os = realOs()
    const root = tempRoot('cc-trash-')
    roots.push(root)
    const folder = os.paths.path.join(root, 'shop')
    project(os, folder)
    await trashFolder(os, 'recycle-bin', folder)
    expect(os.files.existsSync(folder)).toBe(false)
    const listed = await inBin(folder)
    expect(listed).toHaveLength(1)
    const moved = listed[0]!.split('|')[0]!
    os.files.rmSync(moved, { recursive: true, force: true })
    os.files.rmSync(moved.replace(/\\\$R(\w+)$/, '\\$$I$1'), { force: true })
  }, 120_000 * SLOW)

  it('leaves the folder where it was when the record cannot be written', async () => {
    const os = realOs()
    const root = tempRoot('cc-trash-')
    roots.push(root)
    const folder = os.paths.path.join(root, 'shop')
    project(os, folder)
    const failing: TrashOs = { ...os, files: { ...os.files, promises: { ...os.files.promises, writeFile: () => Promise.reject(Object.assign(new Error('EACCES: refused'), { code: 'EACCES' })) } } }
    expect(await refusal(trashFolder(failing, 'recycle-bin', folder))).toBe('refused')
    expect(os.files.readFileSync(os.paths.path.join(folder, 'src', 'a.txt'), 'utf8')).toBe('hello')
    expect(await inBin(folder)).toEqual([])
  }, 120_000 * SLOW)
})
