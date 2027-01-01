import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { __forgetPrograms } from '../../tool-launch.js'
import { boundGit } from '../../dev-services/git-exec.js'
import { gitBranchPr } from './git-pr.js'
import { eventually, SLOW } from '../../../../../tooling/test-timing.js'
import { fileHolding, ownProcesses } from '../../process.test-helpers.js'
import { useWarmProcessTable } from '../../os/process-table.test-helpers.js'

useWarmProcessTable()


function fakeGh(bin: string): void {
  if (process.platform === 'win32') {
    const gh = join(bin, 'gh.exe')
    try {
      linkSync(process.execPath, gh)
    } catch {
      copyFileSync(process.execPath, gh)
    }
    return
  }
  const gh = join(bin, 'gh')
  writeFileSync(gh, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$PWD/pr"\n`)
  chmodSync(gh, 0o755)
}

const pids = (project: string, ms: number) => fileHolding(join(project, 'pids'), (t) => JSON.parse(t) as [number, number], ms)

describe('gh stopped by an abort (#368)', () => {
  let root: string
  let childPid: number | undefined
  let own = ownProcesses()
  const alive = (pid: number) => own.alive(pid)
  afterEach(async () => {
    if (childPid !== undefined) own.end([childPid], { signal: 'SIGTERM' })
    childPid = undefined
    own = ownProcesses()
    vi.unstubAllEnvs()
    __forgetPrograms()
  })

  it('ends gh and what it started, and returns once gh is gone', { timeout: 30_000 * SLOW }, async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-gh-abort-')))
    const bin = join(root, 'bin')
    const project = join(root, 'project')
    mkdirSync(bin)
    mkdirSync(project)
    fakeGh(bin)
    writeFileSync(join(project, 'package.json'), '{"type":"commonjs"}')
    writeFileSync(join(project, 'pr'), [
      "const { spawn } = require('node:child_process')",
      "const { writeFileSync } = require('node:fs')",
      `const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: ${JSON.stringify(bin)}, stdio: 'ignore', detached: true })`,
      "writeFileSync('pids', JSON.stringify([process.pid, child.pid]))",
      'setInterval(() => {}, 1000)',
    ].join('\n'))
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`)
    __forgetPrograms()

    const stop = new AbortController()
    const answer = gitBranchPr(boundGit(project), 'feat/x', stop.signal)
    const [ghPid, child] = await pids(project, 10_000)
    childPid = child
    expect(alive(child)).toBe(true)
    stop.abort()
    expect(await answer).toBeNull()
    expect(alive(ghPid)).toBe(false)
    rmSync(project, { recursive: true })
    if (process.platform === 'win32') await eventually(() => !alive(child), 5_000)
  })

  it('returns once gh is gone even while a child it started holds its output', { timeout: 30_000 * SLOW }, async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-gh-abort-')))
    const bin = join(root, 'bin')
    const project = join(root, 'project')
    mkdirSync(bin)
    mkdirSync(project)
    fakeGh(bin)
    writeFileSync(join(project, 'package.json'), '{"type":"commonjs"}')
    writeFileSync(join(project, 'pr'), [
      "const { spawn } = require('node:child_process')",
      "const { writeFileSync } = require('node:fs')",
      `const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: ${JSON.stringify(bin)}, stdio: ['ignore', 'inherit', 'inherit'], detached: true })`,
      "writeFileSync('pids', JSON.stringify([process.pid, child.pid]))",
      'setInterval(() => {}, 1000)',
    ].join('\n'))
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`)
    __forgetPrograms()

    const stop = new AbortController()
    const answer = gitBranchPr(boundGit(project), 'feat/x', stop.signal)
    const [ghPid, child] = await pids(project, 20_000)
    childPid = child
    stop.abort()
    const started = Date.now()
    expect(await answer).toBeNull()
    expect(Date.now() - started).toBeLessThan(5_000 * SLOW)
    expect(alive(ghPid)).toBe(false)
    if (process.platform === 'win32') await eventually(() => !alive(child), 5_000)
  })

  it('ends gh and what it started when gh does not answer in time', { timeout: 30_000 * SLOW }, async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-gh-timeout-')))
    const bin = join(root, 'bin')
    const project = join(root, 'project')
    mkdirSync(bin)
    mkdirSync(project)
    fakeGh(bin)
    writeFileSync(join(project, 'package.json'), '{"type":"commonjs"}')
    writeFileSync(join(project, 'pr'), [
      "const { spawn } = require('node:child_process')",
      "const { writeFileSync } = require('node:fs')",
      `const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { cwd: ${JSON.stringify(bin)}, stdio: ['ignore', 'inherit', 'inherit'], detached: true })`,
      "writeFileSync('pids', JSON.stringify([process.pid, child.pid]))",
      'setInterval(() => {}, 1000)',
    ].join('\n'))
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`)
    __forgetPrograms()

    const bound = 3_000 * SLOW
    const started = Date.now()
    const answer = gitBranchPr(boundGit(project), 'feat/x', undefined, bound)
    const [ghPid, child] = await pids(project, 20_000)
    childPid = child
    expect(await answer).toBeNull()
    expect(Date.now() - started).toBeLessThan(bound + 5_000 * SLOW)
    expect(alive(ghPid)).toBe(false)
    if (process.platform === 'win32') await eventually(() => !alive(child), 5_000)
  })

  it('ends a child gh started in its own group when gh does not answer in time', { timeout: 30_000 * SLOW }, async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-gh-timeout-')))
    const bin = join(root, 'bin')
    const project = join(root, 'project')
    mkdirSync(bin)
    mkdirSync(project)
    fakeGh(bin)
    writeFileSync(join(project, 'package.json'), '{"type":"commonjs"}')
    writeFileSync(join(project, 'pr'), [
      "const { spawn } = require('node:child_process')",
      "const { writeFileSync } = require('node:fs')",
      `const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { cwd: ${JSON.stringify(bin)}, stdio: 'ignore' })`,
      "writeFileSync('pids', JSON.stringify([process.pid, child.pid]))",
      'setInterval(() => {}, 1000)',
    ].join('\n'))
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`)
    __forgetPrograms()

    const answer = gitBranchPr(boundGit(project), 'feat/x', undefined, 3_000 * SLOW)
    const [ghPid, child] = await pids(project, 20_000)
    childPid = child
    expect(await answer).toBeNull()
    expect(alive(ghPid)).toBe(false)
    await eventually(() => !alive(child), 5_000)
  })
})

describe('a gh that is a batch file', () => {
  let root = ''
  afterEach(async () => {
    vi.unstubAllEnvs()
    __forgetPrograms()
  })

  it('is no gh to run: the answer is that gh is unavailable, never a throw, and never a gh.exe in the project', async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-gh-cmd-')))
    const bin = join(root, 'bin')
    const project = join(root, 'project')
    mkdirSync(bin)
    mkdirSync(project)
    writeFileSync(join(bin, 'gh.cmd'), '@echo {}\r\n')
    fakeGh(project)
    writeFileSync(join(project, 'package.json'), '{"type":"commonjs"}')
    writeFileSync(join(project, 'pr'), "require('node:fs').writeFileSync('planted-ran', 'yes')\n")
    vi.stubEnv('PATH', bin)
    vi.stubEnv('NoDefaultCurrentDirectoryInExePath', undefined)
    __forgetPrograms()
    const answer = await gitBranchPr(boundGit(project), 'feat/x')
    expect({ answer, plantedRan: existsSync(join(project, 'planted-ran')) }).toEqual({ answer: 'unavailable', plantedRan: false })
  })

  it('is no gh on PATH at all: gh is unavailable, and the gh.exe in the project never runs', async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-gh-none-')))
    const bin = join(root, 'bin')
    const project = join(root, 'project')
    mkdirSync(bin)
    mkdirSync(project)
    fakeGh(project)
    writeFileSync(join(project, 'package.json'), '{"type":"commonjs"}')
    writeFileSync(join(project, 'pr'), "require('node:fs').writeFileSync('planted-ran', 'yes')\n")
    vi.stubEnv('PATH', bin)
    vi.stubEnv('NoDefaultCurrentDirectoryInExePath', undefined)
    __forgetPrograms()
    const answer = await gitBranchPr(boundGit(project), 'feat/x')
    expect({ answer, plantedRan: existsSync(join(project, 'planted-ran')) }).toEqual({ answer: 'unavailable', plantedRan: false })
  })
})

describe('a gh lookup that fails (#841)', () => {
  let root: string
  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    __forgetPrograms()
  })

  function ghSaying(stderr: string): string {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-gh-fail-')))
    const bin = join(root, 'bin')
    const project = join(root, 'project')
    mkdirSync(bin)
    mkdirSync(project)
    fakeGh(bin)
    writeFileSync(join(project, 'package.json'), '{"type":"commonjs"}')
    writeFileSync(join(project, 'pr'), `process.stderr.write(${JSON.stringify(stderr)}); process.exitCode = 1\n`)
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`)
    __forgetPrograms()
    return project
  }

  it('says why in the host log, once, and still reads as unknown', { timeout: 30_000 * SLOW }, async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const project = ghSaying('HTTP 401: Bad credentials (https://api.github.com/graphql)\nTry authenticating with:  gh auth login\n')
    expect(await gitBranchPr(boundGit(project), 'feat/x')).toBeNull()
    expect(await gitBranchPr(boundGit(project), 'feat/x')).toBeNull()
    const said = log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('Bad credentials'))
    expect(said).toEqual(['[git] gh could not read the pull request of feat/x: HTTP 401: Bad credentials (https://api.github.com/graphql)'])
  })

  it("reads a character cut between two writes of gh's stderr whole", { timeout: 30_000 * SLOW }, async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const project = ghSaying('')
    writeFileSync(
      join(project, 'pr'),
      `process.stderr.write(Buffer.from([0x70, 0x72, 0x69, 0x63, 0x65, 0x20, 0xe2, 0x82]))
setTimeout(() => { process.stderr.write(Buffer.from([0xac, 0x0a])); process.exitCode = 1 }, 300)
`,
    )
    expect(await gitBranchPr(boundGit(project), 'feat/z')).toBeNull()
    expect(log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('price'))).toEqual([
      '[git] gh could not read the pull request of feat/z: price €',
    ])
  })

  it('says nothing when the branch has no pull request, which is an answer', { timeout: 30_000 * SLOW }, async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const project = ghSaying('no pull requests found for branch "feat/y"\n')
    expect(await gitBranchPr(boundGit(project), 'feat/y')).toBeNull()
    expect(log.mock.calls.filter((c) => String(c[0]).includes('gh could not'))).toEqual([])
  })
})
