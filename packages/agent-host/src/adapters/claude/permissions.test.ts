import { describe, expect, it, vi } from 'vitest'

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  resolveSettings: () => Promise.reject(new Error('settings.json is unreadable')),
}))

const { permissionOptionsFor } = await import('./permissions.js')

describe('the permission mode of an ask session', () => {
  it("is passed explicitly as default when the settings cannot be read, never omitted, which could select the CLI's automatic mode", async () => {
    const opts = { sessionId: 's1', cwd: '/tmp', permissionPreset: 'ask' as const }
    expect(await permissionOptionsFor(opts, true)).toEqual({ permissionMode: 'default' })
  })
})
