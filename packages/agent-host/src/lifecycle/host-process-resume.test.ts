import { spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SLOW } from '../../../../tooling/test-timing.js'
import { ROOT, MAIN, posix, setup, env, startHost, rpc, endHosts, exitsSoon } from './host-process.test-helpers.js'

afterEach(endHosts)

describe('the host process, started for real: who started it, and what an update brings back', () => {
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
      plain: async (h: Running) => void h.p.stdin!.end(),
    },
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
    const run = posix ? 'sleep 600' : 'node -e "setInterval(() => {}, 1000)"'
    const boot = async () => {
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
    expect((await state(first.port, id)).runs).toEqual([expect.objectContaining({ command: run, running: true })])
    await how.update(first, token)
    expect(await exitsSoon(first)).toBe(0)

    const second = await boot()
    const back = await state(second.port, id)
    expect(back.terminals.map((t) => t.title)).toEqual(['Terminal 1'])
    expect(back.runs).toEqual([expect.objectContaining({ command: run, running: true })])
    const log = (await rpc(second.port, token, 'commands.log', { projectId: id, command: run })) as { run: { history: string } | null }
    expect(log.run?.history.startsWith('Started again after the update.')).toBe(true)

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
