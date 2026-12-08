import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IMAGE_PREVIEW_MAX_BYTES } from '@cc/protocol'
import { localLinkTarget } from '../dev-services/link-walk.js'
import {
  mentions,
  readMessageImage,
  resolveMessageFile,
  resolveWrittenPath,
  sniffImage,
  stripFileLocation,
  writtenForms,
} from './message-image.js'
import { itSymlink } from '../link.test-helpers.js'

/** The smallest bytes each format's signature accepts, padded so the file is not empty past the signature */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16])
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1')
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 ')])

let dir = ''
beforeEach(() => {
  // native: the host answers with the expanded path, and Windows' temp folder can be an 8.3 short name (RUNNER~1)
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-msg-image-')))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('sniffImage', () => {
  it('names PNG, JPEG, GIF and WebP by their first bytes', () => {
    expect(sniffImage(PNG)).toBe('image/png')
    expect(sniffImage(JPEG)).toBe('image/jpeg')
    expect(sniffImage(GIF)).toBe('image/gif')
    expect(sniffImage(Buffer.from('GIF87a'))).toBe('image/gif')
    expect(sniffImage(WEBP)).toBe('image/webp')
  })

  it('takes neither text, an SVG, a RIFF that is not WebP, nor a signature cut short', () => {
    expect(sniffImage(Buffer.from('just text'))).toBeNull()
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'))).toBeNull()
    expect(sniffImage(Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WAVE')]))).toBeNull()
    expect(sniffImage(PNG.subarray(0, 7))).toBeNull()
    expect(sniffImage(Buffer.alloc(0))).toBeNull()
  })
})

describe('mentions', () => {
  it('finds a path as a Markdown image destination, in angle brackets, with a title, and as a reference', () => {
    expect(mentions('Here: ![shot](/tmp/a/shot.png)', '/tmp/a/shot.png')).toBe(true)
    expect(mentions('![shot](</tmp/a b/shot.png>)', '/tmp/a b/shot.png')).toBe(true)
    expect(mentions('![shot](/tmp/a/shot.png "the grid")', '/tmp/a/shot.png')).toBe(true)
    expect(mentions('![shot][1]\n\n[1]: /tmp/a/shot.png', '/tmp/a/shot.png')).toBe(true)
  })

  it('does not take a path that is only part of a longer one the reply wrote', () => {
    // `shot.png` would resolve against the session's folder, a different file from the one the reply named
    expect(mentions('![shot](/tmp/a/shot.png)', 'shot.png')).toBe(false)
    expect(mentions('![shot](/tmp/a/shot.png)', 'a/shot.png')).toBe(false)
    expect(mentions('![shot](/tmp/a/shot.png.bak)', '/tmp/a/shot.png')).toBe(false)
    expect(mentions('![shot](/tmp/a/shot.png)', '/tmp/a/shot')).toBe(false)
  })

  it('takes the decoded form the window sends for a destination the reply percent-encoded', () => {
    expect(mentions('![x](/tmp/a%20b.png)', '/tmp/a b.png')).toBe(true)
    expect(mentions('![x](/tmp/한글.png)', '/tmp/한글.png')).toBe(true)
  })
})

/*
 * Which link targets the Windows walk follows by hand (#849). Only a target on a drive letter, or one relative to
 * the link's folder, says where it leads in a way the walk can check; anything else may be a path into the NT
 * namespace (a share through `\Device\Mup`, a device), which `win32.resolve` reads as a harmless folder on C:.
 * A symlink with such a target needs a privilege Developer Mode does not give, so this is checked on the strings.
 */
describe('localLinkTarget', () => {
  it('takes a drive path and a path relative to the link, and nothing else', () => {
    for (const ok of ['C:\\shots\\a.png', 'd:/shots/a.png', 'a.png', '..\\shots\\a.png', 'sub/a.png', '.\\a.png']) {
      expect(localLinkTarget(ok), ok).toBe(true)
    }
    for (const bad of [
      '\\\\server\\share\\a.png',
      '//server/share/a.png',
      '\\\\?\\UNC\\server\\share\\a.png',
      '\\\\.\\pipe\\a',
      '\\??\\UNC\\server\\share\\a.png',
      '\\Device\\Mup\\server\\share\\a.png',
      '\\GLOBAL??\\UNC\\server\\share\\a.png',
      '\\DosDevices\\UNC\\server\\share\\a.png',
      '/shots/a.png',
      'C:a.png',
      'a.png:stream',
      '',
    ]) {
      expect(localLinkTarget(bad), bad).toBe(false)
    }
  })
})

describe('resolveWrittenPath', () => {
  it('reads a relative path against the session folder, ~ as home, and a file URL as its path', () => {
    expect(resolveWrittenPath('out/a.png', '/work/p', '/home/me', posix)).toBe('/work/p/out/a.png')
    expect(resolveWrittenPath('../a.png', '/work/p', '/home/me', posix)).toBe('/work/a.png')
    expect(resolveWrittenPath('/abs/a.png', '/work/p', '/home/me', posix)).toBe('/abs/a.png')
    expect(resolveWrittenPath('~/Desktop/a.png', '/work/p', '/home/me', posix)).toBe('/home/me/Desktop/a.png')
    expect(resolveWrittenPath('~', '/work/p', '/home/me', posix)).toBe('/home/me')
    expect(resolveWrittenPath('file:///tmp/a%20b.png', '/work/p', '/home/me', posix)).toBe('/tmp/a b.png')
    // On the host's own system, with its own home
    expect(resolveWrittenPath('~/x.png', tmpdir())).toBe(join(homedir(), 'x.png'))
    expect(resolveWrittenPath(pathToFileURL(join(tmpdir(), 'a b.png')).href, homedir())).toBe(join(tmpdir(), 'a b.png'))
  })

  it('refuses a file URL that names another host', () => {
    expect(resolveWrittenPath('file://server/share/a.png', '/work/p', '/home/me', posix)).toBeNull()
  })

  it('reads a Windows path with either slash, any drive, ~\\ for home, and a file URL with a drive', () => {
    const at = (written: string) => resolveWrittenPath(written, 'C:\\work\\p', 'C:\\Users\\me', win32)
    expect(at('out\\a.png')).toBe('C:\\work\\p\\out\\a.png')
    expect(at('out/a.png')).toBe('C:\\work\\p\\out\\a.png')
    expect(at('..\\a.png')).toBe('C:\\work\\a.png')
    expect(at('D:/shots/a.png')).toBe('D:\\shots\\a.png')
    expect(at('d:\\shots\\a.png')).toBe('d:\\shots\\a.png')
    expect(at('~\\Desktop\\a.png')).toBe('C:\\Users\\me\\Desktop\\a.png')
    expect(at('~/Desktop/a.png')).toBe('C:\\Users\\me\\Desktop\\a.png')
    expect(at('file:///C:/Users/me/a%20b.png')).toBe('C:\\Users\\me\\a b.png')
    expect(at('file:///d:/shots/a.png')).toBe('d:\\shots\\a.png')
  })

  it('refuses on Windows every path that reaches another machine or a device: UNC, in any spelling', () => {
    const at = (written: string) => resolveWrittenPath(written, 'C:\\work\\p', 'C:\\Users\\me', win32)
    for (const written of [
      // Node turns this into \\server\share\a.png on Windows instead of refusing it as it does elsewhere
      'file://server/share/a.png',
      'file:////server/share/a.png',
      '\\\\server\\share\\a.png',
      '//server/share/a.png',
      '\\\\?\\UNC\\server\\share\\a.png',
      '\\\\.\\pipe\\a.png',
    ]) {
      expect(at(written), written).toBeNull()
    }
    // And so does a session whose folder is a share: the relative path lands on it
    expect(resolveWrittenPath('a.png', '\\\\server\\share\\p', 'C:\\Users\\me', win32)).toBeNull()
  })
})

describe('readMessageImage', () => {
  it('returns each of the four formats with its type and the resolved path', async () => {
    for (const [name, bytes, mime] of [
      ['a.png', PNG, 'image/png'],
      ['a.jpg', JPEG, 'image/jpeg'],
      ['a.gif', GIF, 'image/gif'],
      ['a.webp', WEBP, 'image/webp'],
    ] as const) {
      writeFileSync(join(dir, name), bytes)
      const got = await readMessageImage(join(dir, name))
      expect(got).toEqual({ ok: true, mime, data: bytes.toString('base64'), file: join(dir, name) })
    }
  })

  it('goes by the bytes, not the name: a text file called .png is refused, a PNG called .txt is shown', async () => {
    writeFileSync(join(dir, 'fake.png'), 'not an image')
    expect(await readMessageImage(join(dir, 'fake.png'))).toMatchObject({ ok: false, reason: 'not_an_image', file: join(dir, 'fake.png') })
    writeFileSync(join(dir, 'real.txt'), PNG)
    expect(await readMessageImage(join(dir, 'real.txt'))).toMatchObject({ ok: true, mime: 'image/png' })
  })

  it('refuses an SVG', async () => {
    writeFileSync(join(dir, 'a.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    expect(await readMessageImage(join(dir, 'a.svg'))).toMatchObject({ ok: false, reason: 'not_an_image' })
  })

  it('says a missing file is missing, and offers no file to reveal', async () => {
    const got = await readMessageImage(join(dir, 'gone.png'))
    expect(got).toMatchObject({ ok: false, reason: 'not_found' })
    expect(got).not.toHaveProperty('file')
  })

  itSymlink('follows a link to an image and reads the target, and refuses a link to something that is not one', async () => {
    writeFileSync(join(dir, 'real.png'), PNG)
    writeFileSync(join(dir, 'secret.txt'), 'token=abc')
    symlinkSync(join(dir, 'real.png'), join(dir, 'to-image.png'))
    symlinkSync(join(dir, 'secret.txt'), join(dir, 'to-text.png'))
    symlinkSync(join(dir, 'nowhere.png'), join(dir, 'dangling.png'))
    expect(await readMessageImage(join(dir, 'to-image.png'))).toMatchObject({ ok: true, file: join(dir, 'real.png') })
    const text = await readMessageImage(join(dir, 'to-text.png'))
    expect(text).toMatchObject({ ok: false, reason: 'not_an_image', file: join(dir, 'secret.txt') })
    expect(JSON.stringify(text)).not.toContain('token=abc')
    expect(await readMessageImage(join(dir, 'dangling.png'))).toMatchObject({ ok: false, reason: 'not_found' })
  })

  it('refuses a folder, a device and a pipe without reading from them', async () => {
    mkdirSync(join(dir, 'shots.png'))
    expect(await readMessageImage(join(dir, 'shots.png'))).toMatchObject({ ok: false, reason: 'not_an_image' })
    if (process.platform !== 'win32') {
      expect(await readMessageImage('/dev/zero')).toMatchObject({ ok: false, reason: 'not_an_image' })
      // A read from a pipe with no writer would fail (or, without O_NONBLOCK, wait for one) instead of answering
      execFileSync('mkfifo', [join(dir, 'pipe.png')])
      expect(await readMessageImage(join(dir, 'pipe.png'))).toMatchObject({ ok: false, reason: 'not_an_image' })
    }
  })

  it('shows an image of exactly the cap and refuses one byte more, at every size around a small cap', async () => {
    const max = 16
    for (let size = 0; size <= max * 3; size++) {
      const bytes = Buffer.alloc(size)
      PNG.copy(bytes, 0, 0, Math.min(size, PNG.length))
      writeFileSync(join(dir, 'sized.png'), bytes)
      const got = await readMessageImage(join(dir, 'sized.png'), max)
      if (size > max) expect(got, `size ${size}`).toMatchObject({ ok: false, reason: 'too_large' })
      // The PNG signature is its first 8 bytes
      else if (size < 8) expect(got, `size ${size}`).toMatchObject({ ok: false, reason: 'not_an_image' })
      else expect(got, `size ${size}`).toMatchObject({ ok: true, data: bytes.toString('base64') })
    }
  })

  /*
   * #849: a path written as `\\…` is refused before anything is touched, but a local link can lead there too, and
   * realpath following it is already the connection (SMB, with the person's sign-in offered). The links here name this
   * machine's own administrative share, so the old code reached only localhost; the image behind them is real, so
   * following them would have shown it.
   */
  itSymlink.skipIf(process.platform !== 'win32')('refuses a link, or a folder link along the path, that leads to a share, without following it', async () => {
    writeFileSync(join(dir, 'real.png'), PNG)
    const share = `\\\\localhost\\${dir[0]}$${dir.slice(2)}`
    symlinkSync(`${share}\\real.png`, join(dir, 'shot.png'), 'file')
    symlinkSync(`\\\\?\\UNC\\localhost\\${dir[0]}$${dir.slice(2)}\\real.png`, join(dir, 'device.png'), 'file')
    symlinkSync(share, join(dir, 'remote'), 'dir')
    mkdirSync(join(dir, 'local'))
    symlinkSync(join(dir, 'shot.png'), join(dir, 'local', 'hop.png'), 'file')
    for (const path of [join(dir, 'shot.png'), join(dir, 'device.png'), join(dir, 'remote', 'real.png'), join(dir, 'local', 'hop.png')]) {
      const got = await readMessageImage(path)
      expect(got, path).toMatchObject({ ok: false, reason: 'not_found', message: expect.stringContaining('not on this machine') })
      expect(got, path).not.toHaveProperty('file')
    }
    // A local link is still followed
    symlinkSync(join(dir, 'real.png'), join(dir, 'local', 'near.png'), 'file')
    expect(await readMessageImage(join(dir, 'local', 'near.png'))).toMatchObject({ ok: true, file: join(dir, 'real.png') })
  })

  /*
   * Fail closed (#849): a link the walk cannot read, and a chain too long to finish, are refused, not "nothing found",
   * or realpath would follow what the walk had not judged. A junction to a volume path is a link
   * readlink cannot read (lstat follows it and calls it a folder); the image behind it is real and local, which is
   * why only the refusal shows that it was not followed unjudged.
   */
  it.skipIf(process.platform !== 'win32')('refuses a path through a link it cannot read', async () => {
    mkdirSync(join(dir, 'kept'))
    writeFileSync(join(dir, 'kept', 'real.png'), PNG)
    const mountvol = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'mountvol.exe')
    const volume = execFileSync(mountvol, [dir.slice(0, 2), '/L'], { encoding: 'utf8' }).trim()
    const shots = join(dir, 'shots')
    symlinkSync(`${volume}${dir.slice(3)}\\kept`, shots, 'junction')
    try {
      const got = await readMessageImage(join(shots, 'real.png'))
      expect(got).toMatchObject({ ok: false, reason: 'unreadable' })
      expect(got).not.toHaveProperty('file')
    } finally {
      rmdirSync(shots) // as a link: a recursive rm would go through it
    }
  })

  itSymlink.skipIf(process.platform !== 'win32')('refuses a path through too many links', async () => {
    symlinkSync(join(dir, 'b.png'), join(dir, 'a.png'), 'file')
    symlinkSync(join(dir, 'a.png'), join(dir, 'b.png'), 'file')
    expect(await readMessageImage(join(dir, 'a.png'))).toMatchObject({ ok: false, reason: 'unreadable' })
  })

  it('refuses a PNG past the real 10 MB cap without reading it', async () => {
    const big = Buffer.alloc(IMAGE_PREVIEW_MAX_BYTES + 1024 * 1024)
    PNG.copy(big)
    writeFileSync(join(dir, 'big.png'), big)
    const got = await readMessageImage(join(dir, 'big.png'))
    expect(got).toMatchObject({ ok: false, reason: 'too_large', file: join(dir, 'big.png'), message: 'The image is 11 MB; a reply shows images up to 10 MB' })
    expect(got).not.toHaveProperty('data')
  })
})

describe('writtenForms', () => {
  it('matches both raw and decodeURI forms for file: URLs and %28/%29 parentheses for Markdown links', () => {
    expect(writtenForms('file:///Users/me/%ED%95%9C%EA%B8%80%20%231.pdf')).toContain('file:///Users/me/한글 %231.pdf')
    expect(writtenForms('file:///Users/me/%ED%95%9C%EA%B8%80%20%231.pdf')).toContain('file:///Users/me/%ED%95%9C%EA%B8%80%20%231.pdf')
    expect(writtenForms('/tmp/shot (1).png')).toContain('/tmp/shot%20%281%29.png')
    expect(mentions('[shot](/tmp/shot%20%281%29.png)', '/tmp/shot (1).png')).toBe(true)
  })
})

describe('stripFileLocation', () => {
  it('strips #L anchors and :line/:line:col suffixes from paths and :line from file: URLs', () => {
    expect(stripFileLocation('/tmp/a.ts#L10-L20')).toBe('/tmp/a.ts')
    expect(stripFileLocation('/tmp/a.ts:12:4')).toBe('/tmp/a.ts')
    expect(stripFileLocation('C:\\Users\\me\\notes.txt:12')).toBe('C:\\Users\\me\\notes.txt')
    expect(stripFileLocation('file:///tmp/notes.txt:10')).toBe('file:///tmp/notes.txt')
    expect(stripFileLocation('file:///tmp/notes.txt:10#L1')).toBe('file:///tmp/notes.txt')
  })

  it('refuses stripping down to empty, bare home, or bare Windows drive letter', () => {
    expect(stripFileLocation('/tmp/a.ts')).toBeNull()
    expect(stripFileLocation('file:///tmp/a.ts#L10')).toBeNull()
    expect(stripFileLocation('C:10')).toBeNull()
    expect(stripFileLocation('~:10')).toBeNull()
    expect(stripFileLocation('file:///C:10')).toBeNull()
  })
})

describe('resolveMessageFile', () => {
  it('resolves regular files, folders, and symlinks to canonical paths, and refuses missing/dangling/root', async () => {
    const file = join(dir, 'bundle.zip')
    const sub = join(dir, 'folder')
    writeFileSync(file, 'PK')
    mkdirSync(sub)

    expect(await resolveMessageFile(file)).toEqual({ ok: true, file })
    expect(await resolveMessageFile(sub)).toEqual({ ok: true, file: sub })
    expect(await resolveMessageFile(join(dir, 'nope.zip'))).toMatchObject({ ok: false, reason: 'not_found' })

    if (process.platform !== 'win32') {
      expect(await resolveMessageFile('/')).toMatchObject({ ok: false, reason: 'unreadable' })
    }
  })

  itSymlink('follows valid symlinks to canonical paths and refuses dangling links', async () => {
    const target = join(dir, 'real.zip')
    writeFileSync(target, 'PK')
    symlinkSync(target, join(dir, 'link.zip'))
    symlinkSync(join(dir, 'missing.zip'), join(dir, 'dangling.zip'))

    expect(await resolveMessageFile(join(dir, 'link.zip'))).toEqual({ ok: true, file: target })
    expect(await resolveMessageFile(join(dir, 'dangling.zip'))).toMatchObject({ ok: false, reason: 'not_found' })
  })
})

