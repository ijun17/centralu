import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentAdapter } from '../adapters/contract.js'
import { realOs } from '../os/real.js'
import { UPDATES_ASKED_TEXTS } from '../tools/seat-texts.js'
import { cliUpdate, type CliNotUpdated } from './cli-hand-over.js'

const { files, paths, env } = realOs()
const { join, delimiter } = paths.path

const NOT_WITH_PNPM = 'it leaves a copy installed with pnpm unable to start'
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
    installed = '1.19.2'
    ran = 0
    told = []
    newest = async () => Response.json({ version: '1.19.6' })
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
        ...(o.npm === null ? {} : { npm: { package: 'opencode-ai', path: () => cli(), notWithPnpm: NOT_WITH_PNPM, ...o.npm } }),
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
    expect(told).toEqual([{ label: 'OpenCode', installed: '1.19.2', newest: '1.19.6', path: cli(), why: 'Upgrade failed', pnpmPackage: null, output: OUTPUT }])
  })

  it('a copy installed with pnpm goes there without running the update that would break it', async () => {
    pnpmPrints(join(dir, 'global'))
    const why = `Centralu did not run OpenCode's own update, because ${NOT_WITH_PNPM}`
    expect(await round()).toBe(why)
    expect(ran).toBe(0)
    expect(told).toEqual([{ label: 'OpenCode', installed: '1.19.2', newest: '1.19.6', path: cli(), why, pnpmPackage: 'opencode-ai', output: null }])
  })

  it('a copy installed with pnpm that is already the newest is left alone, one that does not start is handed over', async () => {
    pnpmPrints(join(dir, 'global'))
    installed = '1.19.6'
    expect(await round()).toBeNull()
    expect(told).toEqual([])
    installed = null
    await round()
    expect(told.map((n) => n.installed)).toEqual([null])
    expect(ran).toBe(0)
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
    newest = async () => Response.json({ version: '1.19.2' })
    pnpmPrints(join(dir, 'elsewhere'))
    await round()
    newest = async () => Response.json({ version: '1.19.6' })
    await round({ npm: null })
    expect(ran).toBe(3)
    expect(told).toEqual([])
  })
})

describe('what the Assistant reads about it', () => {
  const failed: CliNotUpdated = { label: 'OpenCode', installed: '1.19.2', newest: '1.19.6', path: '/pn/bin/opencode', why: 'Upgrade failed', pnpmPackage: null, output: OUTPUT }

  it('a failed update', () => {
    expect(UPDATES_ASKED_TEXTS.cliNotUpdated(failed)).toBe(
      [
        'Centralu could not update OpenCode on this computer. Installed: 1.19.2. Newest: 1.19.6.',
        'The copy Centralu runs: `/pn/bin/opencode`.',
        'Why: Upgrade failed.',
        "The update's full output: `/data/cli-updates/opencode.out` and `/data/cli-updates/opencode.err`.",
        'Please update it. It is done when `/pn/bin/opencode --version` works and prints the newest version that its installer offers. If that is slightly older than 1.19.6, that is fine: do not force a version. Update that copy; do not add a second one.',
        'If you cannot do it, send the person a note: what you tried, what it said, and what they can do.',
      ].join('\n'),
    )
  })

  it('a copy installed with pnpm, with the command that worked', () => {
    const text = UPDATES_ASKED_TEXTS.cliNotUpdated({ ...failed, installed: null, pnpmPackage: 'opencode-ai', output: null })
    expect(text).toContain('Installed: its version could not be read. Newest: 1.19.6.\nThe copy Centralu runs: `/pn/bin/opencode`, installed with pnpm.\n')
    expect(text).toContain('This worked in tests on Linux: `pnpm add -g --allow-build=opencode-ai opencode-ai@latest`.')
    expect(text).not.toContain('full output')
  })
})
