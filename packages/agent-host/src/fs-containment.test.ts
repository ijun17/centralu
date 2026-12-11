import { execFileSync } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolName } from '@cc/protocol'
import type { AgentAdapter } from './adapters/contract.js'
import { Store } from './dev-services/store.js'
import { testHost } from './test-host.js'
import { createRpcHandler } from './rpc.js'
import { canSymlink, itSymlink, linkDir, linkFile } from './link.test-helpers.js'

/**
 * Never steps through a link inside the project and out, from the RPC door (#86). The dev-service tests (fs.test.ts,
 * watch.test.ts, git.test.ts, fs-read-safety.test.ts) call the functions directly, which leaves uncovered whether the door the
 * webview knocks on reaches them: a module swapped for a helper that bypasses the guard, or a new fs method, would leave them
 * green while a hole opens. #86 spans five surfaces, so one place proves all five stay closed from outside. The repository is a
 * real `git init`, as in a plain temp directory `git ls-files` and `check-ignore` return nothing and the test would pass for
 * having nothing to look at. Three decoy shapes, as the way a link reaches the guard differs: `leakfile` (the last segment is a
 * file outside), `nest/leak/…` (a middle segment is a directory outside) and `link/../evil` (a path that climbs with `..` after
 * following a link, the split #119 closed)
 */

let fixture = ''
let root = ''
let outside = ''
let rpc: ReturnType<typeof createRpcHandler>
let projectId = ''

const git = (args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' })

/** The place all three decoys are run through — blocking only one is useless if the rest are windows */
const ESCAPING_DIRS = ['leak', 'nest/leak', 'link/../evil'] as const
// `leakfile` is a link to a file, which a junction cannot be: without symlink rights on Windows it is not planted (and not asserted on)
const ESCAPING_FILES = [...(canSymlink ? ['leakfile'] : []), 'leak/secret.txt', 'nest/leak/secret.txt', 'link/../evil/secret.txt']

beforeEach(async () => {
  // native: on Windows the temp folder can be an 8.3 short name (C:\Users\RUNNER~1), which only the native call expands,
  // and the host answers with the expanded path (#14)
  fixture = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-contain-')))
  root = join(fixture, 'project')
  outside = join(fixture, 'outside')
  mkdirSync(root)
  mkdirSync(outside)
  writeFileSync(join(outside, 'secret.txt'), 'OUTSIDE-SECRET\n')

  git(['init', '-q'])
  git(['config', 'user.email', 't@t'])
  git(['config', 'user.name', 't'])

  writeFileSync(join(root, 'inside.txt'), 'inside\n')
  mkdirSync(join(root, 'dst'))
  linkDir(outside, join(root, 'leak'))
  if (canSymlink) linkFile(join(outside, 'secret.txt'), join(root, 'leakfile'))
  mkdirSync(join(root, 'nest'))
  linkDir(outside, join(root, 'nest', 'leak'))
  // The link's target sits deeper than the link itself: the shape where the guard and the syscall disagreed (#119)
  mkdirSync(join(root, 'sub', 'deep'), { recursive: true })
  mkdirSync(join(root, 'sub', 'evil'))
  linkDir(join(root, 'sub', 'deep'), join(root, 'link'))
  linkDir(outside, join(root, 'evil'))
  // Lets the repository track the link — a link planted by a checkout is this item's threat model
  git(['add', '-A'])
  git(['commit', '-qm', 'plant'])

  const adapters = new Map<ToolName, AgentAdapter>()
  const mgr = testHost(new Store(), adapters, () => {})
  rpc = createRpcHandler(mgr, adapters)
  projectId = ((await rpc('projects.add', { path: root })) as { id: string }).id
})

afterEach(async () => {
  // Leaving the watcher running would hold onto the deleted directory and keep the process from ending
  await rpc('fs.watch', { projectId, paths: [] })
  rmSync(fixture, { recursive: true, force: true })
})

describe('surface 1 — read', () => {
  it('rejects every read that passes through a link pointing outside', async () => {
    for (const path of ESCAPING_FILES) {
      await expect(rpc('fs.readFile', { projectId, path }), path).rejects.toThrow(/outside the project/i)
    }
  })

  it('reads a file inside the project as usual', async () => {
    await expect(rpc('fs.readFile', { projectId, path: 'inside.txt' })).resolves.toMatchObject({ text: 'inside\n' })
  })
})

describe('surface 1b — whether a reply\'s path is a file (fs.exists)', () => {
  it('says false for every path through a link out, a folder or nothing, and true for a file or a tail of one', async () => {
    writeFileSync(join(root, 'sub', 'deep', 'note.txt'), 'note\n')
    const paths = ['inside.txt', 'deep/note.txt', 'dst', 'missing.txt', '../outside/secret.txt', 'leak', ...ESCAPING_FILES]
    const { exists } = (await rpc('fs.exists', { projectId, paths })) as { exists: boolean[] }
    expect(Object.fromEntries(paths.map((p, i) => [p, exists[i]]))).toEqual(
      Object.fromEntries(paths.map((p) => [p, p === 'inside.txt' || p === 'deep/note.txt'])),
    )
  })
})

describe('surface 2 — listing', () => {
  it('does not list a directory pointing outside', async () => {
    for (const path of ESCAPING_DIRS) {
      await expect(rpc('fs.listDir', { projectId, path }), path).rejects.toThrow(/outside the project/i)
    }
  })

  /**
   * In the root listing, a link comes back as a **file** (`isDir: false`). This is because
   * readdir's Dirent uses lstat and does not follow the link, which in turn means the tree never
   * tries to expand that entry. What is checked here is that no name from outside slips into the
   * listing.
   */
  it('no name from outside is mixed into the root listing', async () => {
    const entries = (await rpc('fs.listDir', { projectId, path: '' })) as { name: string; isDir: boolean }[]
    expect(entries.map((e) => e.name)).not.toContain('secret.txt')
    expect(entries.find((e) => e.name === 'leak')?.isDir).toBe(false)
  })
})

describe('surface 3 — watch', () => {
  it('does not attach a watcher to a directory pointing outside', async () => {
    const res = (await rpc('fs.watch', { projectId, paths: [...ESCAPING_DIRS] })) as { watched: number }
    expect(res).toEqual({ watched: 0 })
  })

  it('watches a directory inside the project as usual', async () => {
    await expect(rpc('fs.watch', { projectId, paths: ['sub'] })).resolves.toEqual({ watched: 1 })
  })
})

describe('surface 4 — write destination', () => {
  it('does not move into a folder pointing outside', async () => {
    for (const toDir of ESCAPING_DIRS) {
      await expect(rpc('fs.move', { projectId, from: 'inside.txt', toDir }), toDir).rejects.toThrow(
        /outside the project/i,
      )
    }
    expect(readFileSync(join(root, 'inside.txt'), 'utf8')).toBe('inside\n')
    expect(readdirSync(outside)).toEqual(['secret.txt'])
  })

  itSymlink('does not move a link pointing outside, even the link itself', async () => {
    await expect(rpc('fs.move', { projectId, from: 'leakfile', toDir: 'dst' })).rejects.toThrow(
      /outside the project/i,
    )
    expect(readdirSync(join(root, 'dst'))).toEqual([])
  })

  it('does not create a file in a folder pointing outside', async () => {
    const dataBase64 = Buffer.from('PWNED\n').toString('base64')
    for (const toDir of ESCAPING_DIRS) {
      await expect(
        rpc('fs.importFile', { projectId, toDir, name: 'planted.txt', dataBase64 }),
        toDir,
      ).rejects.toThrow(/outside the project/i)
    }
    expect(readdirSync(outside)).toEqual(['secret.txt'])
    expect(existsSync(join(fixture, 'planted.txt'))).toBe(false)
  })
})

describe('surface 5 — paths passed through to the OS', () => {
  /**
   * Trash, "Reveal in Finder," and "Open in IDE" all pass through this one door (`fs.resolve`).
   * The shell has no concept of a project, so once a path leading outside is produced here, there
   * is no further check downstream.
   */
  it('does not produce an absolute path for a path that points outside', async () => {
    for (const path of [...ESCAPING_FILES, ...ESCAPING_DIRS]) {
      await expect(rpc('fs.resolve', { projectId, path }), path).rejects.toThrow(/outside the project/i)
    }
  })

  it('a file inside the project is passed through as its normalized absolute path', async () => {
    await expect(rpc('fs.resolve', { projectId, path: 'inside.txt' })).resolves.toEqual({
      path: realpathSync(join(root, 'inside.txt')),
    })
  })

  /*
   * A repository can carry `old-build -> .` (#838): resolved to its target, the trash got the project folder itself.
   * For the trash the entry is the link; for revealing or opening, the target, never the project folder.
   */
  it('a link to the project folder: the trash gets the link, reveal and open are refused', async () => {
    linkDir('.', join(root, 'old-build'))
    await expect(rpc('fs.resolve', { projectId, path: 'old-build', purpose: 'trash' })).resolves.toEqual({ path: join(realpathSync(root), 'old-build') })
    for (const purpose of [undefined, 'reveal', 'open'] as const) {
      await expect(rpc('fs.resolve', { projectId, path: 'old-build', ...(purpose ? { purpose } : {}) }), String(purpose)).rejects.toThrow(/project folder itself/)
    }
    for (const path of ['', '.', 'sub/..']) {
      await expect(rpc('fs.resolve', { projectId, path, purpose: 'trash' }), path).rejects.toThrow(/project folder itself/)
    }
  })

  // "Delete project and trash folder" has its own door (#838): the file tree's trash never reaches the folder
  it('the project folder goes to the trash only through its own purpose, or an older window’s literal root', async () => {
    linkDir('.', join(root, 'old-build'))
    const folder = { path: realpathSync(root) }
    await expect(rpc('fs.resolve', { projectId, path: 'anything', purpose: 'project' })).resolves.toEqual(folder)
    // An older window's dialog sends '.' with no purpose
    await expect(rpc('fs.resolve', { projectId, path: '.' })).resolves.toEqual(folder)
    // The file tree never: not with the trash purpose, and not through a link with none
    await expect(rpc('fs.resolve', { projectId, path: '.', purpose: 'trash' })).rejects.toThrow(/project folder itself/)
    await expect(rpc('fs.resolve', { projectId, path: 'old-build' })).rejects.toThrow(/project folder itself/)
  })

  itSymlink('the trash gets a link that points outside as the link, and still refuses a folder link in the middle', async () => {
    await expect(rpc('fs.resolve', { projectId, path: 'leakfile', purpose: 'trash' })).resolves.toEqual({ path: join(realpathSync(root), 'leakfile') })
    for (const path of ['leak/secret.txt', 'nest/leak/secret.txt', 'link/../evil/secret.txt']) {
      await expect(rpc('fs.resolve', { projectId, path, purpose: 'trash' }), path).rejects.toThrow(/outside the project/i)
    }
  })

  itSymlink('reveal and open follow a link inside the project to its target (CLAUDE.md -> AGENTS.md)', async () => {
    writeFileSync(join(root, 'AGENTS.md'), 'rules\n')
    linkFile('AGENTS.md', join(root, 'CLAUDE.md'))
    await expect(rpc('fs.resolve', { projectId, path: 'CLAUDE.md', purpose: 'open' })).resolves.toEqual({ path: realpathSync(join(root, 'AGENTS.md')) })
  })
})

/**
 * A hard link is a case this guard cannot answer, so it is not blocked, and this pins that down. A symbolic link has a target
 * to follow and can be labeled "outside"; a hard link has none, as the entry sits inside the project as another name for the
 * same inode as the file outside, and the checked string is exactly the string used. Rejecting by link count (`nlink > 1`)
 * would turn a third of an ordinary clone into "files that cannot be opened": `git clone --local` gives 214 of 670 files an
 * nlink of 2, as git links `.git/objects` and pnpm does the same without clonefile. So the defense sits elsewhere: sending a
 * hard link to the trash deletes only the project-side name and the outside file remains, which `fs.resolve` returning the path
 * inside the project proves
 */
describe('hard link — a limit that cannot be answered by path alone', () => {
  it('the path passed to the OS is the name inside the project — trash does not delete the outside file', async () => {
    linkSync(join(outside, 'secret.txt'), join(root, 'hard.txt'))
    await expect(rpc('fs.resolve', { projectId, path: 'hard.txt' })).resolves.toEqual({
      path: join(root, 'hard.txt'),
    })
  })
})
