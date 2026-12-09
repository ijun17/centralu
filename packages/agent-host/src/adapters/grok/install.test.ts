import { describe, expect, it } from 'vitest'
import { memoryOs, type MemoryOs } from '../../os/memory.js'
import { findGrok, grokSignedIn, installedGrok } from './install.js'
import { grokProfile } from './index.js'

/** A program answering `--version` as Grok 1.0.106 did, or with `answer` */
const grokAt = (os: MemoryOs, path: string, answer = 'grok 1.0.106 (f5c6f2a85b5a)\n') =>
  os.programs.add(path, (ctx) => {
    ctx.stdout.write(answer)
  })

describe('finding Grok Build', () => {
  it('starts the native program in ~/.grok/bin, as every official install puts it, before one on PATH', () => {
    const os = memoryOs({ as: 'posix' })
    os.env.set('PATH', '/usr/local/bin')
    grokAt(os, '/usr/local/bin/grok')
    expect(findGrok(os)).toEqual({ command: '/usr/local/bin/grok', args: [] })
    grokAt(os, '/home/person/.grok/bin/grok')
    expect(findGrok(os)).toEqual({ command: '/home/person/.grok/bin/grok', args: [] })
  })

  it('reads GROK_HOME in place of ~/.grok', () => {
    const os = memoryOs({ as: 'posix' })
    grokAt(os, '/home/person/.grok/bin/grok')
    grokAt(os, '/opt/grok-home/bin/grok')
    os.env.set('GROK_HOME', '/opt/grok-home')
    expect(findGrok(os)?.command).toBe('/opt/grok-home/bin/grok')
  })

  it('takes grok.exe on Windows', () => {
    const os = memoryOs({ as: 'windows' })
    os.env.set('PATH', '')
    grokAt(os, 'C:\\Users\\person\\.grok\\bin\\grok.exe')
    expect(findGrok(os)).toEqual({ command: 'C:\\Users\\person\\.grok\\bin\\grok.exe', args: [] })
  })

  it('finds none when neither the Grok home nor PATH has it', () => {
    const os = memoryOs({ as: 'posix' })
    os.env.set('PATH', '/usr/local/bin')
    expect(findGrok(os)).toBeNull()
  })

  it('takes the version Grok answers with, and no program that answers otherwise', async () => {
    const os = memoryOs({ as: 'posix' })
    grokAt(os, '/home/person/.grok/bin/grok')
    expect(await installedGrok(os)).toEqual({ launch: { command: '/home/person/.grok/bin/grok', args: [] }, version: '1.0.106' })
    const other = memoryOs({ as: 'posix' })
    grokAt(other, '/home/person/.grok/bin/grok', 'Usage: grok <file>\n')
    expect(await installedGrok(other)).toBeNull()
  })
})

describe('whether Grok Build is signed in', () => {
  it('is its stored sign-in in the Grok home, or its API key, and neither is no sign-in', () => {
    const os = memoryOs({ as: 'posix' })
    expect(grokSignedIn(os)).toBe(false)
    os.env.set('XAI_API_KEY', 'xai-test')
    expect(grokSignedIn(os)).toBe(true)
    os.env.set('XAI_API_KEY', undefined)
    os.files.mkdirSync('/home/person/.grok', { recursive: true })
    os.files.writeFileSync('/home/person/.grok/auth.json', '{}')
    expect(grokSignedIn(os)).toBe(true)
    // Another Grok home has none
    os.env.set('GROK_HOME', '/opt/grok-home')
    expect(grokSignedIn(os)).toBe(false)
  })
})

describe('the Grok Build line', () => {
  it('says not installed, then, on the same line at once, the version and whether a sign-in is needed', async () => {
    const os = memoryOs({ as: 'posix' })
    os.env.set('PATH', '/usr/local/bin')
    const line = grokProfile({ os })
    expect(await line.detect()).toMatchObject({ tool: 'grok', installed: false, loggedIn: false, detail: 'Grok Build not found (install it from https://x.ai/cli)' })
    // Installed since: a not-found is not kept (`keptFor`)
    grokAt(os, '/home/person/.grok/bin/grok')
    expect(await line.detect()).toMatchObject({ installed: true, loggedIn: false, detail: 'grok 1.0.106 · login required' })
    os.files.writeFileSync('/home/person/.grok/auth.json', '{}')
    expect(await line.detect()).toMatchObject({ installed: true, loggedIn: true, detail: 'grok 1.0.106' })
  })

  it('starts its ACP server outside a shared leader, and nothing when it is not installed', async () => {
    const os = memoryOs({ as: 'posix' })
    os.env.set('PATH', '/usr/local/bin')
    expect(await grokProfile({ os }).launch({ sessionId: 's1', cwd: '/work', permissionPreset: 'ask' })).toBeNull()
    grokAt(os, '/home/person/.grok/bin/grok')
    expect(await grokProfile({ os }).launch({ sessionId: 's1', cwd: '/work', permissionPreset: 'ask' })).toMatchObject({ command: '/home/person/.grok/bin/grok', args: ['agent', '--no-leader', 'stdio'] })
  })

  // A trusted project's AGENTS.md was followed only under `0` (recordings `repo-rules-trusted` and `repo-rules-untrusted`);
  // `1` everywhere else, so a `0` in the host's own environment never reaches an untrusted one
  it.each([
    [true, false, { GROK_FOLDER_TRUST: '0' }],
    [true, true, { GROK_FOLDER_TRUST: '1' }],
    [false, false, { GROK_FOLDER_TRUST: '1' }],
    [false, true, { GROK_FOLDER_TRUST: '1' }],
    [undefined, false, { GROK_FOLDER_TRUST: '1' }],
  ] as const)('a project trusted %s, reading no setting files %s, passes Grok %o', async (projectTrusted, noSettingFiles, env) => {
    const os = memoryOs({ as: 'posix' })
    grokAt(os, '/home/person/.grok/bin/grok')
    const launch = await grokProfile({ os }).launch({ sessionId: 's1', cwd: '/work', permissionPreset: 'ask', projectTrusted, noSettingFiles })
    expect(launch?.env).toEqual(env)
  })
})
