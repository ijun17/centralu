import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFile, execFileSync } from 'node:child_process'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { keepBuild, KEPT_BUILD, takeBuild } from '../scripts/kept-build.mjs'
import { sha256File } from '../scripts/shell-bundle.mjs'
import { askGitHub, findKeptBuild, keptTargets } from '../scripts/release-github.mjs'

const HOST = 'apps/desktop/src-tauri/resources/host'
const APP = 'apps/desktop/src-tauri/target/release/bundle/macos/Centralu.app'
const origin = { commit: 'abcdef0'.padEnd(40, '1'), version: '1.0.0-beta.2', target: 'darwin-arm64' }
const made: string[] = []
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'cc-kept-build-'))
  made.push(dir)
  return dir
}
afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

function write(root: string, file: string, text: string, mode = 0o644) {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), text, { mode })
}

function kept(host = 'abcdef0', of = origin) {
  const built = folder()
  write(built, `${APP}/Contents/MacOS/centralu`, 'binary', 0o755)
  write(built, `${HOST}/bundle-info.json`, JSON.stringify({ commit: host }))
  const sha256 = keepBuild(built, join(built, APP), of)
  const fresh = folder()
  mkdirSync(dirname(join(fresh, KEPT_BUILD)), { recursive: true })
  cpSync(join(built, KEPT_BUILD), join(fresh, KEPT_BUILD))
  return { fresh, sha256 }
}

describe('the build a rehearsal keeps', () => {
  it('comes back on another machine with the app, its exec bit and the bundled host', () => {
    const { fresh, sha256 } = kept()
    takeBuild(fresh, APP, sha256, origin)
    const binary = join(fresh, APP, 'Contents/MacOS/centralu')
    expect(readFileSync(binary, 'utf8')).toBe('binary')
    if (process.platform !== 'win32') expect(statSync(binary).mode & 0o777).toBe(0o755)
    expect(existsSync(join(fresh, HOST, 'bundle-info.json'))).toBe(true)
  })

  it('is not even unpacked when it is not the file its job hashed', () => {
    const { fresh } = kept()
    expect(() => takeBuild(fresh, APP, '0'.repeat(64), origin)).toThrow('it was replaced after that')
    expect(existsSync(join(fresh, HOST))).toBe(false)
  })

  it('is found by the folder it was built into, when its file name carries the version', () => {
    const { fresh, sha256 } = kept()
    takeBuild(fresh, dirname(APP), sha256, origin)
    expect(existsSync(join(fresh, APP, 'Contents/MacOS/centralu'))).toBe(true)
  })

  it('writes nothing but the app and the host: a file added to it does not replace one of the checkout', () => {
    const { fresh, sha256 } = kept()
    takeBuild(fresh, APP, sha256, origin)
    const manifest = 'packaging/npm/win32-x64/package.json'
    write(fresh, manifest, 'from the build')
    execFileSync('tar', ['-czf', KEPT_BUILD, 'apps/desktop/src-tauri/target/release/build-origin.json', HOST, APP, manifest], { cwd: fresh })
    write(fresh, manifest, 'from the checkout')
    takeBuild(fresh, APP, sha256File(join(fresh, KEPT_BUILD)), origin)
    expect(readFileSync(join(fresh, manifest), 'utf8')).toBe('from the checkout')
  })

  it('is refused for another commit, version or platform', () => {
    const { fresh, sha256 } = kept()
    for (const [key, value] of Object.entries({ commit: 'b'.repeat(40), version: '1.0.0-beta.3', target: 'linux-x64' }))
      expect(() => takeBuild(fresh, APP, sha256, { ...origin, [key]: value }), key).toThrow(`the kept build is of ${key} `)
  })

  it('is refused when its host was bundled from other or uncommitted code', () => {
    for (const host of ['abcdef0-dirty', 'bbbbbbb', '']) {
      const { fresh, sha256 } = kept(host)
      expect(() => takeBuild(fresh, APP, sha256, origin), host).toThrow("the kept build's host was bundled at")
    }
  })
})

describe('finding the build of a rehearsal', () => {
  const SHA = 'c'.repeat(64)
  const notice = (artifact: number, sha = SHA) => ({ message: `kept build: artifact ${artifact}, sha256 ${sha}` })
  const said = (job: number) => `check-runs/${job}/annotations?per_page=100`
  const api = (answers: Record<string, unknown>) => async (path: string) => {
    if (!(path in answers)) throw new Error(`HTTP 404 ${path}`)
    return answers[path]
  }
  const jobs = (attempt: number, ...list: [number, string, string][]) => ({ [`actions/runs/70/attempts/${attempt}/jobs?per_page=100`]: { jobs: list.map(([id, name, conclusion]) => ({ id, name, conclusion })) } })

  it('reads the notice of that build job, among its other annotations', async () => {
    const ask = api({ 'actions/runs/70': { run_attempt: 1 }, ...jobs(1, [1, 'build linux-x64', 'success'], [2, 'linux-x64', 'success'], [3, 'build linux-arm64', 'success']), [said(1)]: [{ message: 'Node.js 20 is deprecated' }, notice(900)] })
    expect(await findKeptBuild('70', 'linux-x64', ask)).toEqual({ artifact: '900', sha256: SHA })
  })

  it('goes back to the attempt that built it when a re-run copied the job without its notice', async () => {
    const ask = api({ 'actions/runs/70': { run_attempt: 3 }, ...jobs(3, [31, 'build linux-x64', 'success']), ...jobs(2, [21, 'build linux-x64', 'success']), ...jobs(1, [11, 'build linux-x64', 'failure']), [said(31)]: [], [said(21)]: [notice(902)], [said(11)]: [notice(901)] })
    expect(await findKeptBuild('70', 'linux-x64', ask)).toEqual({ artifact: '902', sha256: SHA })
  })

  it('finds none when no successful build job says one, one says two, or says more than a page shows', async () => {
    const one = (annotations: unknown[], conclusion = 'success') => api({ 'actions/runs/70': { run_attempt: 1 }, ...jobs(1, [1, 'build linux-x64', conclusion]), [said(1)]: annotations })
    expect(await findKeptBuild('70', 'linux-x64', one([notice(1)], 'failure'))).toBeNull()
    const noise = Array.from({ length: 99 }, () => ({ message: 'x' }))
    for (const list of [[], [notice(1, 'c'.repeat(63))], [{ message: `x ${notice(1).message}` }], [notice(1), notice(2)], [notice(1), ...noise]]) expect(await findKeptBuild('70', 'linux-x64', one(list))).toBeNull()
  })

  it('counts a platform only when the very artifact its job named is still there', async () => {
    const ask = (artifacts: unknown[]) => api({ 'actions/runs/70/artifacts?per_page=100': { artifacts }, 'actions/runs/70': { run_attempt: 1 }, ...jobs(1, [1, 'build linux-x64', 'success'], [2, 'build win32-x64', 'success']), [said(1)]: [notice(901)], [said(2)]: [notice(902)] })
    const targets = ['linux-x64', 'win32-x64']
    expect(await keptTargets('70', targets, ask([{ id: 901, expired: false }, { id: 902, expired: false }]))).toEqual(targets)
    expect(await keptTargets('70', targets, ask([{ id: 901, expired: false }, { id: 902, expired: true }]))).toEqual(['linux-x64'])
    expect(await keptTargets('70', targets, ask([{ id: 999, expired: false }, { id: 902, expired: false }]))).toEqual(['win32-x64'])
  })

  async function withGitHub(answer: (path: string, res: ServerResponse) => void, run: () => Promise<void>) {
    const server = createServer((req, res) => answer(req.url!.replace('/repos/o/r/', ''), res))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    vi.stubEnv('GITHUB_API_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    vi.stubEnv('GITHUB_REPOSITORY', 'o/r')
    try {
      await run()
    } finally {
      vi.unstubAllEnvs()
      server.close()
    }
  }

  it('asks GitHub again after a server error or a lost connection, not after a refusal, and names what it asked', async () => {
    const answers = [502, 'lost', 200, 'cut', 200, 404, 502, 502, 502, 'cut', 'cut', 'cut']
    let asked = 0
    const answer = (_: string, res: ServerResponse) => {
      const next = answers[asked++]!
      if (next === 'lost') res.destroy()
      else if (next === 'cut') res.writeHead(200, { 'content-length': 100 }).write('{"a":', () => res.destroy())
      else res.writeHead(Number(next), { 'content-type': 'application/json' }).end('{"a":1}')
    }
    await withGitHub(answer, async () => {
      expect(await askGitHub('x', 1)).toEqual({ a: 1 })
      expect(await askGitHub('x', 1)).toEqual({ a: 1 })
      expect(asked).toBe(5)
      await expect(askGitHub('y', 1)).rejects.toThrow('HTTP 404 for y')
      expect(asked).toBe(6)
      await expect(askGitHub('z', 1)).rejects.toThrow('HTTP 502 for z')
      expect(asked).toBe(9)
      await expect(askGitHub('w', 1)).rejects.toThrow(/^No whole answer \(.+\) for w$/)
      expect(asked).toBe(12)
    })
  })

  it('hands the artifact and its hash to the next step of the job, and fails the job when there is none', async () => {
    const ask = api({ 'actions/runs/70': { run_attempt: 1 }, ...jobs(1, [1, 'build linux-x64', 'success']), [said(1)]: [notice(900)] })
    const answer = (path: string, res: ServerResponse) => void ask(path).then((found) => res.end(JSON.stringify(found)), () => res.writeHead(404).end())
    const output = join(folder(), 'output')
    writeFileSync(output, '')
    await withGitHub(answer, async () => {
      const find = (target: string) => promisify(execFile)(process.execPath, ['scripts/release-github.mjs', '70', target], { env: { ...process.env, GITHUB_OUTPUT: output } })
      await expect(find('win32-x64')).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining('::error::') })
      expect(readFileSync(output, 'utf8')).toBe('')
      await find('linux-x64')
      expect(readFileSync(output, 'utf8')).toBe(`artifact=900\nsha256=${SHA}\n`)
    })
  })
})
