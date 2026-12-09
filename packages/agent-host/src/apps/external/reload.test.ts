import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ExternalApps, resultText, type AppRef, type RuntimeTiming } from './runtime.js'
import { appTemplateDir } from './discovery.js'
import { scaffoldApp } from './app-template.test-helpers.js'
import { until } from './test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { SLOW } from '../../../../../tooling/test-timing.js'
import { useWarmProcessTable } from '../../os/process-table.test-helpers.js'

// The stops read the process table: one warm reader for the file, not a PowerShell per read on Windows
useWarmProcessTable()

/**
 * Reflecting changes (M4 C-4) — when the app folder changes, this restarts once, **when the building
 * session's turn ends.** A call in progress is never cut off. If there is no building session, or it
 * is idle, this waits for things to go quiet.
 *
 * This never waits on fs events (#153): the test calls the scan watching would trigger directly
 * (`refresh`). Judged by the pid the app process itself reports, and by the tool list the runtime
 * knows about.
 */

let root = ''
let dataRoot = ''
let projRoot = ''
let rt: ExternalApps

const ID = 'counter'
const ref: AppRef = { projectId: 'p1', appId: ID }
const SESSION = { kind: 'session' as const, sessionId: 's1' }

beforeEach(() => {
  root = tempRoot('cc-app-reload-')
  dataRoot = join(root, 'data')
  projRoot = join(root, 'proj')
  mkdirSync(dataRoot)
  mkdirSync(projRoot)
})

afterEach(async () => {
  await rt?.dispose()
  await removeTree(root)
})

function make(opts: { timing?: Partial<RuntimeTiming> } = {}) {
  rt = new ExternalApps({
    projects: () => [{ id: 'p1', path: projRoot, trusted: true }],
    dataRoot,
    reservedIds: [],
    timing: { idleMs: 60_000, graceMs: 1_000, backoffBaseMs: 20, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000, reloadQuietMs: 400, ...opts.timing },
  })
  rt.refresh()
  return rt
}

const gate = () => join(root, 'gate')
const serverFile = () => join(projRoot, '.centralu', 'apps', ID, 'server.mjs')

/** Expands the template app, adding two test tools (pid, hold) */
function plant(): void {
  const dir = join(projRoot, '.centralu', 'apps', ID)
  mkdirSync(dirname(dir), { recursive: true })
  scaffoldApp(appTemplateDir(), dir, { id: ID, name: 'Counter', description: 'counter' })
  addTools(`
  centralu.tool(server, 'pid', { description: 'The process id', annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: String(process.pid) }] }))
  centralu.tool(server, 'hold', { description: 'Waits for the gate file', annotations: { readOnlyHint: true } }, async () => {
    const { existsSync } = await import('node:fs')
    while (!existsSync(${JSON.stringify(gate())})) await new Promise((r) => setTimeout(r, 20))
    return { content: [{ type: 'text', text: 'held by ' + process.pid }] }
  })`)
}

/** What a building agent does — adds a tool to server.mjs */
function addTools(code: string): void {
  const f = serverFile()
  writeFileSync(f, readFileSync(f, 'utf8').replace('  return server\n})', `${code}\n  return server\n})`))
}
const addTool = (name: string) =>
  addTools(`  centralu.tool(server, ${JSON.stringify(name)}, { description: 'New', annotations: { readOnlyHint: true } }, async () => ({ content: [] }))`)

async function pid(): Promise<number> {
  const out = await rt.call(ref, 'pid', {}, SESSION)
  return Number(resultText(out.result!))
}
const known = () => rt.knownTools(ref)?.map((t) => t.name) ?? []
const status = () => rt.list().find((a) => a.appId === ID)?.status
const reloads = () => (readFileSync(join(dataRoot, 'app-logs', 'p1', `${ID}.log`), 'utf8').match(/reloading: /g) ?? []).length
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/*
 * What the runtime has scheduled or running to reflect a change (the reflector's quiet and turn-end timers, a reload in
 * progress). A test that says "nothing happens" waits until this is empty instead of for a stretch of the clock: a
 * wrongly scheduled reload shows here, and the assertion after it sees its result however slow the machine is (#845).
 */
type ReflectorState = { quietTimers: Map<string, unknown>; reloading: Map<string, unknown> }
const reflector = () => (rt as unknown as { reflector: ReflectorState }).reflector
const reflectPending = () => reflector().quietTimers.size + reflector().reloading.size
const reflectDone = () => until(reflectPending, (n) => n === 0, 10_000)

describe('restarts after going quiet', () => {
  /*
   * Judged by when the reload happened, from its own log line, rather than by asking the app at a moment chosen with
   * sleeps: that check had 150 ms to spare on each side (two 250 ms sleeps against 400 ms of quiet), and a loaded
   * machine either reloaded before the second change or had not yet answered by the time the quiet ran out (#845).
   */
  it('waits for things to go quiet after the last change — a continuing change resets the count', async () => {
    plant()
    const quietMs = 1_000 * SLOW
    make({ timing: { reloadQuietMs: quietMs } })
    await rt.tools(ref)
    const before = await pid()
    addTool('one')
    rt.refresh()
    await sleep(quietMs * 0.3) // a delay, shorter than the quiet: the second change comes later than the first
    addTool('two')
    const last = Date.now()
    rt.refresh() // resets the count — the quiet starts from here
    await until(known, (names) => names.includes('one') && names.includes('two'))
    expect(await pid()).not.toBe(before)
    expect(reloads()).toBe(1)
    const reloadedAt = Date.parse(/^(\S+) \[centralu\] reloading: /m.exec(readFileSync(join(dataRoot, 'app-logs', 'p1', `${ID}.log`), 'utf8'))![1]!)
    // Counted from the first change, it would have come 300 ms sooner. The few ms off are a timer that fires early and
    // the log's millisecond clock
    expect(reloadedAt - last).toBeGreaterThanOrEqual(quietMs - 5)
  })

  it('saving the file of an app that gave up after failing starts it again with the fix, but its own writes into its folder do not (#2487)', async () => {
    plant()
    make({ timing: { maxFailures: 1 } })
    await rt.tools(ref)
    const broken = readFileSync(serverFile(), 'utf8')
    // Fails at start and leaves a file in its own folder each time, as a program with a log there does
    addTools(`  process.getBuiltinModule('node:fs').appendFileSync(new URL('./crash.log', import.meta.url), 'start\\n')\n  throw new Error('half-written tool')`)
    rt.refresh()
    await until(status, (s) => s === 'failed')
    const starts = () => readFileSync(join(dirname(serverFile()), 'crash.log'), 'utf8').split('\n').length - 1
    const before = starts()
    rt.refresh()
    await reflectDone()
    expect(starts()).toBe(before)
    expect(status()).toBe('failed')
    // The person fixes the file in an editor and saves
    writeFileSync(serverFile(), broken)
    addTool('fixed')
    rt.refresh()
    await until(known, (names) => names.includes('fixed'))
    await reflectDone()
    expect(status()).toBe('running')
  })

  it('a writer that outlives an app that gave up starts it once, not again and again (#2487)', async () => {
    plant()
    make({ timing: { maxFailures: 1 } })
    await rt.tools(ref)
    addTools(`  process.getBuiltinModule('node:fs').appendFileSync(new URL('./start.log', import.meta.url), 'start\\n')\n  throw new Error('half-written tool')`)
    rt.refresh()
    await until(status, (s) => s === 'failed')
    const dir = dirname(serverFile())
    const starts = () => readFileSync(join(dir, 'start.log'), 'utf8').split('\n').length - 1
    const before = starts()
    // A process the app left behind, writing into its folder after it gave up, each time one more write: the first starts the
    // app again, the others do not
    let revived = 0
    for (let i = 0; i < 3; i++) {
      appendFileSync(join(dir, 'late.log'), 'x')
      rt.refresh()
      await reflectDone()
      await until(status, (s) => s === 'failed')
      if (i === 0) revived = starts()
    }
    expect(revived).toBeGreaterThan(before)
    expect(starts()).toBe(revived)
  })

  it('an app a save started that then gives up while running is started by the next save too (#2487)', async () => {
    plant()
    make({ timing: { maxFailures: 1 } })
    await rt.tools(ref)
    const good = readFileSync(serverFile(), 'utf8')
    const logStart = "process.getBuiltinModule('node:fs').appendFileSync(new URL('./start.log', import.meta.url), 'start\\n')"
    addTools(`  ${logStart}
  throw new Error('half-written tool')`)
    rt.refresh()
    await until(status, (s) => s === 'failed')
    // A save starts it, and it runs, then exits on its own and gives up again, with no change to a file
    writeFileSync(serverFile(), good)
    addTools(`  ${logStart}
  setTimeout(() => process.exit(3), 1_000)`)
    rt.refresh()
    await until(status, (s) => s === 'running')
    await until(status, (s) => s === 'failed', 10_000)
    await reflectDone()
    // The next save starts it again, with the fix
    writeFileSync(serverFile(), good)
    addTool('fixed')
    rt.refresh()
    await until(known, (names) => names.includes('fixed'))
    expect(status()).toBe('running')
  })

  it('never wakes a non-running app because of an edit', async () => {
    plant()
    make()
    await rt.tools(ref)
    await rt.restart(ref)
    addTool('added')
    rt.refresh()
    // The quiet timer runs out and finds the app not running (watching could also see this edit and reset it)
    await reflectDone()
    expect(status()).toBe('stopped')
  })
})

describe('a call in progress runs to completion even if the manifest changes', () => {
  it('a new call is received by the app under the new manifest, and the old process stops after finishing its call', async () => {
    plant()
    make()
    await rt.tools(ref)
    const before = await pid()
    const held = rt.call(ref, 'hold', {}, SESSION)
    await until(() => (rt as unknown as { calls: { openRuns: Map<string, unknown> } }).calls.openRuns.size, (n) => n === 1)
    const mf = join(projRoot, '.centralu', 'apps', ID, 'centralu.app.json')
    writeFileSync(mf, readFileSync(mf, 'utf8').replace('"description": "counter"', '"description": "counter, renamed"'))
    rt.refresh()
    expect(rt.list().find((a) => a.appId === ID)!.description).toBe('counter, renamed')
    // A new call goes to the new manifest's process, started after the change: had the old process been cut off, it
    // would have been by now. The held call is still waiting for the gate
    expect(await pid()).not.toBe(before)
    writeFileSync(gate(), '')
    const out = await held
    expect({ status: out.status, error: out.error }).toEqual({ status: 'ok', error: null })
    expect(resultText(out.result!)).toBe(`held by ${before}`)
    expect(await pid()).not.toBe(before)
    expect(existsSync(gate())).toBe(true)
  })
})

/**
 * A manifest change mid-turn (C-4) — measured: within a building session's turn (10:09:55-10:11:09),
 * the manifest changed at 10:10:45 and the app went down with "stopping: manifest changed", and the
 * screen went blank and reopened with the half-edited code. The manifest is treated the same as any
 * other file in the folder — once, at turn end.
 */
describe('the list\'s codeStamp — the fingerprint of the code currently running', () => {
  const stamp = () => rt.list().find((a) => a.appId === ID)?.codeStamp

  it('is absent before starting, unchanged when it starts again with the same code, and changes when it starts again with new code (an edit, a check)', async () => {
    plant()
    make()
    expect(stamp()).toBeUndefined()
    await rt.tools(ref)
    const first = stamp()
    expect(first).toMatch(/^[0-9a-f]{16}$/)

    // Died and came back on the next call — the same code
    const before = await pid()
    process.kill(before, 'SIGKILL')
    await until(status, (s) => s === 'crashed')
    expect(await pid()).not.toBe(before)
    expect(stamp()).toBe(first)
    // A person restarted it — still the same code
    await rt.restart(ref)
    await pid()
    expect(stamp()).toBe(first)

    // Starts again with new code once an edit goes quiet
    addTool('added')
    rt.refresh()
    await until(known, (names) => names.includes('added'))
    const second = stamp()
    expect(second).toMatch(/^[0-9a-f]{16}$/)
    expect(second).not.toBe(first)

    // A check starts with the current files at once, without waiting for the edit to go quiet
    addTool('checked')
    await rt.check(ref)
    expect(stamp()).not.toBe(second)
  })

  it('new code that fails to start never changes the fingerprint — it was never the code actually running', async () => {
    plant()
    make()
    await rt.tools(ref)
    const first = stamp()
    addTools(`  throw new Error('half-written tool')`)
    rt.refresh()
    await until(status, (s) => s === 'crashed')
    expect(stamp()).toBe(first)
  })
})
