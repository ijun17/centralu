import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentAdapter } from '../adapters/contract.js'
import { OpenCodeAdapter } from '../adapters/opencode/index.js'
import { realOs } from '../os/real.js'
import { cliUpdate, type CliNotUpdated } from './cli-hand-over.js'

const { files, paths, env } = realOs()
const { join, delimiter } = paths.path

const NOT_WITH_PNPM = 'it leaves the copy installed with pnpm old'
const OUTPUT = { out: '/data/cli-updates/opencode.out', err: '/data/cli-updates/opencode.err' }

describe('a CLI update that failed is handed to the Assistant (#2985)', () => {
  let dir = ''
  let installed: string | null
  let ran: number
  let told: CliNotUpdated[]
  let newest: () => Promise<Response>
  const cli = () => join(dir, 'global', 'opencode')

  beforeEach(() => {
    dir = files.mkdtempSync(join(env.temp, 'cc-hand-over-'))
    for (const folder of ['bin', 'global', 'elsewhere']) files.mkdirSync(join(dir, folder))
    vi.stubEnv('PATH', `${join(dir, 'bin')}${delimiter}${env.get('PATH')}`)
    installed = '2.6.7'
    ran = 0
    told = []
    newest = async () => Response.json({ version: '2.7.0' })
    vi.stubGlobal('fetch', async () => newest())
    pnpmPrints(join(dir, 'elsewhere'))
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    files.rmSync(dir, { recursive: true, force: true })
  })

  function pnpmPrints(folder: string, code = 0) {
    const script = join(dir, 'bin', 'pnpm.js')
    files.writeFileSync(script, `if (process.argv.slice(2).join(' ') === 'bin -g') console.log(${JSON.stringify(folder)})\nprocess.exitCode = ${code}\n`)
    files.writeFileSync(join(dir, 'bin', 'pnpm.cmd'), `@ECHO off\r\n"%~dp0\\node.exe"  "%~dp0\\pnpm.js" %*\r\n`)
    files.writeFileSync(join(dir, 'bin', 'pnpm'), `#!/bin/sh\nexec "${env.execPath}" "${script}" "$@"\n`)
    files.chmodSync(join(dir, 'bin', 'pnpm'), 0o755)
  }

  async function round(o: { fails?: string | null; npm?: Partial<NonNullable<AgentAdapter['npm']>> | null } = {}): Promise<string | null> {
    const u = cliUpdate(
      {
        descriptor: { name: 'opencode', label: 'OpenCode', mark: 'O', install: '', login: '' },
        ...(o.npm === null ? {} : { npm: { ...new OpenCodeAdapter().npm!, path: () => cli(), notWithPnpm: NOT_WITH_PNPM, ...o.npm } }),
        installedVersion: async () => installed,
        update: async (run) => {
          await run({ command: cli(), args: ['upgrade'] })
          return o.fails === undefined ? 'Upgrade failed' : o.fails
        },
      },
      { run: async () => ({ code: ++ran, out: '', err: '' }), output: OUTPUT, tell: (n) => told.push(n) },
    )
    const why = (await u.update?.()) ?? null
    if (why) await u.failed?.(why, installed)
    return why
  }

  it('with what is installed, what is newest, why, and where its output is', async () => {
    expect(await round()).toBe('Upgrade failed')
    expect(ran).toBe(1)
    expect(told).toEqual([{ label: 'OpenCode', installed: '2.6.7', newest: '2.7.0', path: cli(), why: 'Upgrade failed', pnpmPackage: null, output: OUTPUT }])
  })

  it('a copy installed with pnpm goes there without running the update that would break it', async () => {
    pnpmPrints(join(dir, 'global'))
    const why = `Centralu did not run OpenCode's own update, because ${NOT_WITH_PNPM}`
    expect(await round()).toBe(why)
    expect(ran).toBe(0)
    expect(told).toEqual([{ label: 'OpenCode', installed: '2.6.7', newest: '2.7.0', path: cli(), why, pnpmPackage: '@opencode/cli', output: null }])
  })

  it('a copy installed with pnpm that is already the newest is left alone, one that does not start is handed over', async () => {
    pnpmPrints(join(dir, 'global'))
    installed = '2.7.0'
    expect(await round()).toBeNull()
    expect(told).toEqual([])
    installed = null
    await round({ npm: { since: undefined } })
    expect(told.map((n) => n.installed)).toEqual([null])
    expect(ran).toBe(0)
  })

  it.each(['1.19.6', null])('a copy from before the package that is updated (%s) is left alone, however it was installed (#3397)', async (before) => {
    installed = before
    expect(await round()).toBeNull()
    pnpmPrints(join(dir, 'global'))
    expect(await round()).toBeNull()
    expect(ran).toBe(0)
    expect(told).toEqual([])
  })

  it('a CLI whose own update works with pnpm runs it, and so does any while pnpm cannot say where its copies are', async () => {
    pnpmPrints(join(dir, 'global'))
    await round({ npm: { notWithPnpm: '' }, fails: null })
    pnpmPrints(join(dir, 'global'), 1)
    await round({ fails: null })
    expect(ran).toBe(2)
    expect(told).toEqual([])
  })

  it('nothing is handed over offline, once the newest is installed after all, or for a CLI that is not on npm', async () => {
    newest = async () => Promise.reject(new Error('offline'))
    await round()
    pnpmPrints(join(dir, 'global'))
    expect(await round()).toBe('Could not reach the registry — check the network')
    newest = async () => Response.json({ version: '2.6.7' })
    pnpmPrints(join(dir, 'elsewhere'))
    await round()
    newest = async () => Response.json({ version: '2.7.0' })
    await round({ npm: null })
    expect(ran).toBe(3)
    expect(told).toEqual([])
  })
})
