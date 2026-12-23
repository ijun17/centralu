import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SECRETS_FILE, SecretStore } from './secrets.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { withZombie } from '../../process.test-helpers.js'

let dataRoot = ''

beforeEach(() => {
  dataRoot = tempRoot('cc-private-json-')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await removeTree(dataRoot)
})

const owners = [
  {
    file: SECRETS_FILE,
    write: () => new SecretStore(dataRoot).set('p1/keys', 'API_KEY', 'sk-new-value'),
    wrote: (doc: unknown) => expect(doc).toEqual({ 'p1/keys': { API_KEY: 'sk-new-value' } }),
  },
]

const DAMAGED = '{"p1/keys": {"API_KEY": "sk-old-value", "OTHER": "sk-ot'

describe.each(owners)('$file', ({ file, write, wrote }) => {
  it('an unparseable file is moved aside with its bytes intact before the next write, never written over', () => {
    const path = join(dataRoot, file)
    writeFileSync(path, DAMAGED, { mode: 0o600 })

    write()

    const aside = readdirSync(dataRoot).filter((n) => n.startsWith(`${file}.unreadable-`))
    expect(aside).toHaveLength(1)
    expect(readFileSync(join(dataRoot, aside[0]!), 'utf8')).toBe(DAMAGED)
    wrote(JSON.parse(readFileSync(path, 'utf8')))
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  it('a file of the wrong shape counts as unreadable too: moved aside, not replaced', () => {
    const path = join(dataRoot, file)
    writeFileSync(path, '["not", "an", "object"]')

    write()

    const aside = readdirSync(dataRoot).filter((n) => n.startsWith(`${file}.unreadable-`))
    expect(aside.map((n) => readFileSync(join(dataRoot, n), 'utf8'))).toEqual(['["not", "an", "object"]'])
  })

  it('an unreadable file that cannot be moved aside is left as it is and the write is refused', () => {
    const path = join(dataRoot, file)
    writeFileSync(path, DAMAGED)
    vi.useFakeTimers({ toFake: ['Date'], now: 1_700_000_000_000 })
    mkdirSync(join(dataRoot, `${file}.unreadable-1700000000000`, 'held'), { recursive: true })

    expect(write).toThrow(/could not be read, so it was not overwritten/)
    expect(readFileSync(path, 'utf8')).toBe(DAMAGED)

    rmSync(join(dataRoot, `${file}.unreadable-1700000000000`), { recursive: true })
    write()
    expect(readFileSync(join(dataRoot, `${file}.unreadable-1700000000000`), 'utf8')).toBe(DAMAGED)
    wrote(JSON.parse(readFileSync(path, 'utf8')))
  })

  it("does not write through the other host's temp file during a swap, and leaves none of its own behind", () => {
    const path = join(dataRoot, file)
    writeFileSync(`${path}.tmp`, 'the other host, half written')

    write()

    expect(readFileSync(`${path}.tmp`, 'utf8')).toBe('the other host, half written')
    wrote(JSON.parse(readFileSync(path, 'utf8')))
    expect(readdirSync(dataRoot).filter((n) => n.endsWith('.tmp'))).toEqual([`${file}.tmp`])
  })
})

describe('the secrets store reads a damaged file as empty without losing it', () => {
  it('apps see no secrets, the list names none, and nothing about the values reaches the log', () => {
    writeFileSync(join(dataRoot, SECRETS_FILE), DAMAGED)
    const store = new SecretStore(dataRoot)

    expect(store.forApp('p1/keys', ['API_KEY'])).toEqual({})
    expect(store.names('p1/keys').size).toBe(0)
    const logged = vi.mocked(console.error).mock.calls.flat().join('\n')
    expect(logged).toMatch(/app-secrets\.json is unreadable \(it is not valid JSON\); moved to app-secrets\.json\.unreadable-\d+/)
    expect(logged).not.toContain('sk-old')
    store.names('p1/keys')
    expect(vi.mocked(console.error)).toHaveBeenCalledTimes(1)
  })
})

describe('the secrets store says when its file could not be used', () => {
  it('names the copy a damaged file was moved to, for each app until that app has a value again', () => {
    writeFileSync(join(dataRoot, SECRETS_FILE), DAMAGED)
    const store = new SecretStore(dataRoot)
    const trouble = store.trouble('p1/keys')
    expect(trouble?.movedTo).toMatch(/^app-secrets\.json\.unreadable-\d+$/)
    expect(existsSync(join(dataRoot, trouble!.movedTo!))).toBe(true)
    expect(store.trouble('p1/keys')).toEqual(trouble)
    store.set('p1/keys', 'API_KEY', 'sk-new-value')
    expect(store.trouble('p1/keys')).toBeNull()
    expect(store.trouble('p2/other')).toEqual(trouble)
    expect(trouble?.reason).toBe('it is not valid JSON')
    expect(new SecretStore(dataRoot).trouble('p2/other')).toEqual({ movedTo: trouble!.movedTo, at: trouble!.at })
    expect(new SecretStore(dataRoot).trouble('p1/keys')).toBeNull()
  })

  it('says nothing while no copy was ever moved aside', () => {
    expect(new SecretStore(dataRoot).trouble('p1/keys')).toBeNull()
    new SecretStore(dataRoot).set('p1/keys', 'API_KEY', 'sk-value')
    expect(new SecretStore(dataRoot).trouble('p2/other')).toBeNull()
  })

  it('says a file still in place, with null for where it went, until it reads again', () => {
    const path = join(dataRoot, SECRETS_FILE)
    writeFileSync(path, DAMAGED)
    vi.useFakeTimers({ toFake: ['Date'], now: 1_700_000_000_000 })
    mkdirSync(join(dataRoot, `${SECRETS_FILE}.unreadable-1700000000000`, 'held'), { recursive: true })
    const store = new SecretStore(dataRoot)
    const stuck = { movedTo: null, at: 1_700_000_000_000, reason: expect.stringMatching(/^it is not valid JSON, and it could not be moved aside \(\w+\)$/) }
    expect(store.trouble('p1/keys')).toEqual(stuck)
    expect(store.trouble('p2/other')).toEqual(stuck)
    writeFileSync(path, '{}')
    rmSync(join(dataRoot, `${SECRETS_FILE}.unreadable-1700000000000`), { recursive: true })
    expect(store.trouble('p1/keys')).toBeNull()
  })
})

describe('why a file could not be used, without its contents', () => {
  it('a damaged secrets file: not valid JSON, or JSON of another shape, in the trouble and the log line', () => {
    writeFileSync(join(dataRoot, SECRETS_FILE), DAMAGED)
    const store = new SecretStore(dataRoot)
    expect(store.trouble('p1/keys')).toEqual({ movedTo: expect.stringMatching(/^app-secrets\.json\.unreadable-\d+$/), at: expect.any(Number), reason: 'it is not valid JSON' })
    const logged = vi.mocked(console.error).mock.calls.flat().join('\n')
    expect(logged).toMatch(/app-secrets\.json is unreadable \(it is not valid JSON\); moved to app-secrets\.json\.unreadable-\d+/)
    expect(JSON.stringify(store.trouble('p1/keys')) + logged).not.toContain('sk-')

    expect(new SecretStore(dataRoot).trouble('p1/keys')).toEqual({ movedTo: expect.stringMatching(/^app-secrets\.json\.unreadable-\d+$/), at: expect.any(Number) })

    writeFileSync(join(dataRoot, SECRETS_FILE), '["sk-in-a-list"]')
    expect(new SecretStore(dataRoot).trouble('p1/keys')).toMatchObject({ reason: 'it is not the JSON object Centralu writes' })
  })

  it('a secrets file that cannot be read at all: the OS error, in words and as its code', () => {
    mkdirSync(join(dataRoot, SECRETS_FILE))
    expect(new SecretStore(dataRoot).trouble('p1/keys')).toEqual({ movedTo: null, at: expect.any(Number), reason: 'it is a folder (EISDIR)' })
  })

  it('a file that stays stuck for another reason says the current one', () => {
    const path = join(dataRoot, SECRETS_FILE)
    mkdirSync(path)
    const store = new SecretStore(dataRoot)
    const first = store.trouble('p1/keys')
    expect(first).toMatchObject({ movedTo: null, reason: 'it is a folder (EISDIR)' })
    rmSync(path, { recursive: true })
    writeFileSync(path, DAMAGED)
    vi.useFakeTimers({ toFake: ['Date'], now: 1_700_000_000_000 })
    mkdirSync(join(dataRoot, `${SECRETS_FILE}.unreadable-1700000000000`, 'held'), { recursive: true })
    expect(store.trouble('p1/keys')).toEqual({ movedTo: null, at: first!.at, reason: expect.stringMatching(/^it is not valid JSON, and it could not be moved aside/) })
  })

  it('a damaged file that cannot be moved aside says both', () => {
    writeFileSync(join(dataRoot, SECRETS_FILE), DAMAGED)
    vi.useFakeTimers({ toFake: ['Date'], now: 1_700_000_000_000 })
    mkdirSync(join(dataRoot, `${SECRETS_FILE}.unreadable-1700000000000`, 'held'), { recursive: true })
    const reason = new SecretStore(dataRoot).trouble('p1/keys')?.reason
    expect(reason).toMatch(/^it is not valid JSON, and it could not be moved aside \((EPERM|EEXIST|ENOTEMPTY|EISDIR|EACCES)\)$/)
  })
})

const posixUser = process.platform !== 'win32' && process.getuid?.() !== 0 ? it : it.skip

describe('a file that cannot be read at all is left where it is', () => {
  posixUser('a valid secrets file without read permission survives a read and a refused write, and is used once readable', () => {
    new SecretStore(dataRoot).set('p1/keys', 'API_KEY', 'sk-kept-value')
    const path = join(dataRoot, SECRETS_FILE)
    const before = readFileSync(path, 'utf8')
    chmodSync(path, 0o000)
    try {
      const store = new SecretStore(dataRoot)
      expect(store.names('p1/keys').size).toBe(0)
      expect(() => store.set('p1/keys', 'OTHER', 'sk-other-value')).toThrow(/could not be read, so it was not overwritten/)
      expect(readdirSync(dataRoot).filter((n) => n.includes('.unreadable-'))).toEqual([])
      chmodSync(path, 0o600)
      expect(readFileSync(path, 'utf8')).toBe(before)

      store.set('p1/keys', 'OTHER', 'sk-other-value')
      expect(store.forApp('p1/keys', ['API_KEY', 'OTHER'])).toEqual({ API_KEY: 'sk-kept-value', OTHER: 'sk-other-value' })
    } finally {
      if (existsSync(path)) chmodSync(path, 0o600)
    }
  })
})

describe('temp files a crashed write left behind', () => {
  it.each(owners)('$file: removed when their writer is gone or they are over a minute old; a write in progress is kept', ({ file }) => {
    const path = join(dataRoot, file)
    const old = new Date(Date.now() - 5 * 60_000)
    const plant = (name: string, age?: Date) => {
      writeFileSync(join(dataRoot, name), 'sk-left-behind', { mode: 0o600 })
      if (age) utimesSync(join(dataRoot, name), age, age)
    }
    plant(`${file}.2147483646-0badc0de.tmp`)
    plant(`${file}.${process.pid}-abcdef01.tmp`, old)
    plant(`${file}.tmp`, old)
    plant(`${file}.${process.ppid}-12345678.tmp`)
    plant(`${file}.backup.tmp`, old)

    new SecretStore(dataRoot)

    expect(readdirSync(dataRoot).filter((n) => n.endsWith('.tmp')).sort()).toEqual([`${file}.${process.ppid}-12345678.tmp`, `${file}.backup.tmp`].sort())
    expect(existsSync(path)).toBe(false)
  })

  it.skipIf(process.platform !== 'linux')('removed when their writer ended but is not yet reaped (#2971)', () =>
    withZombie((ended) => {
      const left = join(dataRoot, `${SECRETS_FILE}.${ended}-0badc0de.tmp`)
      writeFileSync(left, 'sk-left-behind', { mode: 0o600 })
      new SecretStore(dataRoot)
      expect(existsSync(left)).toBe(false)
    }))

  it('a fresh file under the fixed name of an older build is kept: that build may be writing it during a swap', () => {
    writeFileSync(join(dataRoot, `${SECRETS_FILE}.tmp`), 'the old host, half written')
    new SecretStore(dataRoot)
    expect(readFileSync(join(dataRoot, `${SECRETS_FILE}.tmp`), 'utf8')).toBe('the old host, half written')
  })
})

describe('what the runtime keeps beside its private files', () => {
  it('a damaged busy book is moved aside and said, not emptied, and the next hold is recorded in a new file', async () => {
    const { BusyBook } = await import('../runtime/busy-book.js')
    const file = join(dataRoot, 'app-busy.json')
    writeFileSync(file, '{"p1/notes": {"appId": "notes", "pro')
    const book = new BusyBook(file)
    expect(book.list()).toEqual([])
    const aside = readdirSync(dataRoot).filter((n) => n.startsWith('app-busy.json.unreadable-'))
    expect(aside).toHaveLength(1)
    expect(readFileSync(join(dataRoot, aside[0]!), 'utf8')).toBe('{"p1/notes": {"appId": "notes", "pro')
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('app-busy.json is unreadable'))
    book.set('p1/notes', { projectId: 'p1', appId: 'notes', reason: 'merging', at: 1 })
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')))).toEqual(['p1/notes'])
  })

  it('the busy book leaves no temp file when the rename fails', async () => {
    const { BusyBook } = await import('../runtime/busy-book.js')
    const file = join(dataRoot, 'app-busy.json')
    mkdirSync(join(file, 'inside'), { recursive: true })
    new BusyBook(file).set('p1/notes', { projectId: 'p1', appId: 'notes', reason: 'merging', at: 1 })
    expect(readdirSync(dataRoot)).toEqual(['app-busy.json'])
  })

  it('the busy book still never throws when a scanner holds the temp file, so removing it fails too', async () => {
    vi.resetModules()
    vi.doMock('node:fs', async (original) => ({
      ...(await original<typeof import('node:fs')>()),
      rmSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) },
    }))
    try {
      const { BusyBook: Book } = await import('../runtime/busy-book.js')
      const file = join(dataRoot, 'app-busy.json')
      mkdirSync(join(file, 'inside'), { recursive: true })
      expect(() => new Book(file).set('p1/notes', { projectId: 'p1', appId: 'notes', reason: 'merging', at: 1 })).not.toThrow()
    } finally {
      vi.doUnmock('node:fs')
    }
  })
})
