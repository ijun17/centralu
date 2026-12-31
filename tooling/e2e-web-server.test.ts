import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SLOW } from './test-timing.js'
import { freePort } from './free-port.js'
import reportServerDeaths, { deathLines, readDeaths } from '../e2e/web-server-report.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const SCRIPT = join(root, 'scripts', 'e2e-web-server.mjs')

const running: ChildProcess[] = []
const urls: string[] = []
afterEach(async () => {
  for (const c of running.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL')
  for (const u of urls.splice(0)) await fetch(`${u}/die`).catch(() => {})
})

function standIn(dir: string): string {
  const file = join(dir, 'server.mjs')
  writeFileSync(
    file,
    [
      "import { createServer } from 'node:http'",
      "import { existsSync, readFileSync, writeFileSync } from 'node:fs'",
      'const [port, lives, mode] = process.argv.slice(2)',
      "if (mode === 'never') await new Promise(() => setTimeout(() => process.exit(7), 1_000))",
      "const life = (existsSync(lives) ? Number(readFileSync(lives, 'utf8')) : 0) + 1",
      'writeFileSync(lives, String(life))',
      'createServer((req, res) => {',
      '  res.end(String(life))',
      "  if (req.url === '/die') setImmediate(() => process.exit(134))",
      "}).listen(Number(port), '127.0.0.1', () => console.log(`  Local:   http://127.0.0.1:\u001b[1m${port}\u001b[22m/`))",
    ].join('\n'),
  )
  return file
}

function supervise(args: string[], env: NodeJS.ProcessEnv = {}): { child: ChildProcess; stdout: () => string; stderr: () => string; exited: Promise<number | null> } {
  const child = spawn(process.execPath, [SCRIPT, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } })
  running.push(child)
  let out = ''
  let err = ''
  child.stdout.on('data', (b: Buffer) => (out += stripVTControlCharacters(b.toString())))
  child.stderr.on('data', (b: Buffer) => (err += b.toString()))
  const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)))
  return { child, stdout: () => out, stderr: () => err, exited }
}

const lifeAt = (url: string): Promise<number> =>
  fetch(url)
    .then((r) => r.text())
    .then(Number)
    .catch(() => 0)

const node = `"${process.execPath}"`

describe('the e2e dev server keeper (#651)', () => {
  it('starts a server that died mid-run again, and says how it died', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-e2e-web-'))
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    urls.push(url)
    const events = join(dir, 'events.jsonl')
    const s = supervise(['--url', url, '--', node, `"${standIn(dir)}"`, String(port), `"${join(dir, 'lives')}"`], { E2E_WEB_SERVER_EVENTS: events })
    await expect.poll(() => lifeAt(url), { timeout: 15_000 * SLOW }).toBe(1)
    await expect.poll(s.stdout, { timeout: 15_000 * SLOW }).toContain(url)
    await fetch(`${url}/die`).catch(() => {})
    await expect.poll(() => lifeAt(url), { timeout: 15_000 * SLOW }).toBe(2)
    expect(s.stderr()).toMatch(/died mid-run \(exit code 134\).*Starting it again \(1 of 3\)/)
    expect(readFileSync(join(dir, 'lives'), 'utf8')).toBe('2')
    expect(readDeaths(events)).toEqual([{ url, how: 'exit code 134', restarted: true }])
  }, 30_000 * SLOW)

  it('ends with the server, not in a loop, when it never served, also while another server answers at its address (#3106)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-e2e-web-'))
    const other = createServer((_req, res) => res.end('another checkout'))
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r))
    const { port } = other.address() as AddressInfo
    try {
      const s = supervise(['--url', `http://127.0.0.1:${port}`, '--', node, `"${standIn(dir)}"`, String(port), `"${join(dir, 'lives')}"`, 'never'])
      expect(await s.exited).toBe(7)
      expect(s.stderr()).toMatch(/ended \(exit code 7\) before it said it serves/)
    } finally {
      other.close()
    }
  }, 30_000 * SLOW)

  it('gives up after its restarts, so a server that keeps dying still fails the run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-e2e-web-'))
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    const s = supervise(['--url', url, '--restarts', '0', '--', node, `"${standIn(dir)}"`, String(port), `"${join(dir, 'lives')}"`])
    await expect.poll(() => lifeAt(url), { timeout: 15_000 * SLOW }).toBe(1)
    await expect.poll(s.stdout, { timeout: 15_000 * SLOW }).toContain(url)
    await fetch(`${url}/die`).catch(() => {})
    expect(await s.exited).toBe(134)
    expect(s.stderr()).toMatch(/giving up/)
  }, 30_000 * SLOW)

  it('runs every dev server of the e2e suite', async () => {
    const { default: config } = await import('../e2e/playwright.config.js')
    const servers = [config.webServer ?? []].flat()
    expect(servers.length).toBeGreaterThanOrEqual(4)
    for (const w of servers) {
      expect(w.command).toMatch(/^node \.\.\/scripts\/e2e-web-server\.mjs --url http:\/\/127\.0\.0\.1:(\d+) -- "pnpm --filter @cc\/web exec vite build .* && pnpm --filter @cc\/web exec vite preview .*--port \1 --strictPort"$/)
      expect(w.cwd).toBeUndefined()
    }
  })
})

describe('a browser run whose own server did not start (#3106)', () => {
  it.each([
    ['e2e', () => import('../e2e/playwright.config.js')],
    ['ux', () => import('../e2e/ux/playwright.config.js')],
    ['security diff', () => import('../e2e/security-diff.config.js')],
    ['style snapshot', () => import('../e2e/style-snapshot.config.js')],
  ])('%s: waits for its own server to say it serves, so an answer from another one at that address starts no test', async (_, load) => {
    const { default: config } = await load()
    const servers = [config.webServer ?? []].flat()
    expect(servers.length).toBeGreaterThan(0)
    for (const w of servers) {
      const port = /--port (\d+) --strictPort/.exec(w.command)?.[1]
      expect(w.url).toBeUndefined()
      expect(w.port).toBeUndefined()
      expect(`  Local:   http://127.0.0.1:${port}/`).toMatch(w.wait!.stdout!)
      expect(`Error: Port ${port} is already in use`).not.toMatch(w.wait!.stdout!)
    }
  })
})

describe('the report of dev servers that died, after the run (#651)', () => {
  const death = { url: 'http://127.0.0.1:5174', how: 'exit code 134', restarted: true }

  it('is a warning annotation on GitHub Actions, and a plain line elsewhere', () => {
    expect(deathLines([death], true)).toEqual([
      '::warning title=e2e dev server died::the dev server at http://127.0.0.1:5174 died mid-run (exit code 134) and was started again; the tests talking to it then may have failed for that (#651)',
    ])
    expect(deathLines([{ ...death, restarted: false }], false)[0]).toMatch(/^\[e2e\] the dev server .* was not started again;/)
  })

  it('prints each recorded death once, from the runner, says nothing when there was none, and leaves no file of the run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-e2e-web-'))
    const file = join(dir, 'events.jsonl')
    writeFileSync(file, `${JSON.stringify(death)}\n`)
    vi.stubEnv('E2E_WEB_SERVER_EVENTS', file)
    vi.stubEnv('E2E_WEB_BUILDS', dir)
    vi.stubEnv('GITHUB_ACTIONS', 'true')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await reportServerDeaths()
      await reportServerDeaths()
      expect(log.mock.calls.map(([l]) => String(l))).toEqual([expect.stringMatching(/^::warning title=e2e dev server died::/)])
      expect(existsSync(dir)).toBe(false)
    } finally {
      log.mockRestore()
    }
  })
})
