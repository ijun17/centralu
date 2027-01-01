import { describe, expect, it } from 'vitest'
import { Gate } from './gate.js'
import { LAUNCH_VARIABLES, takeLaunchEnv } from './launch-env.js'
import { START_ORDER, StartSequence, refuse, type StartStep } from './start.js'

const at = (s: StartStep) => START_ORDER.indexOf(s)

describe('the start order', () => {
  it("the launcher's variables leave the environment first, before anything can be spawned", () => {
    expect(START_ORDER[0]).toBe('launch variables')
  })

  it('the log is on before the PATH probe, the lock and the store', () => {
    expect(at('log')).toBeLessThan(at('path'))
    expect(at('log')).toBeLessThan(at('lock'))
    expect(at('log')).toBeLessThan(at('store'))
  })

  it('signals are held right after the lock, before anything that takes time', () => {
    expect(at('hold signals')).toBe(at('lock') + 1)
  })

  it('the services are wired before the server listens', () => {
    expect(at('services')).toBeLessThan(at('listen'))
    expect(at('listen')).toBeLessThan(at('ready'))
    expect(START_ORDER.at(-1)).toBe('endings')
  })

  it('opens the store, then makes the adapters, then the links, and only then says ready to the keeper', () => {
    expect(at('store')).toBeLessThan(at('adapters'))
    expect(at('adapters')).toBeLessThan(at('links'))
    expect(at('links')).toBeLessThan(at('ready'))
  })

  it('joins the work job before anything is started: the services (#1067)', () => {
    expect(at('work job')).toBeLessThan(at('services'))
  })

  it('names each step once', () => {
    expect(new Set(START_ORDER).size).toBe(START_ORDER.length)
  })
})

describe('the start sequence', () => {
  it('lets the steps through in order', () => {
    const s = new StartSequence()
    expect(s.current).toBeUndefined()
    for (const step of START_ORDER) {
      s.at(step)
      expect(s.current).toBe(step)
    }
    expect(() => s.done()).not.toThrow()
  })

  it('says how long each step took, and what ran before the first one', () => {
    const clock = [180.4, 200, 1500.6, 1510]
    const s = new StartSequence(['log', 'store', 'listen'], () => clock.shift()!)
    s.at('log')
    s.at('store')
    s.at('listen')
    expect(s.done()).toBe('[agent-host] start took 1510 ms: before the first step 180, log 20, store 1301, listen 9')
  })

  it('throws at a step taken out of turn', () => {
    const s = new StartSequence()
    s.at('launch variables')
    s.at('data folder')
    expect(() => s.at('path')).toThrow('host start out of order: "path" where "log" comes next')
  })

  it('throws when the start ends with steps not taken', () => {
    const s = new StartSequence()
    s.at('launch variables')
    expect(() => s.done()).toThrow('host start ended before "data folder"')
  })
})

describe('a final refusal', () => {
  it('is said on stderr and on stdout, then exit 1', () => {
    const said: string[] = []
    refuse('Another Centralu is already using this data', {
      stderr: (l) => void said.push(`err ${l}`),
      stdout: (l) => void said.push(`out ${l}`),
      exit: (c) => void said.push(`exit ${c}`),
    })
    expect(said).toEqual(['err [agent-host] Another Centralu is already using this data', 'out Another Centralu is already using this data', 'exit 1'])
  })

  it('still exits 1 when stdout is closed', () => {
    const said: string[] = []
    refuse('written by a newer Centralu', {
      stderr: (l) => void said.push(l),
      stdout: () => {
        throw Object.assign(new Error('EPIPE'), { code: 'EPIPE' })
      },
      exit: (c) => void said.push(`exit ${c}`),
    })
    expect(said).toEqual(['[agent-host] written by a newer Centralu', 'exit 1'])
  })
})

describe('frames before the server exists', () => {
  it('are dropped, not thrown, and the ones after it opens are sent', () => {
    const gate = new Gate<string>()
    const sent: string[] = []
    expect(() => gate.push('replayed before the server')).not.toThrow()
    gate.open((f) => void sent.push(f))
    gate.push('after')
    expect(sent).toEqual(['after'])
  })
})

describe("the launcher's variables", () => {
  it('are read once and taken out of the environment', () => {
    const env: Record<string, string | undefined> = {
      CC_KEEPER: '1',
      CC_HOST_SOURCE: 'content',
      CC_SERVE: '1',
      CC_HOST_TOKEN: 'secret',
      CC_HOST_TOKEN_ON_STDIN: '1',
      CC_HOST_URL: 'ws://127.0.0.1:4000',
      CC_HOST_CREDENTIAL: 'ccs1:parent:mac',
      CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/parent-inbox.sock',
      CLAUDE_CODE_MESSAGING_TOKEN: 'parent-secret',
      CC_DATA_DIR: '/d',
      PATH: '/bin',
    }
    expect(takeLaunchEnv(env)).toEqual({
      underKeeper: true,
      keeperSource: 'content',
      startedByServe: true,
      startedBy: 'keeper',
      serveFrom: null,
      refusedServe: null,
      token: 'secret',
      tokenOnStdin: true,
      serveState: undefined,
      mayTakeNextPort: false,
    })
    for (const name of LAUNCH_VARIABLES) expect(env, name).not.toHaveProperty(name)
    expect(env).toEqual({ CC_DATA_DIR: '/d', PATH: '/bin' })
  })

  it("hand over the login shell's PATH, or nothing from a launcher that does not (#3188)", () => {
    const env = { CC_KEEPER: '1', CC_SHELL_PATH: '/shell/bin:/bin' }
    expect(takeLaunchEnv(env).shellPath).toBe('/shell/bin:/bin')
    expect(env).toEqual({})
    expect(takeLaunchEnv({ CC_KEEPER: '1' }).shellPath).toBeUndefined()
  })

  it('say who started the host and, for centralu serve, from where; nothing it cannot trust', () => {
    const take = (env: Record<string, string | undefined>) => {
      const l = takeLaunchEnv(env)
      return { startedBy: l.startedBy, serveFrom: l.serveFrom, left: Object.keys(env) }
    }
    expect(take({ CC_SERVE: '1', CC_SERVE_FROM: JSON.stringify({ hub: 'Mac-mini', ssh: '192.168.0.5' }) })).toEqual({
      startedBy: 'serve',
      serveFrom: { hub: 'Mac-mini', ssh: '192.168.0.5' },
      left: [],
    })
    expect(take({ CC_STARTED_BY: 'app' })).toEqual({ startedBy: 'app', serveFrom: null, left: [] })
    expect(take({})).toEqual({ startedBy: null, serveFrom: null, left: [] })
    const serve = { CC_SERVE: '1', CC_SERVE_STATE: '/d/serve.json' }
    expect(takeLaunchEnv(serve).serveState).toBe('/d/serve.json')
    expect(serve).toEqual({})
    expect(takeLaunchEnv({ CC_SERVE_STATE: '/d/serve.json' }).serveState).toBeUndefined()
    expect(take({ CC_SERVE: '1', CC_SERVE_FROM: JSON.stringify({ hub: 'a b\nc', ssh: 7 }) }).serveFrom).toBeNull()
    expect(take({ CC_SERVE: '1', CC_SERVE_FROM: '{' }).serveFrom).toBeNull()
    const refused = { CC_STARTED_BY: 'app', CC_REFUSED_SERVE: '0.1.0-beta.56' }
    expect(takeLaunchEnv(refused).refusedServe).toBe('0.1.0-beta.56')
    expect(refused).toEqual({})
    expect(takeLaunchEnv({ CC_REFUSED_SERVE: '0.1.0 run `x`' }).refusedServe).toBeNull()
    expect(take({ CC_SERVE_FROM: JSON.stringify({ hub: 'Mac' }) }).serveFrom).toBeNull()
  })
})
