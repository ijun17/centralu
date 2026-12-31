import { describe, expect, it } from 'vitest'
import { memoryOs, type MemoryOs } from '../../os/memory.js'
import { antigravityProfile } from './index.js'
import { findAgy, oldConversations, removeOwnPrograms } from './install.js'

const OWN = '/home/person/.local/bin/agy'
const DATA = '/home/person/.centralu'
const OLD_HOME = `${DATA}/tools/antigravity/gemini-home`
const USAGE = JSON.stringify({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.8, reset_time: '2027-01-02T03:04:00Z' }] }] } } })

type Agy = { version?: string; status?: number; usage?: { out?: string; err?: string; code: number } }

function agyAt(os: MemoryOs, path: string, says: Agy = {}): string[][] {
  const asked: string[][] = []
  os.programs.add(path, ({ args, stdout, stderr }) => {
    asked.push([...args])
    if (args[0] === '--version') return void stdout.write(`${says.version ?? '1.6.5'}\n`)
    if (args[0] === 'login') return says.status ?? 0
    stdout.write(says.usage?.out ?? USAGE)
    stderr.write(says.usage?.err ?? '')
    return says.usage?.code ?? 0
  })
  return asked
}

function machine(says?: Agy) {
  const os = memoryOs({ as: 'posix' })
  os.env.set('PATH', '/usr/local/bin')
  const asked = says ? agyAt(os, OWN, says) : []
  return { os, asked, profile: antigravityProfile({ os, dataDir: DATA }) }
}

const launched = (p: ReturnType<typeof machine>['profile']) => p.launch({ cwd: '/work' })

describe("finding the person's agy", () => {
  it('takes the one the official install puts in ~/.local/bin before one on PATH', () => {
    const { os } = machine()
    expect(findAgy(os)).toBeNull()
    agyAt(os, '/usr/local/bin/agy')
    expect(findAgy(os)).toEqual({ command: '/usr/local/bin/agy', args: [] })
    agyAt(os, OWN)
    expect(findAgy(os)).toEqual({ command: OWN, args: [] })
  })

  it('takes the one in the local application data on Windows', () => {
    const os = memoryOs({ as: 'windows' })
    os.env.set('PATH', '')
    os.env.set('LOCALAPPDATA', 'C:\\Users\\person\\AppData\\Local')
    agyAt(os, 'C:\\Users\\person\\AppData\\Local\\agy\\bin\\agy.exe')
    agyAt(os, 'C:\\Users\\person\\.local\\bin\\agy')
    expect(findAgy(os)?.command).toBe('C:\\Users\\person\\AppData\\Local\\agy\\bin\\agy.exe')
  })
})

describe('the Antigravity line', () => {
  it('says not installed, the version, and whether a sign-in is needed, as agy login --status answers', async () => {
    expect(await machine().profile.detect()).toMatchObject({ installed: false, detail: expect.stringMatching(/^Antigravity is not installed\. Run in a terminal:\ncurl -fsSL https:\/\/antigravity\.google\/cli\/install\.sh/), setup: { state: 'not_installed', install: 'terminal' } })
    expect(await machine({ version: 'Usage: agy <file>' }).profile.detect()).toMatchObject({ installed: false })
    const { profile, asked } = machine({ status: 0 })
    expect(await profile.detect()).toMatchObject({ installed: true, loggedIn: true, detail: 'agy 1.6.5', setup: { state: 'ready' } })
    expect(asked).toEqual([['--version'], ['login', '--status']])
    expect(await machine({ status: 1 }).profile.detect()).toMatchObject({ installed: true, loggedIn: false, detail: 'agy 1.6.5 · login required', setup: { state: 'signed_out', signIn: 'terminal' } })
  })

  it('says neither signed in nor signed out when agy could not tell, also when it was stopped after its time with the exit code of signed out', async () => {
    const unknown = { loggedIn: true, detail: 'agy 1.6.5', setup: { state: 'unknown' } }
    expect(await machine({ status: 2 }).profile.detect()).toMatchObject(unknown)
    const { os } = machine({})
    const run: typeof os.processes.run = async (command, args, options) =>
      args[0] === 'login' ? { code: 1, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), ended: 'timeout' } : os.processes.run(command, args, options)
    const slow = { ...os, processes: { ...os.processes, run } }
    expect(await antigravityProfile({ os: slow, dataDir: DATA }).detect()).toMatchObject(unknown)
  })

  it('takes the new version as soon as the person has updated agy in a terminal', async () => {
    const { os, profile } = machine({ version: '1.5.1' })
    expect(await profile.detect()).toMatchObject({ installed: false })
    agyAt(os, OWN)
    expect(await profile.detect()).toMatchObject({ installed: true, detail: 'agy 1.6.5' })
  })

  it('says the new version right after its own update', async () => {
    const { os, profile } = machine({ version: '1.6.2' })
    expect(await profile.installedVersion()).toBe('1.6.2')
    const ran: string[][] = []
    const run = async ({ command, args }: { command: string; args: readonly string[] }) => {
      ran.push([command, ...args])
      agyAt(os, OWN)
      return { code: 0, out: '', err: '' }
    }
    expect(await profile.update?.(run)).toBeNull()
    expect(ran).toEqual([[OWN, 'update']])
    expect(await profile.installedVersion()).toBe('1.6.5')
  })

  it('refuses a version before 1.6.2 in its line, at a start and for its limits, and takes 1.6.2', async () => {
    const said = 'Centralu needs Antigravity CLI 1.6.2 or newer. This is 1.5.1. Run agy update.'
    const { profile, asked } = machine({ version: '1.5.1' })
    expect(await profile.detect()).toMatchObject({ installed: false, detail: said })
    await expect(launched(profile)).rejects.toThrow(said)
    await expect(profile.listUsage?.()).rejects.toThrow(said)
    expect(new Set(asked.flat())).toEqual(new Set(['--version']))
    expect(await machine({ version: '1.6.2' }).profile.detect()).toMatchObject({ installed: true })
  })
})

describe("starting the person's agy", () => {
  it('adds nothing to its settings or its environment', async () => {
    expect(await launched(machine({}).profile)).toEqual({ command: OWN, args: ['acp', '--process-per-session'], env: {} })
    expect(await launched(machine().profile)).toBeNull()
  })

  it('shows it the conversations of the copy Centralu once installed while there are some, unless the person set the name', async () => {
    const { os, profile } = machine({})
    os.files.mkdirSync(OLD_HOME, { recursive: true })
    expect(oldConversations(DATA, os)).toEqual({})
    os.files.mkdirSync(`${OLD_HOME}/antigravity-acp/conversations`, { recursive: true })
    expect(await launched(profile)).toMatchObject({ env: { GEMINI_HOME: OLD_HOME } })
    os.env.set('GEMINI_HOME', '/own')
    expect((await launched(profile))?.env).toEqual({})
  })
})

describe('the programs Centralu once downloaded, which nothing starts any more', () => {
  it('go, and the conversations beside them stay to the last file', async () => {
    const { os } = machine()
    const folder = `${DATA}/tools/antigravity`
    for (const version of ['1.4.3', '1.5.2']) {
      os.files.mkdirSync(`${folder}/${version}`, { recursive: true })
      os.files.writeFileSync(`${folder}/${version}/agy_acp_server.par`, 'program')
    }
    os.files.mkdirSync(`${OLD_HOME}/antigravity-acp/conversations/1.5.2`, { recursive: true })
    os.files.writeFileSync(`${OLD_HOME}/antigravity-acp/conversations/1.5.2/a.json`, 'said')

    await removeOwnPrograms(DATA, os)
    expect(os.files.readdirSync(folder)).toEqual(['gemini-home'])
    expect(os.files.readFileSync(`${OLD_HOME}/antigravity-acp/conversations/1.5.2/a.json`, 'utf8')).toBe('said')
  })

  it('are none on a computer that never had them', async () => {
    await expect(removeOwnPrograms(DATA, machine().os)).resolves.toBeUndefined()
  })
})

describe("Antigravity's limits", () => {
  it('are what agy usage --json answers', async () => {
    const { profile, asked } = machine({})
    expect((await profile.listUsage?.())?.windows).toEqual([{ id: 'gemini-models:weekly', label: 'Weekly', percent: 20, resetsAt: '2027-01-02T03:04:00Z', scope: 'Gemini Models', primary: true }])
    expect(asked.at(-1)).toEqual(['usage', '--json'])
  })

  it('are refused as signed out when agy login --status says so', async () => {
    const usage = { out: '', err: 'Please sign in to view account usage.', code: 1 }
    await expect(machine({ usage, status: 1 }).profile.listUsage?.()).rejects.toMatchObject({ code: 'not_logged_in', message: expect.stringContaining('agy login') })
  })

  it("fail with agy's own words when it has none to tell", async () => {
    const err = "error: usage is not available with a Gemini API key; see the key's usage"
    await expect(machine({ usage: { out: '', err, code: 2 } }).profile.listUsage?.()).rejects.toThrow(err)
  })
})
