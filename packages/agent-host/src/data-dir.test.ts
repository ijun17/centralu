import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { chmodSync, existsSync, readdirSync, realpathSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { assistantAgentsRoot, assistantHome, chooseDataDir, dataRoot, keepDataFolderPrivate, migrateLegacyDataDir, privateDataFolderFor } from './data-dir.js'

/**
 * This function moves **the folder holding the user's conversation history**.
 * So what is being tested is less "does it move" than **"in which cases does it leave things
 * alone."**
 */
let root = ''
const seed = (dir: string, body: string) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'store.db'), body)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cc-datadir-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('data folder move', () => {
  it('moves everything whole (content unchanged) when only the old folder exists', () => {
    const from = join(root, '.control-center') // legacy-name
    const to = join(root, '.centralu')
    seed(from, 'real conversation history')
    writeFileSync(join(from, 'store.db-wal'), 'the WAL too')

    expect(migrateLegacyDataDir(from, to)).toBe(true)

    expect(existsSync(from)).toBe(false)
    expect(readFileSync(join(to, 'store.db'), 'utf8')).toBe('real conversation history')
    // Leaving the WAL behind would lose tens of megabytes of recent conversation — the reason the
    // whole folder is moved
    expect(readFileSync(join(to, 'store.db-wal'), 'utf8')).toBe('the WAL too')
  })

  it('does **nothing** when the new folder already exists', () => {
    const from = join(root, '.control-center') // legacy-name
    const to = join(root, '.centralu')
    seed(from, 'old record')
    seed(to, 'new record')

    expect(migrateLegacyDataDir(from, to)).toBe(false)

    // Merging the two is not ours to decide — we do not know which one is the real one. Both are left in place
    expect(readFileSync(join(to, 'store.db'), 'utf8')).toBe('new record')
    expect(readFileSync(join(from, 'store.db'), 'utf8')).toBe('old record')
  })

  it('silently does nothing when the old folder does not exist (a fresh install)', () => {
    expect(migrateLegacyDataDir(join(root, '.control-center'), join(root, '.centralu'))).toBe(false) // legacy-name
    expect(existsSync(join(root, '.centralu'))).toBe(false)
  })

  it('does not damage the old folder when the move fails', () => {
    const from = join(root, '.control-center') // legacy-name
    seed(from, 'record that must survive')
    // A destination that cannot be moved to (the parent is a file, so the directory cannot be created)
    const blocker = join(root, 'blocker')
    writeFileSync(blocker, 'x')

    expect(migrateLegacyDataDir(from, join(blocker, 'nested', '.centralu'))).toBe(false)

    // If it failed, the original must be left untouched — no state is created where only half of it remains
    expect(readFileSync(join(from, 'store.db'), 'utf8')).toBe('record that must survive')
  })
})

/*
 * The data folder was 0755 with store.db and host.log 0644 (#838): on a machine with other accounts, any of them could
 * read every conversation. The folder is made its owner's only, and the files that hold the most with it.
 */
describe.skipIf(process.platform === 'win32')('the data folder is its owner’s only', () => {
  const mode = (p: string) => statSync(p).mode & 0o777

  it('an existing folder and its store and logs lose every group and other bit; other files are left to the folder', () => {
    const dir = join(root, '.centralu')
    mkdirSync(dir, { mode: 0o755 })
    chmodSync(dir, 0o755)
    for (const f of ['store.db', 'store.db-wal', 'host.log', 'notes.txt']) {
      writeFileSync(join(dir, f), 'x')
      chmodSync(join(dir, f), 0o644)
    }
    const changed = keepDataFolderPrivate(dir)
    expect(mode(dir)).toBe(0o700)
    expect([mode(join(dir, 'store.db')), mode(join(dir, 'store.db-wal')), mode(join(dir, 'host.log'))]).toEqual([0o600, 0o600, 0o600])
    expect(mode(join(dir, 'notes.txt'))).toBe(0o644)
    expect(changed).toHaveLength(4)
    // Once private, nothing more to say
    expect(keepDataFolderPrivate(dir)).toEqual([])
  })

  it('makes a new folder private, and leaves a link in it, and its target, alone', () => {
    const dir = join(root, 'fresh', '.centralu')
    expect(keepDataFolderPrivate(dir)).toEqual([])
    expect(mode(dir)).toBe(0o700)
    const target = join(root, 'elsewhere.log')
    writeFileSync(target, 'x')
    chmodSync(target, 0o644)
    symlinkSync(target, join(dir, 'host.log'))
    keepDataFolderPrivate(dir)
    expect(mode(target)).toBe(0o644)
  })

  it('does nothing on Windows, whose profile folder is already per user', () => {
    const dir = join(root, 'win')
    mkdirSync(dir)
    chmodSync(dir, 0o755)
    expect(keepDataFolderPrivate(dir, 'win32')).toEqual([])
    expect(mode(dir)).toBe(0o755)
  })
})

// Compared as real paths (#838 review): a trailing slash or a link to the data folder used to skip the mode fix
describe('which folder is the data folder to make private', () => {
  it('the store’s folder when it is the data folder, however the data folder is spelled; none elsewhere', () => {
    // native: on Windows the temp folder can be an 8.3 short name (RUNNER~1), which only the native call expands, as canonicalPath does
    const data = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-private-')))
    try {
      expect(privateDataFolderFor(join(data, 'store.db'), `${data}${sep}`)).toBe(data)
      expect(privateDataFolderFor(join(data, 'store.db'), data)).toBe(data)
      expect(privateDataFolderFor(join(data, 'elsewhere', 'store.db'), data)).toBeNull()
      expect(privateDataFolderFor(':memory:', data)).toBeNull()
      if (process.platform !== 'win32') {
        const link = `${data}-link`
        symlinkSync(data, link, 'dir')
        try {
          expect(privateDataFolderFor(join(link, 'store.db'), link)).toBe(data)
        } finally {
          rmSync(link)
        }
      }
    } finally {
      rmSync(data, { recursive: true, force: true })
    }
  })
})

describe('which data folder the host uses (#973)', () => {
  it('uses CC_DATA_DIR when it is set, in development too, and moves no legacy folder into it', () => {
    expect(chooseDataDir({ CC_DATA_DIR: '/tmp/x' }, '/home/me')).toEqual({ dir: '/tmp/x', legacy: null })
    expect(chooseDataDir({ CC_DATA_DIR: '/tmp/x', CC_DEV: '1' }, '/home/me')).toEqual({ dir: '/tmp/x', legacy: null })
    // A --db does not move a CC_DATA_DIR that is set
    expect(chooseDataDir({ CC_DATA_DIR: '/tmp/x' }, '/home/me', join('/elsewhere', 'store.db'))).toEqual({ dir: '/tmp/x', legacy: null })
  })

  it('without CC_DATA_DIR, takes the folder of a --db store, in development too, and moves no legacy folder into it', () => {
    const db = join('/tmp', 'run', 'store.db')
    expect(chooseDataDir({}, '/home/me', db)).toEqual({ dir: resolve('/tmp', 'run'), legacy: null, besideDb: true })
    expect(chooseDataDir({ CC_DEV: '1', CC_DATA_DIR: '' }, '/home/me', db)).toEqual({ dir: resolve('/tmp', 'run'), legacy: null, besideDb: true })
  })

  it('falls back to the home folder, dev apart from the packaged app, with the legacy folder to move', () => {
    expect(chooseDataDir({}, '/home/me')).toEqual({ dir: join('/home/me', '.centralu'), legacy: join('/home/me', '.control-center') }) // legacy-name
    expect(chooseDataDir({ CC_DEV: '1', CC_DATA_DIR: '' }, '/home/me')).toEqual({
      dir: join('/home/me', '.centralu-dev'),
      legacy: join('/home/me', '.control-center-dev'), // legacy-name
    })
  })
})

describe('the root of the data folder', () => {
  // The guard behind "never write to the real data folder": tests point CC_DATA_DIR at a temp folder.
  // The variable is stubbed, and vitest undoes the stub (#845)
  it('is CC_DATA_DIR when it is set, and the home folder otherwise', () => {
    vi.stubEnv('CC_DATA_DIR', join(root, 'chosen'))
    expect(dataRoot()).toBe(join(root, 'chosen'))
    vi.stubEnv('CC_DATA_DIR', '')
    expect(dataRoot()).toBe(join(homedir(), '.centralu'))
  })
})

describe("the Assistant's folders", () => {
  it("the Assistant's own folder is a new empty one in the data folder, apart from the folders of the sessions it starts, whose writes would reach the session that directs every other one", () => {
    vi.stubEnv('CC_DATA_DIR', join(root, 'data'))
    const home = assistantHome()
    expect(readdirSync(home)).toEqual([])
    expect(dirname(home)).toBe(join(root, 'data'))
    expect(home).not.toBe(assistantAgentsRoot())
    expect(home.startsWith(`${assistantAgentsRoot()}${sep}`)).toBe(false)
    expect(assistantAgentsRoot().startsWith(`${home}${sep}`)).toBe(false)
  })
})
