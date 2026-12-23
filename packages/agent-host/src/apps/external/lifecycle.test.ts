import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ExternalApps, type RuntimeTiming } from './runtime.js'
import { SECRETS_FILE } from './secrets.js'
import { PROJECT_APPS, plantApp, until } from './test-helpers.js'
import { ownProcesses } from '../../process.test-helpers.js'
import { SLOW } from '../../../../../tooling/test-timing.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { useWarmProcessTable } from '../../os/process-table.test-helpers.js'

useWarmProcessTable()

const FIXTURE = fileURLToPath(new URL('./test-fixtures/app.mjs', import.meta.url))

let fixture = ''
let dataRoot = ''
let projRoot = ''
let appLogs = ''
let trusted = true
let rt: ExternalApps
let own = ownProcesses()
const alive = (pid: number) => own.alive(pid)

type Rec = { t: string; pid: number; at: number; cwd?: string; method?: string; grandchild?: number; env?: Record<string, string | null> }
const records = (id: string): Rec[] => {
  const f = join(appLogs, `${id}.jsonl`)
  if (!existsSync(f)) return []
  return readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Rec)
}
const starts = (id: string) => records(id).filter((r) => r.t === 'start')

const plant = (id: string, mode = 'normal', over: Record<string, unknown> = {}) =>
  plantApp(join(projRoot, ...PROJECT_APPS), id, {
    server: { command: process.execPath, args: [FIXTURE, '--log', join(appLogs, `${id}.jsonl`), '--mode', mode] },
    ...over,
  })

const ref = (appId: string) => ({ projectId: 'p1', appId })
const status = (id: string) => rt.list().find((a) => a.appId === id)?.status
const hostLog = (id: string) => {
  const f = join(dataRoot, 'app-logs', 'p1', `${id}.log`)
  return existsSync(f) ? readFileSync(f, 'utf8') : ''
}

const make = (timing: Partial<RuntimeTiming> = {}, env?: NodeJS.ProcessEnv) => {
  rt = new ExternalApps({
    projects: () => [{ id: 'p1', path: projRoot, trusted }],
    dataRoot,
    reservedIds: [],
    timing: { idleMs: 60_000, backoffBaseMs: 100, graceMs: 1_500, probeTimeoutMs: 10_000, connectTimeoutMs: 10_000, ...timing },
    ...(env ? { env } : {}),
  })
  rt.refresh()
  return rt
}

beforeEach(() => {
  own = ownProcesses()
  fixture = tempRoot('cc-apps-life-')
  dataRoot = join(fixture, 'data')
  projRoot = join(fixture, 'proj')
  appLogs = join(fixture, 'fixture-logs')
  for (const d of [dataRoot, projRoot, appLogs]) mkdirSync(d)
  trusted = true
})

afterEach(async () => {
  await rt?.dispose()
  await removeTree(fixture)
})

describe('starts only the first time it is needed', () => {
  it('zero processes even after scanning and checking the list — one starts when the tool list is asked for', async () => {
    plant('notes')
    plant('control')
    make()
    expect(status('notes')).toBe('stopped')
    await rt.tools(ref('control'))
    await until(() => starts('control').length, (n) => n === 1)
    expect(starts('notes')).toHaveLength(0)
    expect(hostLog('notes')).not.toContain('starting:')

    const tools = await rt.tools(ref('notes'))
    expect(tools.map((t) => t.name)).toEqual(['echo'])
    expect(starts('notes')).toHaveLength(1)
    expect(status('notes')).toBe('running')
  })

  it('five simultaneous needs start only one process — never even tries starting a second', async () => {
    plant('notes')
    make()
    await Promise.all([1, 2, 3, 4, 5].map(() => rt.tools(ref('notes'))))
    expect(starts('notes')).toHaveLength(1)
  })

  it('an app in an untrusted project never starts even when a request arrives', async () => {
    trusted = false
    plant('notes')
    make()
    await expect(rt.tools(ref('notes'))).rejects.toThrow(/project is not trusted/)
    expect(starts('notes')).toHaveLength(0)
    expect(status('notes')).toBe('untrusted')
  })

  it('turning off trust immediately stops a running app', async () => {
    plant('notes')
    make()
    await rt.tools(ref('notes'))
    const pid = starts('notes')[0]!.pid
    trusted = false
    rt.refresh()
    await until(() => alive(pid), (a) => a === false)
    expect(status('notes')).toBe('untrusted')
  })
})

describe('the spec generation is remembered per app', () => {
  it('only the first startup asks with server/discover — a later start after going idle connects directly with the remembered generation', async () => {
    plant('notes')
    make({ idleMs: 150 })
    await rt.tools(ref('notes'))
    const first = starts('notes')[0]!.pid
    await until(() => status('notes'), (s) => s === 'stopped')
    await rt.tools(ref('notes'))
    const second = starts('notes')[1]!.pid

    const methodsOf = (pid: number) => records('notes').filter((r) => r.t === 'method' && r.pid === pid).map((r) => r.method)
    expect(methodsOf(first)).toContain('server/discover')
    expect(methodsOf(second)).not.toContain('server/discover')
    expect(methodsOf(second)).toContain('tools/list')
    expect(hostLog('notes')).toMatch(/ready: pid \d+ era modern \(2026-07-28\) via cached verdict/)
  })

  const methodsOf = (pid: number) => records('notes').filter((r) => r.t === 'method' && r.pid === pid).map((r) => r.method)

  it('a check starts the app from the files on disk and probes the generation again', async () => {
    plant('notes')
    make()
    await rt.tools(ref('notes'))
    await rt.check(ref('notes'))
    const [first, second] = starts('notes')
    expect(second, 'the check restarted the add-on').toBeDefined()
    expect(methodsOf(first!.pid)).toContain('server/discover')
    expect(methodsOf(second!.pid)).toContain('server/discover')
  })
})

describe('an app being removed', () => {
  it('refuses a call while its folder moves — a policy refusal, not a failed call', async () => {
    plantApp(join(dataRoot, 'apps'), 'scratch', {
      server: { command: process.execPath, args: [FIXTURE, '--log', join(appLogs, 'scratch.jsonl'), '--mode', 'normal'] },
    })
    make()
    const user = { projectId: null, appId: 'scratch' }
    await rt.tools(user)
    const removal = rt.removeUserApp(user)
    const out = await rt.call(user, 'echo', { text: 'hi' }, { kind: 'view' })
    await removal
    expect(out).toMatchObject({ status: 'rejected', error: 'This add-on is being removed' })
  })

  it('reads as it was while its folder moves — an app stopped after repeated failures stays failed', async () => {
    plantApp(join(dataRoot, 'apps'), 'broken', {
      server: { command: process.execPath, args: [FIXTURE, '--log', join(appLogs, 'broken.jsonl'), '--mode', 'crash-on-start'] },
    })
    make({ maxFailures: 1 })
    const user = { projectId: null, appId: 'broken' }
    await expect(rt.tools(user)).rejects.toThrow()
    const listed = () => rt.list().find((a) => a.appId === 'broken')?.status
    expect(listed()).toBe('failed')
    const removal = rt.removeUserApp(user)
    expect(listed()).toBe('failed')
    await removal
    expect(listed()).toBeUndefined()
  })

  it('a running one is stopped before its folder moves to app-trash, since Windows will not move the folder a process works in', async () => {
    const dir = plantApp(join(dataRoot, 'apps'), 'scratch', {
      server: { command: process.execPath, args: [FIXTURE, '--log', join(appLogs, 'scratch.jsonl'), '--mode', 'ignore-eof'] },
    })
    make()
    const user = { projectId: null, appId: 'scratch' }
    await rt.tools(user)
    const [start] = starts('scratch')
    const grandchild = await until(() => records('scratch').find((r) => r.t === 'grandchild')?.grandchild ?? 0, (pid) => pid > 0)
    expect(start?.cwd).toBe(dir)

    await rt.removeUserApp(user)
    expect([start!.pid, grandchild].filter(alive)).toEqual([])
    expect(existsSync(dir)).toBe(false)
    expect(readdirSync(join(dataRoot, 'app-trash'))).toEqual([expect.stringMatching(/^scratch-\d+$/)])
  })
})

describe('crashing', () => {
  it('defers with exponential backoff, and stops holding the reason after three consecutive failures', async () => {
    plant('broken', 'crash-on-start')
    make({ backoffBaseMs: 400 })

    for (let i = 0; i < 3; i++) {
      const err = await rt.tools(ref('broken')).catch((e: Error) => e)
      expect(err).toBeInstanceOf(Error)
      expect((err as Error).message).toContain('fixture: cannot open the thing it needs')
      expect((err as Error).message).toContain('code 3')
    }
    const s = starts('broken')
    expect(s).toHaveLength(3)
    expect(s[1]!.at - s[0]!.at).toBeGreaterThanOrEqual(395)
    expect(s[2]!.at - s[1]!.at).toBeGreaterThanOrEqual(795)

    const info = rt.list().find((a) => a.appId === 'broken')!
    expect(info.status).toBe('failed')
    expect(info.error).toContain('fixture: cannot open the thing it needs')

    await expect(rt.tools(ref('broken'))).rejects.toThrow(/stopped after failing 3 times in a row/)
    expect(starts('broken')).toHaveLength(3)

    await rt.restart(ref('broken'))
    expect(status('broken')).toBe('stopped')
    await rt.tools(ref('broken')).catch(() => {})
    expect(starts('broken')).toHaveLength(4)
  })
})

describe('an idle app stops', () => {
  it('with no call in progress and no open screen, the process ends after idleMs', async () => {
    plant('notes')
    make({ idleMs: 200 })
    await rt.tools(ref('notes'))
    const pid = starts('notes')[0]!.pid
    expect(alive(pid)).toBe(true)
    await until(() => alive(pid), (a) => a === false)
    expect(status('notes')).toBe('stopped')
  })

  it('never stops while a screen is open — the count starts once the screen is closed', async () => {
    plant('notes')
    plant('control')
    make({ idleMs: 200 })
    const release = rt.retainView(ref('notes'))
    await rt.tools(ref('notes'))
    const pid = starts('notes')[0]!.pid
    await rt.tools(ref('control'))
    const controlPid = starts('control')[0]!.pid
    await until(() => alive(controlPid), (a) => a === false, 10_000)
    expect(status('notes')).toBe('running')
    expect(alive(pid)).toBe(true)
    release()
    await until(() => alive(pid), (a) => a === false)
  })
})

describe('the shutdown rule', () => {
  it('closing stdin and fd 3 together lets even an app holding fd 3 open end on its own within the grace period', async () => {
    plant('holder', 'hold-fd3')
    const graceMs = 4_000 * SLOW
    make({ graceMs })
    await rt.tools(ref('holder'))
    const pid = starts('holder')[0]!.pid

    const t0 = Date.now()
    await rt.restart(ref('holder'))
    expect(alive(pid)).toBe(false)
    expect(Date.now() - t0).toBeLessThan(graceMs)
    expect(hostLog('holder')).not.toContain('did not exit within')
  })

  it('an app that does not end even with its input closed has its descendants ended too after the grace period — no orphan is left behind', async () => {
    plant('stubborn', 'ignore-eof')
    make({ graceMs: 300 })
    await rt.tools(ref('stubborn'))
    const pid = starts('stubborn')[0]!.pid
    const grandchild = records('stubborn').find((r) => r.t === 'grandchild')!.grandchild!
    expect(alive(grandchild)).toBe(true)

    await rt.restart(ref('stubborn'))
    await until(() => [alive(pid), alive(grandchild)], ([a, b]) => !a && !b)
    expect(hostLog('stubborn')).toContain('did not exit within 300ms')
  })

  it('even a descendant left by an app that ended cleanly on its own is collected — its entire group is ended', async () => {
    plant('parent', 'grandchild')
    make()
    await rt.tools(ref('parent'))
    const pid = starts('parent')[0]!.pid
    const grandchild = records('parent').find((r) => r.t === 'grandchild')!.grandchild!

    await rt.restart(ref('parent'))
    expect(alive(pid)).toBe(false)
    expect(hostLog('parent')).not.toContain('did not exit within')
    await until(() => alive(grandchild), (a) => a === false)
  })

  it.skipIf(process.platform === 'win32')('a descendant that ignores SIGTERM, left by an app that ended on its own, is collected with SIGKILL after the grace period — no orphan is left behind', async () => {
    plant('parent', 'stubborn-grandchild')
    make({ graceMs: 3_000 * SLOW })
    await rt.tools(ref('parent'))
    const pid = starts('parent')[0]!.pid
    const grandchild = (await until(() => records('parent').find((r) => r.t === 'grandchild'), (r) => r !== undefined))!.grandchild!
    try {
      await rt.restart(ref('parent'))
      expect(alive(pid)).toBe(false)
      expect(hostLog('parent')).not.toContain('did not exit within')
      await until(() => records('parent').some((r) => r.t === 'sigterm-held' && r.pid === grandchild), (x) => x)
      expect(alive(grandchild)).toBe(true)
      await until(() => alive(grandchild), (a) => a === false)
    } finally {
      own.end([grandchild])
    }
  }, 35_000 * SLOW)

  it.runIf(process.platform === 'win32')('on Windows, a descendant started outside the app\'s job, left by an app that ended on its own, is ended — no orphan is left behind', async () => {
    plant('parent', 'detached-grandchild')
    make()
    await rt.tools(ref('parent'))
    const pid = starts('parent')[0]!.pid
    const grandchild = records('parent').find((r) => r.t === 'grandchild')!.grandchild!
    try {
      expect(alive(grandchild)).toBe(true)
      await rt.restart(ref('parent'))
      expect(alive(pid)).toBe(false)
      expect(hostLog('parent')).not.toContain('did not exit within')
      await until(() => alive(grandchild), (a) => a === false, 8_000)
      await until(() => hostLog('parent'), (log) => log.includes('process(es) it left running'), 2_000)
    } finally {
      own.end([grandchild])
    }
  }, 15_000 * SLOW)

  it.runIf(process.platform === 'win32')('on Windows, an app that does not end with its input closed is ended with a descendant started outside its job — no orphan is left behind', async () => {
    plant('stubborn', 'ignore-eof-detached')
    make({ graceMs: 300 })
    await rt.tools(ref('stubborn'))
    const pid = starts('stubborn')[0]!.pid
    const grandchild = records('stubborn').find((r) => r.t === 'grandchild')!.grandchild!
    try {
      expect(alive(grandchild)).toBe(true)
      await rt.restart(ref('stubborn'))
      await until(() => [alive(pid), alive(grandchild)], ([a, b]) => !a && !b, 8_000)
      expect(hostLog('stubborn')).toContain('did not exit within 300ms')
    } finally {
      own.end([grandchild])
    }
  }, 15_000 * SLOW)

  it('when the host exits (dispose), an old process still waiting to finish a call after its entry was replaced also stops', async () => {
    plant('keeper', 'attach')
    make()
    const first = rt.call(ref('keeper'), 'hold', {}, { kind: 'session', sessionId: 's1' })
    await until(() => records('keeper').some((r) => r.t === 'holding'), (x) => x)
    const pid = starts('keeper')[0]!.pid
    try {
      plant('keeper', 'attach', { description: 'a changed description' })
      rt.refresh()
      expect(alive(pid)).toBe(true)
      await rt.dispose()
      await until(() => alive(pid), (a) => a === false)
      expect((await first).status).not.toBe('ok')
    } finally {
      own.end([pid], { group: true })
    }
  }, 35_000 * SLOW)

  it.runIf(process.platform === 'win32')("dispose with awaitTree resolves only once an app's leftovers outside its job have ended", async () => {
    plant('parent', 'detached-grandchild')
    make()
    await rt.tools(ref('parent'))
    const pid = starts('parent')[0]!.pid
    const grandchild = records('parent').find((r) => r.t === 'grandchild')!.grandchild!
    try {
      expect(alive(grandchild)).toBe(true)
      await rt.dispose({ awaitTree: true })
      expect([alive(pid), alive(grandchild)]).toEqual([false, false])
    } finally {
      own.end([grandchild])
    }
  }, 15_000 * SLOW)

  it('when the host exits (dispose), every running app stops', async () => {
    plant('a1')
    plant('a2', 'ignore-eof')
    make()
    await Promise.all([rt.tools(ref('a1')), rt.tools(ref('a2'))])
    const pids = [starts('a1')[0]!.pid, starts('a2')[0]!.pid]
    await rt.dispose()
    await until(() => pids.map(alive), (xs) => xs.every((x) => !x))
  })
})

describe('what an app receives', () => {
  it('receives its data folder (created for it) and only its declared secrets, never the host\'s own variables', async () => {
    plant('notes', 'normal', { secrets: ['FIXTURE_SECRET'] })
    make({}, { ...process.env, CC_HOST_TOKEN: 'host-ws-token', CC_DATA_DIR: '/somewhere', CENTRALU_MANAGED: '1', CENTRALU_HOST_ENTRY: '/launcher/host.mjs' })
    rt.setSecret(ref('notes'), 'FIXTURE_SECRET', 's3cret-value')
    rt.setSecret(ref('notes'), 'UNDECLARED_SECRET', 'not-for-this-app')
    await rt.tools(ref('notes'))

    const env = starts('notes')[0]!.env!
    const dataDir = join(dataRoot, 'app-data', 'p1', 'notes')
    expect(env).toMatchObject({
      CENTRALU_ADDON_ID: 'notes',
      CENTRALU_ADDON_DATA: dataDir,
      CENTRALU_APP_ID: 'notes',
      CENTRALU_APP_DATA: dataDir,
      FIXTURE_SECRET: 's3cret-value',
      UNDECLARED_SECRET: null,
      CC_HOST_TOKEN: null,
      CC_DATA_DIR: null,
      CENTRALU_MANAGED: null,
      CENTRALU_HOST_ENTRY: null,
    })
    expect(statSync(dataDir).isDirectory()).toBe(true)
    if (process.platform !== 'win32') expect(statSync(join(dataRoot, SECRETS_FILE)).mode & 0o777).toBe(0o600)
  })

  it('keeps SystemRoot in its environment, without which Node does not start on Windows', async () => {
    plant('notes')
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    make({}, { ...process.env, SystemRoot: systemRoot })
    await rt.tools(ref('notes'))
    expect(starts('notes')[0]?.env).toMatchObject({ SystemRoot: systemRoot })
  })

  it('stderr goes to the app\'s own log, with secret values masked by name', async () => {
    plant('leaky', 'secret-to-stderr', { secrets: ['FIXTURE_SECRET'] })
    make()
    rt.setSecret(ref('leaky'), 'FIXTURE_SECRET', 's3cret-value')
    await rt.tools(ref('leaky'))
    await until(() => hostLog('leaky'), (l) => l.includes('about to use token='))
    expect(hostLog('leaky')).toContain('about to use token=[redacted:FIXTURE_SECRET]')
    expect(hostLog('leaky')).not.toContain('s3cret-value')
  })

  it('an app\'s own log rolls one generation at the size cap', async () => {
    plant('noisy', 'flood-stderr')
    make({ logMaxBytes: 4_096 })
    await rt.tools(ref('noisy'))
    const log = join(dataRoot, 'app-logs', 'p1', 'noisy.log')
    await until(() => existsSync(`${log}.1`), (x) => x)
    expect(statSync(log).size).toBeLessThanOrEqual(4_096 + 200)
  })
})

describe('the naming rule is enforced at the point the tool list is read', () => {
  it('a tool with `__` in its name is dropped from the list, and the reason is recorded as a warning', async () => {
    plant('sneaky', 'bad-tool-name')
    make()
    expect((await rt.tools(ref('sneaky'))).map((t) => t.name)).toEqual(['echo'])
    expect(rt.list().find((a) => a.appId === 'sneaky')!.warnings.join('\n')).toContain('sneaky__tool')
  })
})
