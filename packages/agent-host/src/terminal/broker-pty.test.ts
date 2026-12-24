import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PtyBroker, brokerPath, brokerPtyModule, openForPerson, parseBrokerEvent, personOpener } from './broker-pty.js'
import { PtySlot, type Pty, type PtyExit, type PtyModule } from './pty-slot.js'
import { onShellExit } from './shell-exit.mjs'
import { CommandRunner } from './commands.js'
import { commandShell, loadNodePty, TerminalService } from './terminal.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { commandInterpreter } from '../os.js'
import { cleanUp, plantTreeScript, settle, treePids } from '../dev-services/process-tree.test-helpers.js'
import { SLOW } from '../../../../tooling/test-timing.js'

const FAKE_BROKER = `
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
const killed = new Set()
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.op === 'spawn') {
    if (m.file === 'missing.exe') return send({ ev: 'error', id: m.id, message: 'File not found: missing.exe' })
    // The pid answers late, as a real spawn's: a kill may come first
    setTimeout(() => {
      send({ ev: 'spawned', id: m.id, pid: 4000 + m.id })
      send({ ev: 'data', id: m.id, data: 'started ' + m.file + ' ' + JSON.stringify(m.args) + ' in ' + m.cwd + ' ' + m.cols + 'x' + m.rows })
      if (killed.has(m.id)) send({ ev: 'exit', id: m.id, exitCode: 0, signal: 1 })
    }, 50)
  } else if (m.op === 'run') {
    send({ ev: 'spawned', id: m.id, pid: 5000 + m.id })
    if (m.command === 'end the broker') setTimeout(() => process.exit(3), 50)
  } else if (m.op === 'write') {
    if (m.data === 'end the broker') process.exit(3)
    // Lines that are no event: they are skipped, and the next one still arrives
    if (m.data === 'say junk') process.stdout.write('{"ev":"data","id":' + m.id + '}\\nnull\\n[1]\\n7\\n{"ev":"unheard of","id":1}\\nnot json\\n')
    send({ ev: 'data', id: m.id, data: 'got ' + m.data })
  } else if (m.op === 'resize') send({ ev: 'data', id: m.id, data: 'size ' + m.cols + 'x' + m.rows })
  else if (m.op === 'open') appendFileSync(new URL('./opened.txt', import.meta.url), m.url + '\\n')
  else if (m.op === 'kill') {
    killed.add(m.id)
    send({ ev: 'exit', id: m.id, exitCode: 0, signal: 1 })
  }
})
`

describe('parseBrokerEvent', () => {
  it('reads each event the broker speaks, and nothing else', () => {
    expect(parseBrokerEvent('{"ev":"ready"}')).toEqual({ ev: 'ready' })
    expect(parseBrokerEvent('{"ev":"spawned","id":2,"pid":99}')).toEqual({ ev: 'spawned', id: 2, pid: 99 })
    expect(parseBrokerEvent('{"ev":"error","id":2,"message":"no"}')).toEqual({ ev: 'error', id: 2, message: 'no' })
    expect(parseBrokerEvent('{"ev":"data","id":2,"data":"x"}')).toEqual({ ev: 'data', id: 2, data: 'x' })
    expect(parseBrokerEvent('{"ev":"exit","id":2,"exitCode":1,"signal":null}')).toEqual({ ev: 'exit', id: 2, exitCode: 1, signal: null, left: false })
    for (const junk of ['null', '[1]', '7', 'not json', '{}', '{"ev":"data","id":1}', '{"ev":"data","data":"x"}', '{"ev":"exit","id":1,"exitCode":"1","signal":null}', '{"ev":"other","id":1}']) {
      expect(parseBrokerEvent(junk)).toBeNull()
    }
  })
})

function follow(p: Pty) {
  const seen = { data: '', exit: null as PtyExit | null }
  p.onData((d) => (seen.data += d))
  p.onExit((e) => (seen.exit = e))
  return seen
}

describe('a pty through the broker', () => {
  let dir = ''
  let broker: PtyBroker | undefined
  afterEach(() => broker?.close())

  function fake(): PtyModule {
    dir = mkdtempSync(join(tmpdir(), 'cc-broker-'))
    writeFileSync(join(dir, 'broker.mjs'), FAKE_BROKER)
    broker = PtyBroker.start(join(dir, 'broker.mjs'))
    return brokerPtyModule(broker, () => {
      throw new Error('not the fallback')
    })
  }

  it('starts, writes, resizes and ends as node-pty does, its pid arriving once the broker has it', async () => {
    const p = fake().spawn('pwsh.exe', ['-NoLogo'], { cwd: 'C:\\work', cols: 90, rows: 20, env: { A: '1', B: undefined } })
    const seen = follow(p)
    expect(p.pid).toBeUndefined()
    await settle(() => seen.data, (d) => d.includes('started'), 5_000 * SLOW)
    expect(p.pid).toBe(4001)
    expect(seen.data).toBe('started pwsh.exe ["-NoLogo"] in C:\\work 90x20')
    p.write('ls\r')
    p.resize(120, 40)
    await settle(() => seen.data, (d) => d.includes('size'), 5_000 * SLOW)
    expect(seen.data).toContain('got ls\r')
    expect(seen.data).toContain('size 120x40')
    p.kill()
    expect(await settle(() => seen.exit, Boolean, 5_000 * SLOW)).toEqual({ exitCode: 0, signal: 1, left: false })
  })

  it('a program run past the host is given up when the broker ends, after its pid is known', async () => {
    fake()
    const pids: number[] = []
    const run = broker!.runPastHost({ launch: { command: 'end the broker', args: [] }, cwd: dir, env: {}, out: 'o', err: 'e', started: (pid) => pids.push(pid) })
    await expect(run).rejects.toThrow('the terminal service ended (3)')
    expect(pids).toEqual([5001])
  })

  it('lines that are no event are skipped, and the output after them still arrives', async () => {
    const p = fake().spawn('pwsh.exe', [], { cwd: 'C:\\', cols: 80, rows: 24, env: {} })
    const seen = follow(p)
    await settle(() => seen.data, (d) => d.includes('started'), 5_000 * SLOW)
    const before = seen.data
    p.write('say junk')
    p.write('after')
    await settle(() => seen.data, (d) => d.includes('got after'), 5_000 * SLOW)
    expect(seen.data).toBe(`${before}got say junkgot after`)
    expect(seen.exit).toBeNull()
  })

  it('a kill before the pid has come still ends it (a tab closed at once)', async () => {
    const p = fake().spawn('pwsh.exe', [], { cwd: 'C:\\', cols: 80, rows: 24, env: {} })
    const seen = follow(p)
    p.kill()
    expect(await settle(() => seen.exit, Boolean, 5_000 * SLOW)).toEqual({ exitCode: 0, signal: 1, left: false })
  })

  it('a start that fails says why in the output, then ends', async () => {
    const p = fake().spawn('missing.exe', [], { cwd: 'C:\\', cols: 80, rows: 24, env: {} })
    const seen = follow(p)
    expect(await settle(() => seen.exit, Boolean, 5_000 * SLOW)).toEqual({ exitCode: 1, left: false })
    expect(seen.data).toContain('Could not start: File not found: missing.exe')
  })

  it('a broker that ends ends its terminals with the reason, and the next one starts in the host', async () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-broker-'))
    writeFileSync(join(dir, 'broker.mjs'), FAKE_BROKER)
    broker = PtyBroker.start(join(dir, 'broker.mjs'))
    const inHost: string[] = []
    const ptys = brokerPtyModule(broker, () => ({
      spawn: (file) => {
        inHost.push(file)
        return { onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }
      },
    }))
    const p = ptys.spawn('pwsh.exe', [], { cwd: 'C:\\', cols: 80, rows: 24, env: {} })
    const seen = follow(p)
    await settle(() => seen.data, (d) => d.includes('started'), 5_000 * SLOW)
    p.write('end the broker')
    expect(await settle(() => seen.exit, Boolean, 5_000 * SLOW)).toEqual({ exitCode: 1, left: false })
    expect(seen.data).toContain('the terminal service ended (3)')
    expect(broker.alive).toBe(false)
    ptys.spawn('pwsh.exe', [], { cwd: 'C:\\', cols: 80, rows: 24, env: {} })
    expect(inHost).toEqual(['pwsh.exe'])
  })
})

describe('an address opened for the person through the broker', () => {
  let dir = ''
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = ''
  })

  it('sends an https address to the broker, refuses any other, and opens in the host once the broker is gone', async () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-broker-'))
    writeFileSync(join(dir, 'broker.mjs'), FAKE_BROKER)
    const broker = PtyBroker.start(join(dir, 'broker.mjs'))
    const inHost: string[] = []
    openForPerson(broker, 'https://accounts.google.com/o?a=1&b=2', (u) => inHost.push(u))
    expect(broker.openUrl('file:///etc/passwd')).toBe(false)
    expect(broker.openUrl('http://accounts.google.com/x')).toBe(false)
    const opened = join(dir, 'opened.txt')
    expect(await settle(() => (existsSync(opened) ? readFileSync(opened, 'utf8') : ''), (t) => t.length > 0, 5_000 * SLOW)).toBe('https://accounts.google.com/o?a=1&b=2\n')
    expect(inHost).toEqual([])
    broker.close()
    await settle(() => broker.alive, (alive) => !alive, 5_000 * SLOW)
    openForPerson(broker, 'https://accounts.google.com/again', (u) => inHost.push(u))
    expect(inHost).toEqual(['https://accounts.google.com/again'])
  })

  it.each([['is missing', 'no-such-program'], ['cannot be started', 'a\0b']])('the carrier writes why a program that %s did not start where its errors go', (_name, command) => {
    dir = mkdtempSync(join(tmpdir(), 'cc-broker-'))
    const [out, err] = [join(dir, 'x.out'), join(dir, 'x.err')]
    const spec = JSON.stringify({ command, args: [], out, err })
    expect(() => execFileSync(process.execPath, [brokerPath(), 'run', spec], { stdio: 'ignore' })).toThrow(expect.objectContaining({ status: 127 }))
    expect(readFileSync(err, 'utf8')).toMatch(/ENOENT|null bytes/)
  })

  it("the real broker's open starts rundll32 detached with the address whole, and only an https one", () => {
    const probe = `
      globalThis.__ccPtyBrokerImported = true
      const { handle } = await import(${JSON.stringify(pathToFileURL(brokerPath()).href)})
      const started = []
      const start = (command, args, opts) => {
        started.push({ command, args, detached: opts.detached, stdio: opts.stdio, shell: opts.shell ?? false })
        return { on() {}, unref() {} }
      }
      for (const url of ['https://accounts.google.com/o?a=1&b=2', 'http://accounts.google.com/x', 'file:///etc/passwd', 'ms-settings:', 42]) handle({ op: 'open', url }, start)
      process.stdout.write(JSON.stringify(started))
    `
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8' })
    expect(JSON.parse(out)).toEqual([{ command: 'rundll32', args: ['url.dll,FileProtocolHandler', 'https://accounts.google.com/o?a=1&b=2'], detached: true, stdio: 'ignore', shell: false }])
  })

  it('is what the host gives the adapters while the broker runs, and nothing without one (main.ts)', async () => {
    expect(personOpener(null)).toEqual({})
    dir = mkdtempSync(join(tmpdir(), 'cc-broker-'))
    writeFileSync(join(dir, 'broker.mjs'), FAKE_BROKER)
    const broker = PtyBroker.start(join(dir, 'broker.mjs'))
    try {
      personOpener(broker).openUrl?.('https://accounts.google.com/wired')
      const opened = join(dir, 'opened.txt')
      expect(await settle(() => (existsSync(opened) ? readFileSync(opened, 'utf8') : ''), (t) => t.length > 0, 5_000 * SLOW)).toBe('https://accounts.google.com/wired\n')
    } finally {
      broker.close()
    }
    const main = readFileSync(new URL('../main.ts', import.meta.url), 'utf8')
    expect(main).toContain('const adapters = createAdapters({ ...terminalModule.personOpener(),')
  })
})

describe.runIf(process.platform === 'win32')('a terminal through the real broker (Windows)', () => {
  it('runs input, output, resize, exit and close end to end', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-broker-term-')))
    const shellsIn = process.cwd()
    const broker = PtyBroker.start(brokerPath())
    let pids: number[] = []
    onTestFinished(async (test) => {
      broker.close()
      await cleanUp(pids, test)
    })
    const exits: (number | null)[] = []
    const svc = new TerminalService((e) => {
      if (e.exitCode !== undefined) exits.push(e.exitCode)
    }, brokerPtyModule(broker))
    const prompt = (h: string) => /PS .*>/.test(h)

    const t = svc.create(shellsIn, 100, 30)
    await settle(() => t.history(), prompt, 60_000 * SLOW)
    svc.input(t.id, 'Write-Output ("mark" + "er-" + $PID)\r')
    const marked = await settle(() => /marker-(\d+)/.exec(t.history()), Boolean, 30_000 * SLOW)
    const shell = Number(marked![1])
    pids.push(shell)
    const parent = execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${shell}").ParentProcessId`], { encoding: 'utf8', windowsHide: true }).trim()
    expect(Number(parent)).toBe(broker.pid)

    svc.resize(t.id, 77, 21)
    const widths: string[] = []
    for (let n = 1; n <= 20 && widths.at(-1) !== '77'; n++) {
      svc.input(t.id, `Write-Output ("width" + ${n} + "-" + [Console]::WindowWidth)\r`)
      const answer = new RegExp(`width${n}-(\\d+)`)
      widths.push((await settle(() => answer.exec(t.history()), Boolean, 30_000 * SLOW))![1]!)
    }
    expect(widths.at(-1)).toBe('77')

    svc.input(t.id, 'exit 7\r')
    await settle(() => exits, (e) => e.length > 0, 30_000 * SLOW)
    expect(exits, `the shell ${isAlive(shell) ? 'still runs' : 'has ended'}; its last output: ${JSON.stringify(t.history().slice(-300))}`).toEqual([7])

    const t2 = svc.create(shellsIn, 100, 30)
    await settle(() => t2.history(), prompt, 60_000 * SLOW)
    svc.input(t2.id, 'Write-Output ("mark" + "er2-" + $PID)\r')
    const shell2 = Number((await settle(() => /marker2-(\d+)/.exec(t2.history()), Boolean, 30_000 * SLOW))![1])
    pids.push(shell2)
    const pidFile = join(dir, 'pids')
    svc.input(t2.id, `& '${process.execPath}' '${plantTreeScript(dir)}' '${pidFile}' 2\r`)
    const tree = await settle(() => treePids(pidFile), (p) => p.length === 3, 30_000 * SLOW)
    pids = [...pids, ...tree]
    svc.close(t2.id)
    expect(await settle(() => [shell2, ...tree].filter(isAlive), (left) => left.length === 0, 15_000 * SLOW)).toEqual([])
  }, 180_000 * SLOW)
})

it.each([true, false])('reports the exit with its code once, and whether the console is still open (#3024): %s', async (left) => {
  const closed: ((e: { exitCode: number }) => void)[] = []
  const agent = { _useConpty: true, _$onProcessExit: (_code: number) => {} }
  const pty = { _agent: agent, onData() {}, onExit: (cb: (e: { exitCode: number }) => void) => void closed.push(cb), write() {}, resize() {}, kill() {} }
  const reported: unknown[] = []
  onShellExit(pty, (e) => reported.push(e))
  if (!left) for (const cb of closed) cb({ exitCode: undefined as never })
  agent._$onProcessExit(7)
  await settle(() => reported, (r) => r.length > 0, 5_000 * SLOW)
  expect(reported).toEqual([{ exitCode: 7, left }])
})

it.each(['stop', 'discard', 'kill'] as const)('closes the console at the exit when %s came while the shell ran', (end) => {
  const exits: ((e: { exitCode: number; left?: boolean }) => void)[] = []
  const pty = () => ({ onData() {}, onExit: (cb: (e: { exitCode: number }) => void) => void exits.push(cb), write() {}, resize() {}, kill: vi.fn() })
  const [first, second] = [pty(), pty()]
  const slot = new PtySlot('t', () => {})
  slot.wire(first)
  slot[end]()
  const before = first.kill.mock.calls.length
  const firstExits = exits.splice(0)
  if (end === 'discard') slot.wire(second)
  for (const cb of firstExits) cb({ exitCode: 1, left: true })
  expect(first.kill.mock.calls.length).toBe(before + 1)
  expect(second.kill).not.toHaveBeenCalled()
  expect(slot.alive).toBe(end === 'discard')
})

it.each([[true, 1], [false, 0], [undefined, 0]])('closes a console left open (%s) once, and no other', (left, times) => {
  let exit: (e: { exitCode: number; left?: boolean }) => void = () => {}
  const kill = vi.fn()
  const slot = new PtySlot('t', () => {})
  slot.wire({ onData() {}, onExit: (cb) => void (exit = cb), write() {}, resize() {}, kill })
  exit({ exitCode: 0, ...(left === undefined ? {} : { left }) })
  expect(slot.alive).toBe(false)
  expect(kill).not.toHaveBeenCalled()
  slot.stop()
  slot.discard()
  slot.kill()
  expect(kill).toHaveBeenCalledTimes(times)
})

const LINES = 30_000
const LINE = 'y'.repeat(98)
const PRINTS = `
const { existsSync, writeSync } = require('node:fs')
while (!existsSync(process.argv[2]));
for (let n = 0; n < ${LINES}; n += 100) writeSync(1, '${LINE}\\r\\n'.repeat(100))
`
const LEFT_BEHIND = `
const { writeFileSync } = require('node:fs')
let n = 0
setInterval(() => {
  process.stdout.write('.'.repeat(2000))
  writeFileSync(process.argv[2], process.pid + ' ' + ++n)
}, 20)
`

const brokered = (): PtyModule => {
  const broker = PtyBroker.start(brokerPath())
  onTestFinished(() => broker.close())
  return brokerPtyModule(broker)
}

it.runIf(process.platform === 'win32').each<[string, () => PtyModule]>([['the broker', brokered], ['the host', loadNodePty]])(
  'a shell started by %s ends with its whole output while a program it left keeps writing, and that program goes on (#3024)',
  async (_owner, ptys) => {
    const dir = tempRoot('cc-shell-exit-')
    const [prints, left, beats] = ['prints.cjs', 'left.cjs', 'beats'].map((f) => join(dir, f)) as [string, string, string]
    writeFileSync(prints, PRINTS)
    writeFileSync(left, LEFT_BEHIND)
    const beat = () => readFileSync(beats, 'utf8').split(' ').map(Number) as [number, number]
    let written = 0
    const exits: (number | null)[] = []
    const slot = new PtySlot('t', (e) => {
      written += (e.data?.split('y').length ?? 1) - 1
      if (e.exitCode !== undefined) exits.push(e.exitCode)
    })
    slot.start(ptys, () => ({ file: commandInterpreter(), args: `/d /s /c "start "" /b node "${left}" "${beats}" & node "${prints}" "${beats}" & exit 7"` }), { cols: 100, rows: 30, cwd: dir }, (_stage, message) => message)
    await settle(() => exits, (e) => e.length > 0, 30_000 * SLOW)
    const [child, atExit] = await settle(beat, ([, n]) => n > 0, 5_000 * SLOW)
    onTestFinished(async () => {
      if (isAlive(child)) process.kill(child)
      await settle(() => isAlive(child), (up) => !up, 5_000 * SLOW)
      await removeTree(dir)
    })
    expect(exits).toEqual([7])
    expect(written).toBe(LINES * LINE.length)
    const [, later] = await settle(beat, ([, n]) => n > atExit + 200, 30_000 * SLOW)
    expect(later).toBeGreaterThan(atExit + 200)
    expect(exits).toEqual([7])
  },
  120_000 * SLOW,
)

const LEFT_SILENT = `
require('node:fs').writeFileSync(process.argv[2], String(process.pid))
setInterval(() => {}, 1000)
`

type Leaves = { command: string; cwd: string; commands: CommandRunner; terminals: TerminalService; tab: () => string }

const ENDS: Record<string, ((l: Leaves) => unknown) | null> = {
  nothing: null,
  Stop: (l) => l.commands.stop(l.cwd, l.command),
  'the command run again': (l) => l.commands.run(l.cwd, l.command),
  'the command taken off the list': (l) => l.commands.stopDropped(l.cwd, new Set()),
  'the project closed, for its commands': (l) => l.commands.stopCwd(l.cwd),
  'the host ending, for its commands': (l) => l.commands.disposeAll(),
  'the tab restarted': (l) => l.terminals.restart(l.tab(), 100, 30),
  'the tab closed': (l) => l.terminals.close(l.tab()),
  'the project closed, for its tabs': (l) => l.terminals.closeCwd(l.cwd),
  'the host ending, for its tabs': (l) => l.terminals.disposeAll(),
}

it.runIf(process.platform === 'win32').each<[string, string, () => PtyModule]>([
  ['the broker', 'has ended', brokered],
  ['the broker', 'still runs', brokered],
  ['the host', 'has ended', loadNodePty],
  ['the host', 'still runs', loadNodePty],
])(
  'what a shell of %s left running goes on until any of the ways to end it, when the shell %s (#3024)',
  async (_owner, shell, load) => {
    const shellEnds = shell === 'has ended'
    const ptys = load()
    const seen = await Promise.all(
      Object.entries(ENDS).map(async ([way, end]) => {
        const cwd = tempRoot('cc-left-open-')
        const [chatty, silent] = ['chatty', 'silent'].map((n) => join(cwd, n)) as [string, string]
        writeFileSync(`${chatty}.cjs`, LEFT_BEHIND)
        writeFileSync(`${silent}.cjs`, LEFT_SILENT)
        const start = (name: string) => `if not exist "${name}" start "" /b node "${name}.cjs" "${name}"`
        writeFileSync(join(cwd, 'leave.cmd'), `@${start(chatty)}\r\n@${start(silent)}\r\n`)
        const command = `cmd /d /c .\\leave.cmd & echo left> starter-ended & ping -n ${shellEnds ? 3 : 90} 127.0.0.1 >nul & exit 7`
        const exits: (number | null)[] = []
        const sink = (e: { exitCode?: number | null }) => void (e.exitCode !== undefined && exits.push(e.exitCode))
        const commands = new CommandRunner(sink, ptys)
        const launch = commandShell(command)
        const terminals = new TerminalService(sink, { spawn: (_file, _args, opts) => ptys.spawn(launch.file, launch.args, opts) })
        const inTab = way.includes('tab')
        const tab = inTab ? terminals.create(cwd, 100, 30).id : ''
        if (!inTab) commands.run(cwd, command)
        await settle(() => (shellEnds ? exits.length > 0 : existsSync(join(cwd, 'starter-ended'))), Boolean, 60_000 * SLOW)
        const written = () => [chatty, silent].map((f) => (existsSync(f) ? Number(readFileSync(f, 'utf8').split(' ')[0]) : 0))
        const pids = await settle(written, (found) => found.every((pid) => pid > 0), 15_000 * SLOW)
        if (!pids.every((pid) => pid > 0)) throw new Error(`the programs to leave behind did not start (${way})`)
        onTestFinished(async (test) => {
          commands.disposeAll()
          terminals.disposeAll()
          await cleanUp(pids, test)
          await removeTree(cwd)
        })
        const atEnd = pids.filter(isAlive).length
        const exit = exits[0]
        await end?.({ command, cwd, commands, terminals, tab: () => tab })
        const after = await settle(() => pids.filter(isAlive).length, (n) => n === 0, end ? 15_000 * SLOW : 5_000)
        return [way, { exit, atEnd, after }]
      }),
    )
    expect(Object.fromEntries(seen)).toEqual(Object.fromEntries(Object.entries(ENDS).map(([way, end]) => [way, { exit: shellEnds ? 7 : undefined, atEnd: 2, after: end ? 0 : 2 }])))
  },
  180_000 * SLOW,
)

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
