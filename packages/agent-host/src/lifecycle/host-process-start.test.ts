import { randomUUID } from 'node:crypto'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { SHOWS_HOST_REQUESTS } from '@cc/protocol'
import { OWNERSHIP_FILE, acquireInstanceLock } from '../dev-services/instance-lock.js'
import { Store } from '../dev-services/store.js'
import { PROBE_TIMEOUT_MS } from '../env-path.js'
import { LAUNCH_VARIABLES } from './launch-env.js'
import { OWNER_MARK, ownerMarkFor } from '../terminal/terminal.test-helpers.js'
import { eventually, SLOW } from '../../../../tooling/test-timing.js'
import { alive, pidIn } from '../process.test-helpers.js'
import { refusedHost, posix, setup, startHost, settle, fakeCliOnPath, rpc, hello, endHosts, exitsSoon, startDocumentedProgram } from './host-process.test-helpers.js'

const waitingShells: (() => void)[] = []
afterEach(() => {
  for (const letItAnswer of waitingShells.splice(0)) letItAnswer()
  return endHosts()
})

describe('the host process, started for real', () => {
  const token = 'token-handed-on-stdin-0123456789'
  it.skipIf(!posix)("the first child the host spawns sees none of the launcher's variables, the token least of all", async () => {
    const s = setup()
    const host = startHost(s, [], {
      CC_HOST_TOKEN: 'launcher-token-not-for-children',
      CC_HOST_SOURCE: 'content',
      CC_SERVE: '1',
      CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/parent-inbox.sock',
      CLAUDE_CODE_MESSAGING_TOKEN: 'parent-inbox-secret',
      MallocSpaceEfficient: '1',
    })
    await host.ready
    await eventually(() => s.log().includes('PATH augmented (login shell)'), 30_000)
    const probe = s.probeEnv()
    const names = probe.split('\n').map((line) => line.split('=')[0])
    expect(names.filter((n) => (LAUNCH_VARIABLES as readonly string[]).includes(n!))).toEqual([])
    expect(names).not.toContain('MallocSpaceEfficient')
    expect(names.filter((n) => n!.startsWith('CLAUDE_CODE_MESSAGING_'))).toEqual([])
    expect(probe.includes('launcher-token-not-for-children')).toBe(false)
    expect(probe.includes('parent-inbox-secret')).toBe(false)
    expect(probe.split('\n')).toContain(`${OWNER_MARK}=${ownerMarkFor(s.db)}`)
    host.p.kill('SIGTERM')
    expect(await host.exited).toBe(0)
  }, 60_000 * SLOW)

  it('takes the token from the first line on stdin, and stdin still watches the parent after it (#538)', async () => {
    const s = setup()
    const token = 'token-handed-on-stdin-0123456789'
    const host = startHost(s, ['--watch-parent'], { CC_HOST_TOKEN_ON_STDIN: '1' })
    host.p.stdin.write(`${JSON.stringify({ token })}\n`)
    const port = await host.ready
    expect(await hello(port, token)).toBe('hello_ok')
    expect(Array.isArray(await rpc(port, token, 'projects.list', {}))).toBe(true)
    expect(await hello(port, 'some-other-token')).toBe('closed 4001')
    host.p.stdin.end()
    expect(await host.exited).toBe(0)
  }, 60_000 * SLOW)

  it.runIf(!posix)('Windows: asks which rights it runs with once its programs end with it, and before it builds its services (#3188)', async () => {
    const s = setup()
    const asked = join(s.dir, 'asked')
    mkdirSync(join(s.dir, 'themes'))
    writeFileSync(join(s.dir, 'themes', 'mine.json'), '{"name":"Mine","base":"dark"}')
    const noted = `import cp from 'node:child_process'; import { appendFileSync, existsSync, readFileSync } from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; const { spawn } = cp; cp.spawn = (...a) => { if (a[0].endsWith('whoami.exe')) appendFileSync(${JSON.stringify(asked)}, JSON.stringify({ inItsJob: readFileSync(${JSON.stringify(join(s.dir, 'host.log'))}, 'utf8').includes('work processes end with this host'), services: existsSync(${JSON.stringify(join(s.dir, 'pages'))}) }) + '\\n'); return spawn(...a) }; syncBuiltinESMExports()`
    const host = startHost(s, ['--watch-parent'], {}, ['--import', `data:text/javascript,${encodeURIComponent(noted)}`])
    await host.ready
    expect(existsSync(join(s.dir, 'pages', 'mine.html'))).toBe(true)
    expect(readFileSync(asked, 'utf8')).toBe('{"inItsJob":true,"services":false}\n')
    host.p.stdin.end()
    expect(await host.exited).toBe(0)
  }, 60_000 * SLOW)

  const once = (stream: 'stdout' | 'stderr', said: string, then: string) => [
    '--import',
    `data:text/javascript,${encodeURIComponent(`const out = process.${stream}; const write = out.write; let seen = false; out.write = function (text, ...rest) { if (!seen && String(text).includes(${JSON.stringify(said)})) { seen = true; process.nextTick(() => { ${then} }) } return write.call(this, text, ...rest) }`)}`,
  ]
  const afterTheBanner = (then: string) => once('stderr', '[agent-host] started', then)
  const THROW = "throw new TypeError('x is undefined')"

  const damageTable = (path: string, table: string) => {
    new Store(path).close()
    const db = new Database(path, { readonly: true })
    const { rootpage } = db.prepare('SELECT rootpage FROM sqlite_master WHERE name = ?').get(table) as { rootpage: number }
    const size = db.pragma('page_size', { simple: true }) as number
    db.close()
    const file = openSync(path, 'r+')
    writeSync(file, Buffer.alloc(size, 0xff), 0, size, (rootpage - 1) * size)
    closeSync(file)
  }

  it.each<[string, (s: ReturnType<typeof setup>) => { why: string; args?: string[]; extra?: Record<string, string>; preload?: string[]; input?: string }, 'no log' | 'reason' | 'stack']>([
    ['a token line that is not one', () => ({ why: 'the token line on stdin is not JSON', extra: { CC_HOST_TOKEN_ON_STDIN: '1' }, input: 'not json\n' }), 'no log'],
    ['a damaged store', (s) => {
      writeFileSync(s.db, 'this is not a database, and it is longer than a SQLite header'.repeat(4))
      return { why: `Could not use ${s.db}: file is not a database` }
    }, 'stack'],
    ['a store damaged in a table it reads after opening', (s) => {
      damageTable(s.db, 'linked_machines')
      return { why: `Could not use ${s.db}: database disk image is malformed` }
    }, 'stack'],
    ['an ownership file it cannot open', (s) => {
      mkdirSync(join(s.dir, OWNERSHIP_FILE))
      return { why: `Could not use ${join(s.dir, OWNERSHIP_FILE)}: unable to open database file` }
    }, 'stack'],
    ['two rejections nobody handles, the first of them', () => ({ why: 'first', preload: afterTheBanner("Promise.reject(new Error('first')); Promise.reject(new Error('second'))") }), 'stack'],
    ['a port it cannot listen on', () => ({ why: 'options.port should be >= 0 and < 65536. Received type number (99999).', args: ['--port', '99999'] }), 'reason'],
  ])('a start ended by %s says why once on stdout, without a stack, and in host.log once that is open (#3517)', (_ended, make, inLog) => {
    const s = setup()
    const { why, args = [], extra, preload, input } = make(s)
    const r = refusedHost(s, ['--db', s.db, '--port', '0', ...args], extra, { preload, input })
    expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 1, stdout: `${why}\n` })
    expect(r.stderr).toContain(`[agent-host] ${why}\n`)
    expect(s.log().split(`[agent-host] ${why}\n`)).toHaveLength(inLog === 'no log' ? 1 : 2)
    expect(/\[agent-host\] failed to start: \w*Error: .*\n.* {4}at /.test(s.log())).toBe(inLog === 'stack')
  }, 60_000 * SLOW)

  it('an uncaught error ends the start with its reason until the host is ready, and from then on is recorded and shuts the host down as a failure, its reason on stdout (#3517, #3528)', async () => {
    const starting = setup()
    const r = refusedHost(starting, ['--db', starting.db, '--port', '0'], {}, { preload: afterTheBanner(THROW) })
    expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 1, stdout: 'x is undefined\n' })
    expect(starting.log()).toContain('[agent-host] failed to start: TypeError: x is undefined')
    expect(existsSync(join(starting.dir, 'host-errors.log'))).toBe(false)

    const s = setup()
    const host = startHost(s, [], {}, once('stdout', '"ready":true', THROW))
    let said = ''
    host.p.stdout.on('data', (d: Buffer) => (said += String(d)))
    await host.ready
    expect(await host.exited).toBe(1)
    await eventually(() => said.endsWith('}\nx is undefined\n'))
    expect(readFileSync(join(s.dir, 'host-errors.log'), 'utf8')).toContain('Uncaught exception: TypeError: x is undefined')
    expect(s.log()).toContain('[agent-host] shutting down')
    expect(s.log()).not.toContain('failed to start')
  }, 60_000 * SLOW)

  it.runIf(!posix)("Windows: an agent CLI the host runs, from an npm .cmd shim, sees none of the launcher's variables", async () => {
    const s = setup()
    const token = 'launcher-token-not-for-children'
    const bin = fakeCliOnPath(s.dir, 'claude')
    const host = startHost(s, ['--watch-parent'], {
      PATH: `${bin};${process.env.PATH}`,
      CC_HOST_TOKEN: token,
      CC_HOST_SOURCE: 'content',
      CC_SERVE: '1',
      CLAUDE_CODE_MESSAGING_SOCKET: '\\\\.\\pipe\\LOCAL\\parent-inbox',
      CLAUDE_CODE_MESSAGING_TOKEN: 'parent-inbox-secret',
      MallocSpaceEfficient: '1',
    })
    const port = await host.ready
    const detected = (await rpc(port, token, 'agents.detect', {})) as { name: string; installed: boolean }[]
    expect(detected.find((t) => t.name === 'claude')?.installed).toBe(true)
    const runs = readdirSync(join(s.dir, 'cli-runs'))
    expect(runs.length).toBeGreaterThan(0)
    for (const run of runs) {
      const seen = JSON.parse(readFileSync(join(s.dir, 'cli-runs', run), 'utf8')) as { env: Record<string, string> }
      expect(Object.keys(seen.env).filter((n) => LAUNCH_VARIABLES.some((v) => v.toUpperCase() === n.toUpperCase()))).toEqual([])
      expect(Object.keys(seen.env).map((n) => n.toUpperCase())).not.toContain('MALLOCSPACEEFFICIENT')
      expect(Object.values(seen.env).some((v) => v.includes(token))).toBe(false)
      expect(Object.keys(seen.env).filter((n) => n.toUpperCase().startsWith('CLAUDE_CODE_MESSAGING_'))).toEqual([])
      expect(Object.values(seen.env).some((v) => v.includes('parent-inbox-secret'))).toBe(false)
      expect(seen.env[OWNER_MARK]).toBe(ownerMarkFor(s.db))
    }
    host.p.stdin.end()
    expect(await host.exited).toBe(0)
  }, 60_000 * SLOW)

  async function sweptLog(s: ReturnType<typeof setup>, db: string, worktrees: string, extra: Record<string, string> = {}) {
    const project = randomUUID()
    mkdirSync(join(worktrees, project, randomUUID()), { recursive: true })
    const partWay = join(worktrees, 'places', `.gone-${randomUUID()}`)
    mkdirSync(partWay, { recursive: true })
    const host = startHost({ ...s, db }, ['--watch-parent'], extra)
    await host.ready
    const file = join(dirname(db), 'host.log')
    const log = () => (existsSync(file) ? readFileSync(file, 'utf8') : '')
    const said = `kept 1 folder(s) in ${join(worktrees, project)} that no session owns`
    await eventually(() => log().includes(said) && !existsSync(partWay), 30_000)
    host.p.stdin?.end()
    expect(await host.exited).toBe(0)
    expect(log()).toContain(said)
  }

  it('a --db outside the data folder leaves the worktree root in the data folder', async () => {
    const s = setup()
    const elsewhere = join(s.dir, 'elsewhere')
    mkdirSync(elsewhere)
    await sweptLog(s, join(elsewhere, 'store.db'), join(s.dir, 'worktrees'))
    expect(existsSync(join(elsewhere, 'worktrees'))).toBe(false)
  }, 60_000 * SLOW)

  it('a --db without CC_DATA_DIR keeps the worktree root beside its store, not in the home folder, and leaves its modes', async () => {
    const s = setup()
    const home = join(s.dir, 'home')
    const data = join(s.dir, 'elsewhere')
    mkdirSync(data, { mode: 0o755 })
    chmodSync(data, 0o755)
    await sweptLog(s, join(data, 'store.db'), join(data, 'worktrees'), { CC_DATA_DIR: '', CC_DEV: '', HOME: home, USERPROFILE: home })
    expect(existsSync(join(home, '.centralu'))).toBe(false)
    if (posix) expect(statSync(data).mode & 0o777).toBe(0o755)
  }, 60_000 * SLOW)

  it.skipIf(!posix)('a --db without CC_DATA_DIR naming a store in the default data folder makes that folder private', async () => {
    const s = setup()
    const home = join(s.dir, 'home')
    const data = join(home, '.centralu')
    mkdirSync(data, { recursive: true, mode: 0o755 })
    chmodSync(data, 0o755)
    const host = startHost({ ...s, db: join(data, '.', 'store.db') }, ['--watch-parent'], { CC_DATA_DIR: '', CC_DEV: '', HOME: home })
    await host.ready
    host.p.stdin?.end()
    expect(await host.exited).toBe(0)
    expect(statSync(data).mode & 0o777).toBe(0o700)
  }, 60_000 * SLOW)

  it.each([[['--memory']], [['--db', ':memory:']]])('a host in memory (%j) without CC_DATA_DIR keeps its data in a folder of its own, removed when it exits', async (args) => {
    const s = setup()
    const home = join(s.dir, 'home')
    const host = startHost(s, [...args, '--watch-parent'], { CC_DATA_DIR: '', CC_DEV: '', HOME: home, USERPROFILE: home })
    let said = ''
    host.p.stderr.on('data', (d: Buffer) => (said += String(d)))
    await host.ready
    const dir = /the data folder is (.+) until the host exits/.exec(said)?.[1]
    expect(dir).toBeDefined()
    expect(existsSync(dir!)).toBe(true)
    host.p.stdin?.end()
    expect(await host.exited).toBe(0)
    expect(existsSync(dir!)).toBe(false)
    expect(existsSync(join(home, '.centralu'))).toBe(false)
  }, 60_000 * SLOW)

  it('refuses a --db that names no file, saying why, before it touches anything', () => {
    const s = setup()
    const home = join(s.dir, 'home')
    const r = refusedHost(s, ['--port', '0', '--db', ''], { CC_DATA_DIR: '', CC_DEV: '', HOME: home, USERPROFILE: home })
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('--db names no file')
    expect(existsSync(home)).toBe(false)
  }, 60_000 * SLOW)

  it('the log is on before the lock: a refused start says why in host.log, after the banner, and under the keeper not on stderr too (#3513)', () => {
    for (const [keeper, onStderr] of [['', true], ['1', false]] as const) {
      const s = setup()
      const owner = acquireInstanceLock(s.db)
      expect(owner.ok).toBe(true)
      try {
        const r = refusedHost(s, ['--db', s.db, '--port', '0'], { CC_KEEPER: keeper })
        expect(r.status).toBe(1)
        for (const said of ['[agent-host] started', 'Another Centralu is already using this data']) expect(r.stderr.includes(said), `${keeper} ${said}`).toBe(onStderr)
        expect(r.stdout).toContain('Another Centralu is already using this data')
        const log = s.log()
        const banner = log.indexOf('[agent-host] started')
        expect(banner).toBeGreaterThanOrEqual(0)
        expect(log.indexOf('Another Centralu is already using this data')).toBeGreaterThan(banner)
      } finally {
        if (owner.ok) owner.release()
      }
    }
  }, 60_000 * SLOW)

  it('the PATH its launcher hands over is the one it uses, and no login shell runs for it (#3188)', async () => {
    const s = setup()
    const host = startHost(s, ['--watch-parent'], { CC_SHELL_PATH: s.appData })
    await host.ready
    await eventually(() => s.log().includes('PATH augmented (login shell)'), 30_000)
    host.p.stdin.end()
    expect(await host.exited).toBe(0)
    expect(existsSync(join(s.dir, 'probe-env'))).toBe(false)
  }, 60_000 * SLOW)

  it('tells the window which Node the login shell finds, its own on Windows, and no one else (#3188)', async () => {
    const own = { path: realpathSync.native(process.execPath), version: process.version }
    for (const [startedBy, told] of [['app', [{ node: posix ? null : own }]], ['', []]] as const) {
      const s = setup()
      const host = startHost(s, ['--watch-parent'], { CC_STARTED_BY: startedBy })
      let said = ''
      host.p.stdout.on('data', (d: Buffer) => (said += String(d)))
      const nodes = () => said.split('\n').filter((l) => l.startsWith('{"node"')).map((l) => JSON.parse(l) as unknown)
      await host.ready
      await eventually(() => s.log().includes('PATH augmented') && nodes().length >= told.length, 30_000)
      host.p.stdin.end()
      expect(await host.exited).toBe(0)
      expect(nodes()).toEqual(told)
    }
  }, 120_000 * SLOW)

  const WITHOUT_THE_SHELL_LIMIT = `globalThis.setTimeout = new Proxy(setTimeout, { apply: (t, self, [f, ms, ...rest]) => Reflect.apply(t, self, [f, ms === ${PROBE_TIMEOUT_MS} ? 600_000 : ms, ...rest]) })`

  async function hostWhoseShellWaits() {
    const s = setup()
    mkdirSync(join(s.dir, 'worktrees', 'p-gone', randomUUID()), { recursive: true })
    const cleaning = () => s.log().includes('[worktree] kept 1 folder(s)')
    const pidFile = join(s.dir, 'shell-pid')
    const go = join(s.dir, 'shell-may-answer')
    writeFileSync(s.shell, `#!/bin/sh\necho $$ > "${pidFile}"\ni=0\nwhile [ $i -lt 1200 ] && [ ! -e "${go}" ]; do sleep 0.1; i=$((i+1)); done\necho "__CC_PATH__:${s.appData}"\n`)
    const letItAnswer = () => writeFileSync(go, '')
    waitingShells.push(letItAnswer)
    const host = startHost(s, [], { CC_HOST_TOKEN: token }, ['--import', `data:text/javascript,${encodeURIComponent(WITHOUT_THE_SHELL_LIMIT)}`])
    return { s, host, cleaning, port: await host.ready, shell: await pidIn(pidFile, 30_000), letItAnswer }
  }

  it.skipIf(!posix)('is ready while its login shell has not answered: the lists come at once, what runs git and the clean-up wait for the PATH (#3188)', async () => {
    const { host, cleaning, port, shell, letItAnswer } = await hostWhoseShellWaits()
    let withGit = false
    const waiting = rpc(port, token, 'projects.list', {}).then(() => (withGit = true))
    expect(await rpc(port, token, 'projects.list', { withoutGit: true })).toEqual([])
    expect(await rpc(port, token, 'sessions.list', {})).toEqual([])
    expect({ asked: alive(shell), withGit, cleaning: cleaning() }).toEqual({ asked: true, withGit: false, cleaning: false })
    letItAnswer()
    await waiting
    await eventually(cleaning, 30_000)
    host.p.kill('SIGTERM')
    expect(await host.exited).toBe(0)
  }, 60_000 * SLOW)

  it.skipIf(!posix)('takes the login shell it is still asking with it when it is stopped (#3188)', async () => {
    const { host, shell } = await hostWhoseShellWaits()
    expect(alive(shell)).toBe(true)
    host.p.kill('SIGTERM')
    expect(await host.exited).toBe(0)
    await eventually(() => !alive(shell))
  }, 60_000 * SLOW)

  it.skipIf(!posix)('ends, for its launcher to start it again, when what waited for the PATH cannot start (#3188)', async () => {
    const { s, host, letItAnswer } = await hostWhoseShellWaits()
    const db = new Database(s.db)
    db.exec('ALTER TABLE projects RENAME TO projects_gone')
    db.close()
    letItAnswer()
    expect(await exitsSoon(host)).toBe(1)
    expect(s.log()).toContain(`[agent-host] Could not use ${s.db}: no such table: projects`)
  }, 60_000 * SLOW)

  it('a store a newer Centralu wrote is refused like a lock conflict: exit 1 with the reason on stdout and in the log, no stack, the store untouched (#292)', () => {
    const s = setup()
    const db = new Database(s.db)
    db.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    db.prepare("INSERT INTO app_settings (key, value) VALUES ('min_reader_version', '9999')").run()
    db.pragma('user_version = 10000')
    db.close()
    const r = refusedHost(s, ['--db', s.db, '--port', '0'])
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('This data was written by a newer Centralu')
    expect(s.log()).toContain('This data was written by a newer Centralu')
    expect(r.stderr).not.toContain('    at ')
    const after = new Database(s.db, { readonly: true })
    expect(after.pragma('user_version', { simple: true })).toBe(10000)
    after.close()
  }, 60_000 * SLOW)

  it('refuses --without-user-settings from the app, the keeper and serve, before it touches the data folder', () => {
    const launchers: Record<string, string>[] = [{ CC_STARTED_BY: 'app' }, { CC_KEEPER: '1' }, { CC_SERVE: '1' }]
    for (const launcher of launchers) {
      const s = setup()
      const r = refusedHost(s, ['--db', s.db, '--port', '0', '--without-user-settings'], launcher)
      expect(r.status, JSON.stringify(launcher)).toBe(1)
      expect(r.stdout).toContain('--without-user-settings is for a host a script starts')
      for (const f of ['host.lock', 'store.db']) expect(existsSync(join(s.dir, f)), f).toBe(false)
    }
  }, 60_000 * SLOW)

  it.skipIf(!posix)('starts Claude without the person’s settings for a script that asked for none', async () => {
    const s = setup()
    const token = 'script-token-0123456789abcdef'
    const bin = fakeCliOnPath(s.dir, 'claude')
    const host = startHost(s, ['--without-user-settings'], { PATH: `${bin}:${process.env.PATH}`, CC_HOST_TOKEN: token })
    const port = await host.ready
    const project = join(s.dir, 'project')
    mkdirSync(project)
    const { id } = (await rpc(port, token, 'projects.add', { path: project })) as { id: string }
    await rpc(port, token, 'projects.setTrusted', { projectId: id, trusted: true })
    await rpc(port, token, 'agents.createSession', { projectId: id, cwd: project, tool: 'claude' })
    const launched = await eventually(() => {
      const runs = readdirSync(join(s.dir, 'cli-runs')).map((f) => (JSON.parse(readFileSync(join(s.dir, 'cli-runs', f), 'utf8')) as { argv: string[] }).argv)
      return runs.find((argv) => argv.includes('--output-format'))
    }, 30_000)
    const argv = launched ?? []
    expect(argv.filter((a) => a.startsWith('--setting-sources'))).toEqual(['--setting-sources=project,local'])
    expect(argv).toContain('--strict-mcp-config')
  }, 60_000 * SLOW)

  it('starts a host a script asks for without user settings', async () => {
    const s = setup()
    const host = startHost(s, ['--without-user-settings'])
    expect(await host.ready).toBeGreaterThan(0)
    host.p.kill()
  }, 60_000 * SLOW)

  it.runIf(!posix)('Windows: a stop of the host ends what two terminals started hidden, before the host is gone (#2141)', async () => {
    const s = setup()
    const project = join(s.dir, 'project')
    mkdirSync(project)
    const idle = join(s.dir, 'idle.js')
    writeFileSync(idle, "require('node:fs').writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000)")
    const pidFiles = [join(s.dir, 'hidden-1.pid'), join(s.dir, 'hidden-2.pid')]
    const host = startHost(s, ['--watch-parent'], { CC_HOST_TOKEN_ON_STDIN: '1', CC_KEEPER: '1' })
    host.p.stdin.write(JSON.stringify({ token }) + String.fromCharCode(10))
    const port = await host.ready
    let hidden: number[] = []
    try {
      const { id } = (await rpc(port, token, 'projects.add', { path: project })) as { id: string }
      const terminals = await Promise.all(pidFiles.map(() => rpc(port, token, 'terminal.create', { projectId: id, cols: 500, rows: 20 }) as Promise<{ terminalId: string }>))
      await settle(4000)
      await Promise.all(
        terminals.map((t, i) => rpc(port, token, 'terminal.input', { terminalId: t.terminalId, data: `Start-Process -WindowStyle Hidden -FilePath node -ArgumentList '${idle}','${pidFiles[i]!}'` + String.fromCharCode(13) })),
      )
      hidden = await Promise.all(pidFiles.map((file) => pidIn(file, 30_000 * SLOW)))
      host.p.stdin.end()
      expect(await exitsSoon(host)).toBe(0)
      expect(hidden.filter(alive)).toEqual([])
    } finally {
      for (const pid of hidden) if (alive(pid)) process.kill(pid)
    }
  }, 180_000 * SLOW)

  it("the keeper's plain stop line notes that the person quit, and its stop for an update does not", async () => {
    for (const [line, quit] of [[{ op: 'stop' }, true], [{ op: 'stop', forUpdate: true }, false]] as const) {
      const s = setup()
      const host = startHost(s, ['--watch-parent'], { CC_KEEPER: '1' })
      await host.ready
      host.p.stdin.write(`${JSON.stringify(line)}\n`)
      expect(await exitsSoon(host)).toBe(0)
      expect(s.log()).toContain(`asked to stop (the keeper${quit ? '' : ', for an update'})`)
      const mark = join(s.dir, 'stopped.json')
      expect(existsSync(mark) && readFileSync(mark, 'utf8').includes('"quit"'), JSON.stringify(line)).toBe(quit)
    }
  }, 120_000 * SLOW)

  it("the window's stop line that comes while the host is still starting is not lost (#1895)", async () => {
    const s = setup()
    const host = startHost(s, ['--watch-parent'], { CC_HOST_TOKEN_ON_STDIN: '1', CC_STARTED_BY: 'app' })
    host.p.stdin.write(`${JSON.stringify({ token: 'token-handed-on-stdin-0123456789' })}\n${JSON.stringify({ op: 'stop', forUpdate: true })}\n`)
    expect(await exitsSoon(host)).toBe(0)
    expect(s.log()).toContain('asked to stop (the window, for an update)')
  }, 60_000 * SLOW)

  it('without --watch-parent the end of stdin means nothing, and a signal still shuts it down', async () => {
    const s = setup()
    const host = startHost(s, [])
    await host.ready
    host.p.stdin.end()
    await settle(1500)
    expect(host.p.exitCode).toBeNull()
    if (!posix) return
    host.p.kill('SIGTERM')
    expect(await host.exited).toBe(0)
    expect(s.log()).toContain('[agent-host] shutting down (pid')
  }, 60_000 * SLOW)

  it('with --watch-parent the end of stdin is the parent gone, and the host shuts down', async () => {
    const s = setup()
    const host = startHost(s, ['--watch-parent'])
    await host.ready
    host.p.stdin.end()
    expect(await host.exited).toBe(0)
    expect(s.log()).toContain('parent process exited; shutting down')
  }, 60_000 * SLOW)

  it('with --watch-parent a close of stdin while the host is still starting ends it too (#1942)', async () => {
    const s = setup()
    const host = startHost(s, ['--watch-parent'], { CC_HOST_TOKEN_ON_STDIN: '1' })
    host.p.stdin.end(`${JSON.stringify({ token: 'token-handed-on-stdin-0123456789' })}
`)
    expect(await exitsSoon(host)).toBe(0)
    expect(s.log()).toContain('parent process exited; shutting down')
  }, 60_000 * SLOW)

  it("the document's program comes back by itself after the host crashed and took another port, and the keeper hears of it (#3385)", async () => {
    const s = setup()
    const token = 'token-of-the-window-0123456789'
    const boot = async () => {
      const host = startHost(s, ['--token', token], { CC_KEEPER: '1' })
      let said = ''
      host.p.stdout.on('data', (d: Buffer) => (said += String(d)))
      const port = await host.ready
      const inWindow = (method: string, params: object = {}) => rpc(port, token, method, params, [SHOWS_HOST_REQUESTS])
      return { ...host, port, inWindow, said: () => said }
    }
    const lock = () => JSON.parse(readFileSync(join(s.dir, 'host.lock'), 'utf8')) as { pid: number; port?: number }
    const first = await boot()
    expect(lock()).toMatchObject({ pid: first.p.pid, port: first.port, by: 'keeper' })
    const { program, key } = (await first.inWindow('programs.allow', { name: 'Chat bot' })) as { program: { id: string }; key: string }
    const bot = startDocumentedProgram(s.dir, key, 'shop')
    const connections = () => bot.said.filter((line) => line === 'No session is named shop').length
    try {
      await eventually(() => connections() === 1)
      await eventually(() => first.said().includes('"programConnected":true'))
      first.p.kill('SIGKILL')
      await first.exited
      await eventually(() => bot.said.filter((line) => line === 'Not connected, trying again').length === 2)
      expect(lock().port, 'the crashed host leaves its port').toBe(first.port)
      const second = await boot()
      expect(second.port).not.toBe(first.port)
      await eventually(() => connections() === 2)
      expect(await second.inWindow('programs.list')).toEqual([{ ...program, connected: true }])
      await second.inWindow('programs.revoke', { programId: program.id })
      expect(await bot.ended).toBe(1)
      expect(await hello(second.port, key)).toBe('closed 4001')
      expect(s.log()).not.toContain(key.split(':')[2])
    } finally {
      await bot.end()
    }
  }, 120_000 * SLOW)
})
