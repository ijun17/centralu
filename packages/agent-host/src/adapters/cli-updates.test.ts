import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClaudeAdapter } from './claude/index.js'
import { CodexAdapter } from './codex/index.js'
import { grokProfile } from './grok/index.js'
import { openCodeProfile } from './opencode/index.js'
import { realOs } from '../os/real.js'
import type { UpdateRun } from './self-update.js'

const { files, paths, env } = realOs()
const { join, delimiter } = paths.path

describe("each CLI's own update command (#2985)", () => {
  let dir = ''
  let ran: string[][]
  beforeEach(() => {
    dir = files.mkdtempSync(join(env.temp, 'cc-cli-own-'))
    ran = []
    vi.stubEnv('PATH', `${join(dir, 'bin')}${delimiter}${env.get('PATH')}`)
    vi.stubEnv('GROK_HOME', join(dir, 'grok-home'))
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    files.rmSync(dir, { recursive: true, force: true })
  })

  function npmInstalled(name: string, pkg: string, version: string): (to: string) => void {
    const root = join(dir, 'bin', 'node_modules', pkg)
    files.mkdirSync(join(root, 'bin'), { recursive: true })
    const script = join(root, 'bin', `${name}.js`)
    const manifest = join(root, 'package.json')
    files.writeFileSync(script, `#!/usr/bin/env node\nconsole.log((process.env.SAY_NAME ?? '') + JSON.parse(require('node:fs').readFileSync(${JSON.stringify(manifest)}, 'utf8')).version)\n`)
    files.writeFileSync(join(dir, 'bin', `${name}.cmd`), `@ECHO off\r\n"%~dp0\\node.exe"  "%~dp0\\node_modules\\${pkg.replace('/', '\\')}\\bin\\${name}.js" %*\r\n`)
    files.writeFileSync(join(dir, 'bin', name), `#!/bin/sh\nexec "${env.execPath}" "${script}" "$@"\n`)
    files.chmodSync(join(dir, 'bin', name), 0o755)
    const install = (to: string) => files.writeFileSync(manifest, JSON.stringify({ name: pkg, version: to }))
    install(version)
    return install
  }

  const run = (ends: { out?: string; err?: string; code?: number; does?: () => void }): UpdateRun => async (launch) => {
    ran.push(launch.args.slice(-1))
    ends.does?.()
    return { code: ends.code ?? 0, out: ends.out ?? '', err: ends.err ?? '' }
  }
  const registry = (answer: () => Promise<Response>) => {
    const asked = vi.fn(async (_url: string) => answer())
    vi.stubGlobal('fetch', asked)
    return asked
  }
  const codex = () => new CodexAdapter({ git: async () => ({ stdout: '', stderr: '' }) as never })

  it('Codex is updated only when the registry has a newer one: its npm update installs again each time', async () => {
    const install = npmInstalled('codex', '@openai/codex', '0.177.0')
    const asked = registry(async () => Response.json({ version: '0.179.0' }))
    expect(await codex().update(run({ does: () => install('0.179.0') }))).toBeNull()
    expect(ran).toEqual([['update']])
    expect(await codex().update(run({}))).toBeNull()
    expect(ran).toHaveLength(1)
    expect(asked.mock.calls[0]?.[0]).toBe('https://registry.npmjs.org/@openai/codex/latest')
  })

  it('Codex whose update ends well and brings nothing was not updated, as a newer one is known', async () => {
    npmInstalled('codex', '@openai/codex', '0.177.0')
    registry(async () => Response.json({ version: '0.179.0' }))
    expect(await codex().update(run({}))).toBe('its update ran, but the copy in use is still 0.177.0')
  })

  it('Codex is left alone while the registry cannot be reached', async () => {
    npmInstalled('codex', '@openai/codex', '0.177.0')
    registry(async () => Promise.reject(new Error('offline')))
    expect(await codex().update(run({}))).toBe('Could not reach the registry — check the network')
    expect(ran).toEqual([])
  })

  it('Claude Code that says it updated while the copy in use stayed old was not updated', async () => {
    npmInstalled('claude', '@anthropic-ai/claude-code', '2.1.350')
    const out = 'Successfully updated from 2.1.350 to version 2.1.355\n'
    expect(await new ClaudeAdapter({ dataRoot: () => dir }).update(run({ out }))).toBe('its update ran, but the copy in use is still 2.1.350')
    expect(ran).toEqual([['update']])
  })

  it('Claude Code whose version cannot be read, as its own installer leaves it on Windows, is believed', async () => {
    npmInstalled('claude', '@anthropic-ai/claude-code', '2.1.350')
    const claude = new ClaudeAdapter({ dataRoot: () => dir })
    vi.spyOn(claude, 'installedVersion').mockResolvedValue(null)
    expect(await claude.update(run({ out: 'Successfully updated from 2.1.350 to version 2.1.355\n' }))).toBeNull()
    expect(await claude.update(run({ code: 1, err: 'Error: no permission\n' }))).toBe('no permission')
  })

  it('OpenCode’s failure ends with exit code 0, and its new version is read at once', async () => {
    const install = npmInstalled('opencode', 'opencode-ai', '1.19.4')
    const p = openCodeProfile()
    expect(await p.installedVersion()).toBe('1.19.4')
    expect(await p.update!(run({ out: "■  Couldn't check for updates\n" }))).toBe("Couldn't check for updates")
    expect(await p.update!(run({ does: () => install('1.19.6') }))).toBeNull()
    expect(await p.installedVersion()).toBe('1.19.6')
    expect(ran).toEqual([['upgrade'], ['upgrade']])
  })

  it('Grok Build’s new version is read at once', async () => {
    vi.stubEnv('SAY_NAME', 'grok ')
    const install = npmInstalled('grok', 'grok', '1.0.110')
    const p = grokProfile()
    expect(await p.installedVersion()).toBe('1.0.110')
    expect(await p.update!(run({ does: () => install('1.0.116') }))).toBeNull()
    expect(await p.installedVersion()).toBe('1.0.116')
    expect(ran).toEqual([['update']])
  })

  it('a CLI that is not installed is not run', async () => {
    vi.stubEnv('PATH', join(dir, 'bin'))
    const updates = [codex(), new ClaudeAdapter({ dataRoot: () => dir }), openCodeProfile(), grokProfile()].map((a) => a.update!(run({})))
    expect(await Promise.all(updates)).toEqual([null, null, null, null])
    expect(ran).toEqual([])
    expect(files.existsSync(join(dir, 'bin'))).toBe(false)
  })
})
