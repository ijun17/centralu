import { afterEach, describe, expect, it, vi } from 'vitest'
import { realOs } from '../../os/real.js'
import { RpcError } from '../acp/connection.js'
import { configWithPlugin } from './plugin.js'
import { openCodeFailure, openCodeTurn } from './shape.js'

const GIVEN = 'OPENCODE_CONFIG_CONTENT'
afterEach(() => vi.unstubAllEnvs())

describe('the settings OpenCode starts with', () => {
  const start = (given: string) => {
    vi.stubEnv(GIVEN, given)
    return configWithPlugin(realOs().env)
  }

  it('are the person’s with our plugin after theirs', () => {
    const { model, plugins } = JSON.parse(start('{"model":"a/b","plugins":["theirs"]}')[GIVEN]!)
    expect({ model, plugins }).toEqual({ model: 'a/b', plugins: ['theirs', expect.stringMatching(/plugin$/)] })
    expect(realOs().files.existsSync(realOs().paths.path.join(plugins[1], 'index.mjs'))).toBe(true)
  })

  it('stay as the person wrote them where they cannot be read', () => {
    expect(start('// mine')).toEqual({})
  })
})

describe('a refusal of the model', () => {
  const failure = (errorName: string, status?: number) => openCodeFailure(new RpcError(-32003, 'Usage limit reached', { errorName, status }))

  it.each(['provider.quota', 'provider.go-active', 'provider.weekly-limit'])('%s is a usage limit', (name) => {
    expect(failure(name)?.reason).toBe('usage_limit')
  })

  it('says when it ends, where OpenCode does', () => {
    const { resumeAt } = openCodeFailure(new RpcError(-32603, 'Go limit reached', { errorName: 'provider.go-limit', retryAfterMs: 3_600_000 })) as { resumeAt: string }
    expect(Math.abs(Date.parse(resumeAt) - Date.now() - 3_600_000)).toBeLessThan(60_000)
  })

  it.each([
    ['provider.rate-limit', 'rate_limited'],
    ['provider.auth', undefined],
  ])('%s is %s', (name, reason) => {
    expect(failure(name)?.reason).toBe(reason)
  })
})

it('a line of the log that is not our plugin’s says nothing of a turn', () => {
  expect(openCodeTurn('timestamp=2026-12-31 level=ERROR message="centralu-turn ses started 1"')).toBeNull()
})
