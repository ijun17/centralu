import { afterEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DEFAULT_PORT, run, servePort, type Launch } from '../scripts/dev-live.mjs'
import { eventually, SLOW } from './test-timing.js'
import { freePort } from './free-port.js'

const TOKEN = 'ccs1:some-session:0123456789abcdef'
const SESSION = { CC_HOST_URL: 'ws://127.0.0.1:41234', CC_HOST_CREDENTIAL: TOKEN }
const cleanups: (() => void)[] = []
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c() })

async function heldPort() {
  const holder = net.createServer()
  await new Promise<void>((ok) => holder.listen(0, '127.0.0.1', ok))
  cleanups.push(() => holder.close())
  return (holder.address() as net.AddressInfo).port
}

function recorder() {
  const out: string[] = []
  const errs: string[] = []
  const launches: Launch[] = []
  return {
    out, errs, launches,
    deps: {
      log: (l: string) => out.push(l),
      err: (l: string) => errs.push(l),
      startVite: async (l: Launch) => { launches.push(l); return 0 },
    },
  }
}

describe('dev:live: the command', () => {
  it('picks the port: 5173 by default, PORT to choose, anything else is refused', () => {
    expect(servePort({})).toBe(DEFAULT_PORT)
    expect(DEFAULT_PORT).toBe(5173)
    expect(servePort({ PORT: '5174' })).toBe(5174)
    expect(() => servePort({ PORT: 'abc' })).toThrow(/PORT must be/)
    expect(() => servePort({ PORT: '70000' })).toThrow(/PORT must be/)
  })

  it('starts Vite on 127.0.0.1 with its session\'s host in the child\'s env only, and never prints the credential', async () => {
    const port = await freePort()
    const r = recorder()
    expect(await run({ ...SESSION, PORT: String(port) }, r.deps)).toBe(0)
    expect(r.launches).toHaveLength(1)
    const launch = r.launches[0]!
    expect(launch.args).toEqual(['--config', 'vite.config.ts', '--host', '127.0.0.1', '--port', String(port), '--strictPort'])
    expect(launch.cwd).toMatch(/apps[\\/]web$/)
    expect(launch.env.VITE_HOST_URL).toBe(SESSION.CC_HOST_URL)
    expect(launch.env.VITE_HOST_TOKEN).toBe(TOKEN)
    expect(r.out.join('\n')).toContain(`http://127.0.0.1:${port}/`)
    expect(r.out.join('\n')).toMatch(/single-user machine only/)
    expect(r.out.join('\n')).toMatch(/after it restarts, run this again from a session/)
    expect([...r.out, ...r.errs, ...launch.args].join('\n')).not.toContain(TOKEN)
    expect(process.env.VITE_HOST_TOKEN).toBeUndefined()
  })

  it.each([
    ['neither', {}],
    ['no credential', { CC_HOST_URL: SESSION.CC_HOST_URL }],
    ['no address', { CC_HOST_CREDENTIAL: TOKEN }],
  ])('stops with one line outside a Centralu session (%s), and starts no Vite', async (_name, env) => {
    const r = recorder()
    expect(await run(env, r.deps)).toBe(1)
    expect(r.launches).toEqual([])
    expect(r.errs).toEqual([expect.stringMatching(/^dev:live: This has to run inside a Centralu session/)])
    expect(r.errs.join('\n')).not.toContain(TOKEN)
  })

  it('stops with one line when the port is taken, and starts no Vite', async () => {
    const held = await heldPort()
    const r = recorder()
    expect(await run({ ...SESSION, PORT: String(held) }, r.deps)).toBe(1)
    expect(r.launches).toEqual([])
    expect(r.errs).toEqual([expect.stringContaining(`Port ${held} on 127.0.0.1 is already in use`)])
    expect(r.errs.join('\n')).not.toContain(TOKEN)
  })
})

describe.skipIf(process.platform === 'win32')('dev:live: launching Vite', () => {
  const ROOT = resolve(import.meta.dirname, '..')

  async function drive() {
    const dir = mkdtempSync(join(tmpdir(), 'cc-live-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const record = join(dir, 'record.json')
    const fake = join(dir, 'fake-vite.mjs')
    writeFileSync(fake, `
      import { renameSync, writeFileSync } from 'node:fs'
      const record = ${JSON.stringify(record)}
      // Written beside and renamed into place: the test reads the record as soon as it exists, and a plain write
      // could be seen created but still empty (#1469)
      const write = (extra = {}) => {
        writeFileSync(record + '.tmp', JSON.stringify({ pid: process.pid, token: process.env.VITE_HOST_TOKEN, url: process.env.VITE_HOST_URL, args: process.argv.slice(2), ...extra }))
        renameSync(record + '.tmp', record)
      }
      // Its handlers come before the first record: the test takes that record as ready and sends the signal, which,
      // before them, would end it by default with no record of it (#2710)
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
        process.on(sig, () => { write({ signal: sig }); process.removeAllListeners(sig); process.kill(process.pid, sig) })
      }
      write()
      setInterval(() => {}, 1000)
    `)
    const driver = join(dir, 'driver.mts')
    writeFileSync(driver, `
      import childProcess from 'node:child_process'
      import { syncBuiltinESMExports } from 'node:module'
      const spawn = childProcess.spawn
      childProcess.spawn = (...a) => { const c = spawn(...a); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); return c }
      syncBuiltinESMExports()
      const { launchVite } = await import(${JSON.stringify(pathToFileURL(join(ROOT, 'scripts/dev-live.mts')).href)})
      const code = await launchVite({ args: ['--port', '1'], cwd: ${JSON.stringify(dir)}, env: { ...process.env, VITE_HOST_URL: 'ws://127.0.0.1:41234', VITE_HOST_TOKEN: ${JSON.stringify(TOKEN)} } }, ${JSON.stringify(fake)})
      console.log('EXIT ' + code + ' PARENT_TOKEN ' + String(process.env.VITE_HOST_TOKEN))
    `)
    const child = spawn(process.execPath, ['--import', 'tsx', driver], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] })
    cleanups.push(() => { child.kill('SIGKILL') })
    let output = ''
    child.stdout.on('data', (d) => { output += d })
    child.stderr.on('data', (d) => { output += d })
    const exited = new Promise<number | null>((ok) => child.on('exit', (code, signal) => ok(code ?? (signal ? -1 : null))))
    await eventually(() => existsSync(record), 20_000)
    const fakePid = (JSON.parse(readFileSync(record, 'utf8')) as { pid: number }).pid
    cleanups.push(() => { try { process.kill(fakePid, 'SIGKILL') } catch { } })
    return { child, exited, output: () => output, read: () => JSON.parse(readFileSync(record, 'utf8')) as Record<string, unknown> }
  }

  it('gives the token to the child only and keeps it out of the command\'s own env and output', async () => {
    const d = await drive()
    const got = d.read()
    expect(got.token).toBe(TOKEN)
    expect(got.url).toBe('ws://127.0.0.1:41234')
    expect(got.args).toEqual(['--port', '1'])
    d.child.kill('SIGTERM')
    await d.exited
    expect(d.output()).toContain('PARENT_TOKEN undefined')
    expect(d.output()).not.toContain(TOKEN)
  }, 30_000 * SLOW)

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ] as const)('passes %s on to Vite and exits with 128 + the signal when Vite dies of it', async (signal, code) => {
    const d = await drive()
    d.child.kill(signal)
    await eventually(() => d.read().signal !== undefined, 20_000)
    expect(d.read().signal).toBe(signal)
    await d.exited
    expect(d.output()).toContain(`EXIT ${code} `)
  }, 30_000 * SLOW)
})
