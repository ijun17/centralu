/**
 * Who started a host, and what an update's stop brings back at the next start, asked of real hosts (#1223, #1902, #1895;
 * the harness: host-process.test-helpers.ts).
 */
import { spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SLOW } from '../../../../tooling/test-timing.js'
import { ROOT, MAIN, posix, setup, env, startHost, rpc, endHosts, exitsSoon } from './host-process.test-helpers.js'

afterEach(endHosts)

describe('the host process, started for real: who started it, and what an update brings back', () => {
  /*
   * #1223: on a linked Windows machine the folder is often held by the host a hub's link started. host.lock says who
   * started it and from where, and a second host on the folder (the desktop window's) says so instead of "close the
   * running window", which sent the person looking for a window that was not there.
   */
  it('says in host.lock that centralu serve started it for a hub, and a second host names that link in its refusal', async () => {
    const s = setup()
    const token = 'token-handed-on-stdin-0123456789'
    const host = startHost(s, ['--watch-parent'], {
      CC_HOST_TOKEN_ON_STDIN: '1',
      CC_SERVE: '1',
      CC_SERVE_FROM: JSON.stringify({ hub: 'Mac-mini', ssh: '192.168.0.5' }),
    })
    host.p.stdin.write(`${JSON.stringify({ token })}\n`)
    await host.ready
    try {
      const lock = JSON.parse(readFileSync(join(dirname(s.db), 'host.lock'), 'utf8')) as Record<string, unknown>
      expect(lock).toMatchObject({ pid: host.p.pid, by: 'serve', from: { hub: 'Mac-mini', ssh: '192.168.0.5' } })
      expect(typeof lock.at).toBe('number')
      const second = spawnSync(process.execPath, ['--import', 'tsx', MAIN, '--db', s.db, '--port', '0'], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 60_000,
        env: env(s, { CC_STARTED_BY: 'app' }),
      })
      expect(second.status).toBe(1)
      expect(second.stdout).toContain('Another Centralu is already using this data: the host `centralu serve` runs for the link from Mac-mini')
      expect(second.stdout).toContain('the link from Mac-mini loses this computer until it reconnects')
    } finally {
      host.p.stdin.end()
    }
    expect(await host.exited).toBe(0)
  }, 60_000 * SLOW)

  /*
   * #1902: an update's stop ends every terminal and Run command; the host that starts next on the data folder opens the terminals
   * again and starts the commands again. Which stop lists them, and that the start brings them back before it listens, are about
   * the order main.ts takes its steps in, so it is asked of real hosts: a plain stop must bring back nothing. The stop for an update
   * comes the ways a host is stopped in order: `host.stop { forUpdate }` over the socket, from a linked hub through `centralu
   * serve`, and, from the desktop window that is the host's parent (#1895), a line on the host's stdin, since that window speaks no
   * WebSocket and `host.stop` is refused to a host the app runs.
   */
  type Running = { p: ChildProcess; port: number }
  const stops = {
    hub: {
      env: { CC_SERVE: '1' },
      update: async (h: Running, token: string) => expect(await rpc(h.port, token, 'host.stop', { forUpdate: true })).toMatchObject({ ok: true }),
      plain: async (h: Running, token: string) => expect(await rpc(h.port, token, 'host.stop', {})).toMatchObject({ ok: true }),
    },
    window: {
      env: { CC_STARTED_BY: 'app' },
      update: async (h: Running) => void h.p.stdin!.write(`${JSON.stringify({ op: 'stop', forUpdate: true })}\n`),
      // The window quitting: its end of the pipe closes
      plain: async (h: Running) => void h.p.stdin!.end(),
    },
    // The keeper that holds no children (#1895 step 3): "Apply now" stops the host for an update by its line, "Quit completely" by a plain one
    keeper: {
      env: { CC_KEEPER: '1' },
      update: async (h: Running) => void h.p.stdin!.write(`${JSON.stringify({ op: 'stop', forUpdate: true })}\n`),
      plain: async (h: Running) => void h.p.stdin!.write(`${JSON.stringify({ op: 'stop' })}\n`),
    },
  }
  const bringsBack = async (how: (typeof stops)[keyof typeof stops]) => {
    const s = setup()
    const token = 'token-handed-on-stdin-0123456789'
    const project = join(s.dir, 'project')
    mkdirSync(project)
    // A command that stays running. `sleep` is on every login shell's PATH (node is not, on a runner that installs it elsewhere)
    const run = posix ? 'sleep 600' : 'node -e "setInterval(() => {}, 1000)"'
    const boot = async () => {
      // The host runs a Run command through `$SHELL -lc`: setup()'s SHELL is a script that only answers the PATH probe and ends,
      // so a command run through it ends at once and is not one the stop can list. A real shell, as a person's is
      const host = startHost(s, ['--watch-parent'], { CC_HOST_TOKEN_ON_STDIN: '1', ...how.env, ...(posix ? { SHELL: '/bin/sh' } : {}) })
      host.p.stdin.write(`${JSON.stringify({ token })}
`)
      return { ...host, port: await host.ready }
    }
    const state = async (port: number, projectId: string) => ({
      terminals: ((await rpc(port, token, 'terminal.list', { projectId })) as { terminals: { title: string; history: string }[] }).terminals,
      runs: ((await rpc(port, token, 'commands.state', { projectId })) as { runs: { command: string; running: boolean }[] }).runs,
    })

    const first = await boot()
    const { id } = (await rpc(first.port, token, 'projects.add', { path: project })) as { id: string }
    await rpc(first.port, token, 'terminal.create', { projectId: id, cols: 90, rows: 20 })
    await rpc(first.port, token, 'commands.run', { projectId: id, command: run })
    // It is running when the stop comes: what the stop lists is what is running
    expect((await state(first.port, id)).runs).toEqual([expect.objectContaining({ command: run, running: true })])
    await how.update(first, token)
    expect(await exitsSoon(first)).toBe(0)

    // The update's stop listed them: the next host has a terminal with nothing in it but its own start, and the command running again
    const second = await boot()
    const back = await state(second.port, id)
    expect(back.terminals.map((t) => t.title)).toEqual(['Terminal 1'])
    expect(back.runs).toEqual([expect.objectContaining({ command: run, running: true })])
    const log = (await rpc(second.port, token, 'commands.log', { projectId: id, command: run })) as { run: { history: string } | null }
    expect(log.run?.history.startsWith('Started again after the update.')).toBe(true)

    // A plain stop, then a start: nothing comes back, and no list was left behind
    await how.plain(second, token)
    expect(await second.exited).toBe(0)
    expect(readdirSync(s.dir).filter((n) => n.startsWith('update-resume.'))).toEqual([])
    const third = await boot()
    expect(await state(third.port, id)).toEqual({ terminals: [], runs: [] })
    await how.plain(third, token)
    expect(await third.exited).toBe(0)
  }
  it('an update stop brings the terminals and Run commands back at the next start, and a plain stop does not (#1902)', () => bringsBack(stops.hub), 180_000 * SLOW)
  it("the same for the window's stop line on the host's stdin (#1895)", () => bringsBack(stops.window), 180_000 * SLOW)
  it("the same for the keeper's stop line, which a keeper with no child service sends (#1895 step 3)", () => bringsBack(stops.keeper), 180_000 * SLOW)

})
