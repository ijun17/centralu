import { afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { APP_VERSION } from '@cc/protocol'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const CLI = join(ROOT, 'packaging/npm/centralu/bin/centralu.mjs')
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function copyAt(version: string): { env: NodeJS.ProcessEnv; versionFile: string } {
  const root = mkdtempSync(join(tmpdir(), 'cc-launcher-install-'))
  dirs.push(root)
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: root, USERPROFILE: root, SystemRoot: process.env.SystemRoot }
  if (process.platform === 'win32') {
    const dir = join(root, 'Local', 'Programs', 'Centralu')
    mkdirSync(dir, { recursive: true })
    const versionFile = join(dir, 'centralu-version.txt')
    writeFileSync(versionFile, `${version}\n`)
    return { env: { ...env, LOCALAPPDATA: join(root, 'Local'), APPDATA: join(root, 'Roaming') }, versionFile }
  }
  const bundle = join(root, 'Centralu.app')
  mkdirSync(join(bundle, 'Contents'), { recursive: true })
  const versionFile = join(bundle, 'Contents', 'Info.plist')
  writeFileSync(versionFile, [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<plist version="1.0">',
    '<dict>',
    '\t<key>CFBundleShortVersionString</key>',
    `\t<string>${version}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n'))
  return { env: { ...env, CENTRALU_INSTALLED_COPY: bundle }, versionFile }
}

function install(env: NodeJS.ProcessEnv, ...args: string[]) {
  return spawnSync(process.execPath, [CLI, 'install', ...args], { encoding: 'utf8', env, timeout: 30_000 })
}

describe.runIf(process.platform === 'darwin' || process.platform === 'win32')('centralu install over a newer local build (#645)', () => {
  const local = `${APP_VERSION}.local.1`

  it.each([[[]], [['#', '--force']]])('keeps it without --force (%j), and touches nothing', (args) => {
    const { env, versionFile } = copyAt(local)
    const before = readFileSync(versionFile, 'utf8')
    const r = install(env, ...args)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain(`holds the local build ${local}`)
    expect(r.stdout).toContain('centralu install --force')
    expect(readFileSync(versionFile, 'utf8')).toBe(before)
  })

  it('goes past the keep check with --force', () => {
    const { env } = copyAt(local)
    const r = install(env, '--force')
    expect(r.stdout).not.toContain('left as it is')
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('Could not find the app package')
  })

  it.each(['9999.0.0', 'garbage'])('does not keep a copy at %s (a release, even a higher one, or malformed)', (version) => {
    const { env } = copyAt(version)
    const r = install(env)
    expect(r.stdout).not.toContain('left as it is')
    expect(r.stderr).toContain('Could not find the app package')
  })
})

const NOTES_WHAT_IT_WOULD_CHANGE = `
import child from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const { writeSync } = fs
const notes = fs.openSync(process.env.TEST_NOTES, 'a')
const note = (name) => (...args) => void writeSync(notes, JSON.stringify([name, ...args.flat().filter((a) => typeof a === 'string')]) + '\\n')
for (const api of [fs, fs.promises]) for (const name of Object.keys(api)) if (/^(rm|unlink|rename|cp|copyFile|mkdir|writeFile|append|chmod|symlink|link|truncate|createWriteStream)/.test(name)) api[name] = note(name)
for (const name of Object.keys(child)) if (name !== 'ChildProcess') child[name] = note(name)
fs.existsSync = () => true
globalThis.fetch = async (url) => {
  note('fetch')(url)
  return Response.json({ version: '9999.0.0' })
}
syncBuiltinESMExports()
`

describe('what follows install, uninstall and update (#3140)', () => {
  function run(...args: string[]) {
    const { env } = copyAt('0.0.1')
    const preload = join(env.HOME!, 'preload.mjs')
    const notes = join(env.HOME!, 'notes')
    writeFileSync(preload, NOTES_WHAT_IT_WOULD_CHANGE)
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, CLI, ...args], { encoding: 'utf8', env: { ...env, TEST_NOTES: notes }, timeout: 30_000 })
    const did = readFileSync(notes, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[])
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, did }
  }

  it.each(['install', 'uninstall', 'update'])('%s --help and -h show the help and change nothing', (command) => {
    const help = run('--help').stdout
    expect(help).toContain('centralu uninstall')
    for (const flag of ['--help', '-h']) expect(run(command, flag)).toEqual({ status: 0, stdout: help, stderr: '', did: [] })
  })

  it.each([
    ['install', ['--forced']],
    ['install', ['--force', 'now']],
    ['uninstall', ['--force']],
    ['update', ['--force']],
    ['update', ['0.1.0']],
  ])('%s %j is refused with the help and changes nothing', (command, args) => {
    const r = run(command, ...args)
    expect(r).toMatchObject({ status: 1, stdout: '', did: [] })
    expect(r.stderr).toBe(`unknown option for ${command}: ${args.at(-1)}\n\n${run('--help').stdout}`)
  })

  const works: Record<string, (r: ReturnType<typeof run>) => void> = {
    install: (r) => expect(r.stderr).toContain('Could not find the app package'),
    uninstall: (r) => expect(r.did.map(([call]) => call)).toContain('rmSync'),
    update: (r) => {
      expect(r.did).toContainEqual(['execFileSync', 'npm', 'i', '-g', 'centralu@9999.0.0'])
      expect(r.did).toContainEqual(['execFileSync', process.execPath, CLI, 'install'])
    },
  }

  it.each(Object.keys(works))('%s works alone and with the comment of a line pasted from the docs, which zsh passes on, and not with a word before it', (command) => {
    for (const args of [[], ['#', command]]) works[command]!(run(command, ...args))
    const refused = run(command, 'now', '#', command)
    expect(refused).toMatchObject({ status: 1, did: [] })
    expect(refused.stderr).toContain(`unknown option for ${command}: now\n`)
  })
})
