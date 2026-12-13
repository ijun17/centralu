import { describe, expect, it } from 'vitest'
import { browserHostOptions, isMockMode, MissingHostTokenError, startPlatform } from '../apps/web/src/bootstrap.js'

describe('browser host bootstrap', () => {
  it('recognizes mock mode before host token validation', () => {
    const search = '?mock=1'

    const mockMode = isMockMode(search)

    expect(mockMode).toBe(true)
  })

  it('requires an explicit token for non-mock browser runtime', () => {
    const readOptions = () => browserHostOptions({})

    expect(readOptions).toThrow(MissingHostTokenError)
  })

  it('passes the explicit host token to the web platform', () => {
    const env = { VITE_HOST_URL: 'ws://127.0.0.1:6000', VITE_HOST_TOKEN: 'random-launch-token' }

    const observed = browserHostOptions(env)

    expect(observed).toEqual({ hostUrl: 'ws://127.0.0.1:6000', token: 'random-launch-token' })
  })

  it('recognizes demo mode as host-free mock mode', () => {
    const search = '?demo=grid'

    const mockMode = isMockMode(search)

    expect(mockMode).toBe(true)
  })

  it('rejects whitespace-only tokens instead of falling back or authenticating empty', () => {
    const readOptions = () => browserHostOptions({ VITE_HOST_TOKEN: '   ' })

    expect(readOptions).toThrow(MissingHostTokenError)
  })

  it('hands back the missing-token failure instead of throwing it', () => {
    const create = { mock: () => 'mock' as const, host: () => 'host' as const }

    const started = startPlatform('', {}, create)

    expect(started.platform).toBeNull()
    expect(started.error).toBeInstanceOf(MissingHostTokenError)
  })

  it('keeps a failing platform construction renderable too', () => {
    const create = {
      mock: () => 'mock' as const,
      host: () => {
        throw new Error('WebSocket URL is not valid')
      },
    }

    const started = startPlatform('', { VITE_HOST_TOKEN: 'random-launch-token' }, create)

    expect(started.platform).toBeNull()
    expect(started.error?.message).toBe('WebSocket URL is not valid')
  })

  it('routes mock mode to the host-free platform without reading credentials', () => {
    const create = {
      mock: () => 'mock' as const,
      host: () => {
        throw new Error('the host factory must not be reached in mock mode')
      },
    }

    const started = startPlatform('?mock=1', {}, create)

    expect(started).toEqual({ platform: 'mock', error: null })
  })
})
