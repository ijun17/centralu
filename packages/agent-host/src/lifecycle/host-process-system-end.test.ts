import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sessionLiveDefaults } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { SYSTEM_END_FILE } from './system-end.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { setup, startHost, settle, endHosts, exitsSoon } from './host-process.test-helpers.js'

afterEach(endHosts)

describe('the host process, started for real: the system ending', () => {
  const token = 'token-handed-on-stdin-0123456789'
  const asWindow = (s: ReturnType<typeof setup>, extra: Record<string, string> = {}) => {
    const host = startHost(s, ['--watch-parent'], { CC_HOST_TOKEN_ON_STDIN: '1', CC_STARTED_BY: 'app', ...extra })
    host.p.stdin.write(`${JSON.stringify({ token })}\n`)
    return host
  }
  const noticeOf = (s: ReturnType<typeof setup>) => (existsSync(join(s.dir, SYSTEM_END_FILE)) ? readFileSync(join(s.dir, SYSTEM_END_FILE), 'utf8') : null)
  const leftInTurn = (s: ReturnType<typeof setup>) => {
    const store = new Store(s.db)
    try {
      const path = join(s.dir, 'project')
      mkdirSync(path, { recursive: true })
      store.projects.addProject({ id: 'p1', path, name: 'project' })
      store.sessions.upsertSession({
        id: 's1', projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: 'a long job', autoNamed: false, state: 'working',
        lastReadSeq: 0, lastSeq: 0, createdAt: Date.now(), waitingSince: null, live: false, model: null, effort: null,
        verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null,
        parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
      })
    } finally {
      store.close()
    }
  }
  const nextStartSays = async (s: ReturnType<typeof setup>) => {
    leftInTurn(s)
    const next = asWindow(s)
    await next.ready
    next.p.stdin.end()
    expect(await exitsSoon(next)).toBe(0)
    const store = new Store(s.db)
    try {
      return store.sessions.listSessions().find((x) => x.id === 's1')?.interruption?.reason ?? null
    } finally {
      store.close()
    }
  }
  const systemctl = (s: ReturnType<typeof setup>, word: string) => {
    const tools = join(s.dir, 'tools')
    mkdirSync(tools, { recursive: true })
    writeFileSync(join(tools, 'systemctl'), `#!/bin/sh\necho ${word}\nexit 1\n`)
    chmodSync(join(tools, 'systemctl'), 0o755)
    return { PATH: `${tools}:${process.env.PATH ?? ''}` }
  }

  it('a window that quits leaves no notice, and the next start finds a quit (#1397 review finding 1)', async () => {
    const s = setup()
    const first = asWindow(s)
    await first.ready
    first.p.stdin.end()
    expect(await exitsSoon(first)).toBe(0)
    expect(noticeOf(s)).toBeNull()
    expect(await nextStartSays(s)).toBe('quit')
  }, 120_000 * SLOW)

  it("the window's line that the system is ending makes the turn its leave cuts the system's (#1397)", async () => {
    const s = setup()
    const first = asWindow(s)
    await first.ready
    first.p.stdin.write(`${JSON.stringify({ op: 'system-ending' })}\n`)
    await settle(300)
    first.p.stdin.end()
    expect(await exitsSoon(first)).toBe(0)
    expect(noticeOf(s)).toMatch(/^\{"v":1,"at":\d+\}/)
    expect(await nextStartSays(s)).toBe('shutdown')
    expect(s.log()).toContain('[agent-host] the last host was told the system was ending, at ')
  }, 120_000 * SLOW)

  const linux = process.platform === 'linux'
  it.skipIf(!linux)('on Linux the parent going while systemd is stopping waits for its answer, and the next start finds a shutdown (#1397 deep review 1)', async () => {
    const s = setup()
    const first = asWindow(s, systemctl(s, 'stopping'))
    await first.ready
    first.p.stdin.end()
    expect(await exitsSoon(first)).toBe(0)
    expect(s.log()).toContain('[agent-host] leaving as the system is stopping')
    expect(noticeOf(s)).toMatch(/^\{"v":1,"at":\d+\}/)
    systemctl(s, 'running')
    expect(await nextStartSays(s)).toBe('shutdown')
  }, 120_000 * SLOW)

  it.skipIf(!linux)('on Linux a SIGTERM is the system’s when systemd says it is stopping, and only then (#1397 deep review 1)', async () => {
    for (const [word, noticed] of [['running', false], ['stopping', true]] as const) {
      const s = setup()
      const host = startHost(s, [], systemctl(s, word))
      await host.ready
      host.p.kill('SIGTERM')
      expect(await exitsSoon(host)).toBe(0)
      expect(noticeOf(s) !== null).toBe(noticed)
    }
  }, 120_000 * SLOW)
})
