/**
 * The host's start and the ways it ends on its own, run for real (the harness: host-process.test-helpers.ts): the order
 * `main.ts` takes its steps in, which a unit test of one module cannot see (ST16, HO3, HO7).
 */
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { acquireInstanceLock } from '../dev-services/instance-lock.js'
import { LAUNCH_VARIABLES } from './launch-env.js'
import { OWNER_MARK, ownerMarkFor } from '../terminal/terminal.test-helpers.js'
import { eventually, SLOW } from '../../../../tooling/test-timing.js'
import { alive, pidIn } from '../process.test-helpers.js'
import { ROOT, MAIN, posix, setup, env, startHost, settle, fakeCliOnPath, rpc, hello, endHosts, exitsSoon } from './host-process.test-helpers.js'

afterEach(endHosts)

describe('the host process, started for real', () => {
  const token = 'token-handed-on-stdin-0123456789'
  // Windows asks no login shell (PA6), so the host spawns nothing of its own at start; the test below asks it to
  it.skipIf(!posix)("the first child the host spawns sees none of the launcher's variables, the token least of all (ST16)", async () => {
    const s = setup()
    const host = startHost(s, [], {
      CC_HOST_TOKEN: 'launcher-token-not-for-children',
      CC_HOST_SOURCE: 'content',
      CC_FRONT_DOOR: 'ws://127.0.0.1:1',
      CC_SERVE: '1',
      // What a host started inside a Claude session inherits of it (#2735)
      CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/parent-inbox.sock',
      CLAUDE_CODE_MESSAGING_TOKEN: 'parent-inbox-secret',
    })
    await host.ready
    // Compared by name: a failure must not print the test runner's own environment
    const probe = s.probeEnv()
    const names = probe.split('\n').map((line) => line.split('=')[0])
    expect(names.filter((n) => (LAUNCH_VARIABLES as readonly string[]).includes(n!))).toEqual([])
    expect(names.filter((n) => n!.startsWith('CLAUDE_CODE_MESSAGING_'))).toEqual([])
    expect(probe.includes('launcher-token-not-for-children')).toBe(false)
    expect(probe.includes('parent-inbox-secret')).toBe(false)
    // #1898: and it carries this host's owner mark, not one the runner inherited from a host it runs under
    expect(probe.split('\n')).toContain(`${OWNER_MARK}=${ownerMarkFor(s.db)}`)
    host.p.kill('SIGTERM')
    expect(await host.exited).toBe(0)
  }, 60_000 * SLOW)

  /*
   * #538: the keeper and `centralu serve` no longer put the token in the host's environment, which every process of
   * this user can read for as long as the host runs (#502). They write it as the first line on stdin, and the host
   * reads it before the control channel and the parent watch, which see only what follows.
   */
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

  it('ends the start, saying why, when the token line the launcher promised is not one', async () => {
    const s = setup()
    const host = startHost(s, ['--watch-parent'], { CC_HOST_TOKEN_ON_STDIN: '1' })
    host.p.stdin.write('not json\n')
    await expect(host.ready).rejects.toThrow(/did not hand over the token: the token line on stdin is not JSON/)
    expect(await host.exited).toBe(1)
  }, 60_000 * SLOW)

  it.runIf(!posix)("Windows: an agent CLI the host runs, from an npm .cmd shim, sees none of the launcher's variables (ST16)", async () => {
    const s = setup()
    const token = 'launcher-token-not-for-children'
    const bin = fakeCliOnPath(s.dir, 'claude')
    // How the window starts it on Windows: the variables, and stdin as the line to the parent
    const host = startHost(s, ['--watch-parent'], {
      PATH: `${bin};${process.env.PATH}`,
      CC_HOST_TOKEN: token,
      CC_HOST_SOURCE: 'content',
      CC_FRONT_DOOR: 'ws://127.0.0.1:1',
      CC_SERVE: '1',
      CLAUDE_CODE_MESSAGING_SOCKET: '\\\\.\\pipe\\LOCAL\\parent-inbox',
      CLAUDE_CODE_MESSAGING_TOKEN: 'parent-inbox-secret',
    })
    const port = await host.ready
    // The window's question "which agents are installed": the host runs `claude --version` and its sign-in check
    const detected = (await rpc(port, token, 'agents.detect', {})) as { name: string; installed: boolean }[]
    expect(detected.find((t) => t.name === 'claude')?.installed).toBe(true)
    const runs = readdirSync(join(s.dir, 'cli-runs'))
    expect(runs.length).toBeGreaterThan(0)
    for (const run of runs) {
      const seen = JSON.parse(readFileSync(join(s.dir, 'cli-runs', run), 'utf8')) as { env: Record<string, string> }
      // Compared by name: a failure must not print the test runner's own environment
      expect(Object.keys(seen.env).filter((n) => (LAUNCH_VARIABLES as readonly string[]).includes(n.toUpperCase()))).toEqual([])
      expect(Object.values(seen.env).some((v) => v.includes(token))).toBe(false)
      expect(Object.keys(seen.env).filter((n) => n.toUpperCase().startsWith('CLAUDE_CODE_MESSAGING_'))).toEqual([])
      expect(Object.values(seen.env).some((v) => v.includes('parent-inbox-secret'))).toBe(false)
      // #1898: and it carries this host's owner mark
      expect(seen.env[OWNER_MARK]).toBe(ownerMarkFor(s.db))
    }
    host.p.stdin.end()
    expect(await host.exited).toBe(0)
  }, 60_000 * SLOW)

  /**
   * Starts a host on the store `db` with a worktree root planted at `worktrees` (its project is not registered, so the
   * start's sweep keeps it and names it), waits for that line in the store's host.log and ends the host
   */
  async function sweptLog(s: ReturnType<typeof setup>, db: string, worktrees: string, extra: Record<string, string> = {}) {
    const project = randomUUID()
    mkdirSync(join(worktrees, project, randomUUID()), { recursive: true })
    const host = startHost({ ...s, db }, ['--watch-parent'], extra)
    await host.ready
    const file = join(dirname(db), 'host.log')
    const log = () => (existsSync(file) ? readFileSync(file, 'utf8') : '')
    const said = `kept 1 folder(s) in ${join(worktrees, project)} that no session owns`
    // The sweep's line, written as the start reads the folder: waited for, within the start's own bound
    for (const deadline = Date.now() + 30_000 * SLOW; !log().includes(said) && Date.now() < deadline; ) await settle(50)
    host.p.stdin?.end()
    expect(await host.exited).toBe(0)
    expect(log()).toContain(said)
  }

  // The worktrees are in the data folder, beside their recovery snapshots, wherever a `--db` outside it puts the store
  it('a --db outside the data folder leaves the worktree root in the data folder', async () => {
    const s = setup()
    const elsewhere = join(s.dir, 'elsewhere')
    mkdirSync(elsewhere)
    await sweptLog(s, join(elsewhere, 'store.db'), join(s.dir, 'worktrees'))
    expect(existsSync(join(elsewhere, 'worktrees'))).toBe(false)
  }, 60_000 * SLOW)

  /*
   * #2734: with no CC_DATA_DIR, the folder of `--db` is the data folder; HOME is a temp folder, so a fallback lands there.
   * The folder is the one named, a test's or the person's: its modes stay (#838 makes only the data folder private)
   */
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

  // A `--db` alone naming a store in the real data folder, written another way, still makes that folder private (#838)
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

  // #2734: as with `--db` alone, a store in memory with no CC_DATA_DIR never falls back to the home folder's data folder
  it.each([[['--memory']], [['--db', ':memory:']]])('a host in memory (%j) without CC_DATA_DIR keeps its data in a folder of its own, removed when it exits', async (args) => {
    const s = setup()
    const home = join(s.dir, 'home')
    const host = startHost(s, [...args, '--watch-parent'], { CC_DATA_DIR: '', CC_DEV: '', HOME: home, USERPROFILE: home })
    let said = ''
    host.p.stderr.on('data', (d: Buffer) => (said += String(d)))
    await host.ready
    const dir = /the data folder is (.+) until the host exits/.exec(said)?.[1]
    expect(dir).toBeDefined()
    // What the host writes as it starts lands there: the themes folder's schema (themes.start, before the ready line)
    expect(existsSync(join(dir!, 'themes', 'theme.schema.json'))).toBe(true)
    host.p.stdin?.end()
    expect(await host.exited).toBe(0)
    expect(existsSync(dir!)).toBe(false)
    expect(existsSync(join(home, '.centralu'))).toBe(false)
  }, 60_000 * SLOW)

  // `--db ""` named no store: an earlier build split its data between the working folder and the home folder's
  it('refuses a --db that names no file, saying why, before it touches anything', () => {
    const s = setup()
    const home = join(s.dir, 'home')
    const r = spawnSync(process.execPath, ['--import', 'tsx', MAIN, '--port', '0', '--db', ''], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 60_000,
      env: env(s, { CC_DATA_DIR: '', CC_DEV: '', HOME: home, USERPROFILE: home }),
    })
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('--db names no file')
    expect(existsSync(home)).toBe(false)
  }, 60_000 * SLOW)

  it('the log is on before PATH and the lock: a refused start says why in host.log, after the banner (HO3)', () => {
    const s = setup()
    const owner = acquireInstanceLock(s.db)
    expect(owner.ok).toBe(true)
    try {
      const r = spawnSync(process.execPath, ['--import', 'tsx', MAIN, '--db', s.db, '--port', '0'], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 60_000,
        env: env(s),
      })
      expect(r.status).toBe(1)
      const log = s.log()
      const banner = log.indexOf('[agent-host] started')
      expect(banner).toBeGreaterThanOrEqual(0)
      expect(log.indexOf(`PATH augmented (${posix ? 'login shell' : 'default candidates'})`)).toBeGreaterThan(banner)
      expect(log.indexOf('Another Centralu is already using this data')).toBeGreaterThan(banner)
    } finally {
      if (owner.ok) owner.release()
    }
  }, 60_000 * SLOW)

  it('a store a newer Centralu wrote is refused like a lock conflict: exit 1 with the reason on stdout and in the log, no stack, the store untouched (HO2, #292)', () => {
    const s = setup()
    const db = new Database(s.db)
    db.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    db.prepare("INSERT INTO app_settings (key, value) VALUES ('min_reader_version', '9999')").run()
    db.pragma('user_version = 10000')
    db.close()
    const r = spawnSync(process.execPath, ['--import', 'tsx', MAIN, '--db', s.db, '--port', '0'], { cwd: ROOT, encoding: 'utf8', timeout: 60_000, env: env(s) })
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('This data was written by a newer Centralu')
    expect(s.log()).toContain('This data was written by a newer Centralu')
    expect(r.stderr).not.toContain('    at ')
    const after = new Database(s.db, { readonly: true })
    expect(after.pragma('user_version', { simple: true })).toBe(10000)
    after.close()
  }, 60_000 * SLOW)

  /*
   * #1895 step 4 PR 5: only a keeper of an earlier build starts a host with `--standby`, to swap the host it runs to this
   * build. This build swaps nothing: it exits before it writes anything in the data folder, so that keeper's swap fails
   * and its running host, which holds the folder, is untouched.
   */
  it('a host started to stand by for a swap exits 1 before it touches the data folder', () => {
    const s = setup()
    const r = spawnSync(process.execPath, ['--import', 'tsx', MAIN, '--db', s.db, '--port', '0', '--standby'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 60_000,
      env: env(s, { CC_KEEPER: '1' }),
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('not standing by: this build does not swap hosts')
    // stdout too: an earlier keeper shows a standby's last plain lines as the reason its swap failed
    expect(r.stdout).toContain('quit Centralu completely')
    for (const f of ['host.log', 'host.lock', 'store.db']) expect(existsSync(join(s.dir, f)), f).toBe(false)
  }, 60_000 * SLOW)

  // #2583: a script's host leaves the person's user settings out; the person's own host, whoever started it, never does
  it('refuses --without-user-settings from the app, the keeper and serve, before it touches the data folder', () => {
    const launchers: Record<string, string>[] = [{ CC_STARTED_BY: 'app' }, { CC_KEEPER: '1' }, { CC_SERVE: '1' }]
    for (const launcher of launchers) {
      const s = setup()
      const r = spawnSync(process.execPath, ['--import', 'tsx', MAIN, '--db', s.db, '--port', '0', '--without-user-settings'], { cwd: ROOT, encoding: 'utf8', timeout: 60_000, env: env(s, launcher) })
      expect(r.status, JSON.stringify(launcher)).toBe(1)
      expect(r.stderr).toContain('--without-user-settings is for a host a script starts')
      for (const f of ['host.lock', 'store.db']) expect(existsSync(join(s.dir, f)), f).toBe(false)
    }
  }, 60_000 * SLOW)

  /*
   * And the host hands it to Claude: a session it starts reads none of the person's settings and none of their MCP servers.
   * Which rows each case reads is the adapter's own rule (claude/project-trust.test.ts); this is the start that reaches it.
   * Not on Windows, where a session starts a link of npm's claude.exe (exe-link.ts), which a script on PATH is not
   */
  it.skipIf(!posix)('starts Claude without the person’s settings for a script that asked for none', async () => {
    const s = setup()
    const token = 'script-token-0123456789abcdef'
    const bin = fakeCliOnPath(s.dir, 'claude')
    const host = startHost(s, ['--without-user-settings'], { PATH: `${bin}:${process.env.PATH}`, CC_HOST_TOKEN: token })
    const port = await host.ready
    const project = join(s.dir, 'project')
    mkdirSync(project)
    const { id } = (await rpc(port, token, 'projects.add', { path: project })) as { id: string }
    // A trusted project: a host with the person's settings would read every row there, and say none
    await rpc(port, token, 'projects.setTrusted', { projectId: id, trusted: true })
    await rpc(port, token, 'agents.createSession', { projectId: id, cwd: project, tool: 'claude', permissionPreset: 'ask' })
    // The session's launch, not the `--version` the host's detection runs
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

  /*
   * #2141 re-check: on Windows a stop of a terminal or a Run command reads the process table before it ends the tree, and the host used to exit
   * (its stdin closed, as the keeper's stop does) while that was still going: what the shell had started in a window of its own was
   * never ended. The shutdown waits for the stops it started (`stopsSettled`).
   */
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
      // Terminals, as the person's: each shell is a pty child, and the line is typed to it
      const terminals = await Promise.all(pidFiles.map(() => rpc(port, token, 'terminal.create', { projectId: id, cols: 500, rows: 20 }) as Promise<{ terminalId: string }>))
      await settle(4000) // the shells are up before they are typed to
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

  /*
   * #1143 under a keeper that holds no children (#1895 step 3): its stop for good came as `stop` on the child service, which said the
   * person quit. With no service it comes as a plain line on stdin, and must still leave the mark; its stop for an update must not
   */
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
    // The token and the stop in one go: the host reads the first, and has not wired its endings when the second arrives
    host.p.stdin.write(`${JSON.stringify({ token: 'token-handed-on-stdin-0123456789' })}\n${JSON.stringify({ op: 'stop', forUpdate: true })}\n`)
    expect(await exitsSoon(host)).toBe(0)
    expect(s.log()).toContain('asked to stop (the window, for an update)')
  }, 60_000 * SLOW)

  it('without --watch-parent the end of stdin means nothing, and a signal still shuts it down (HO7)', async () => {
    const s = setup()
    const host = startHost(s, [])
    await host.ready
    host.p.stdin.end()
    await settle(1500)
    expect(host.p.exitCode).toBeNull()
    // Windows has no signal to send: Node's kill there is TerminateProcess, which no handler sees
    if (!posix) return
    host.p.kill('SIGTERM')
    expect(await host.exited).toBe(0)
    expect(s.log()).toContain('[agent-host] shutting down (pid')
  }, 60_000 * SLOW)

  it('with --watch-parent the end of stdin is the parent gone, and the host shuts down (HO7)', async () => {
    const s = setup()
    const host = startHost(s, ['--watch-parent'])
    await host.ready
    host.p.stdin.end()
    expect(await host.exited).toBe(0)
    expect(s.log()).toContain('parent process exited; shutting down')
  }, 60_000 * SLOW)

  // #1942: the close that comes while the host is still starting is seen, as the one after the ready line is
  it('with --watch-parent a close of stdin while the host is still starting ends it too (#1942)', async () => {
    const s = setup()
    const host = startHost(s, ['--watch-parent'], { CC_HOST_TOKEN_ON_STDIN: '1' })
    // The token, then the end at once: the host takes a second or more to start, and wires its parent watch at the end of it
    host.p.stdin.end(`${JSON.stringify({ token: 'token-handed-on-stdin-0123456789' })}
`)
    expect(await exitsSoon(host)).toBe(0)
    expect(s.log()).toContain('parent process exited; shutting down')
  }, 60_000 * SLOW)
})
