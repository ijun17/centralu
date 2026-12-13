import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PURE_CALLS } from './pure-calls.mjs'
import { SLOW } from './test-timing.js'
import { WINDOW_BUILDS, windowChunks } from './window-build.test-helpers.js'

const at = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url))
const calls = new RegExp(PURE_CALLS.map((c) => `${c.replace(/\./g, '\\.')}\\)?\\s*(\\?\\.)?\\(`).join('|'))

describe(`${PURE_CALLS.join(', ')} is left out of what ships`, () => {
  it("the app runtime's view script", () => {
    const view = readFileSync(at('packages/agent-host/app-template/runtime/mcp-app.js'), 'utf8')
    expect(view).toContain('Failed to parse message')
    expect(view).not.toMatch(calls)
  })

  it.each(Object.entries(WINDOW_BUILDS))('the window bundle (%s)', async (_, config) => {
    const chunks = await windowChunks(config, { minify: true })
    expect(chunks.some((c) => c.moduleIds.some((id) => /ext-apps[/\\]dist[/\\]src[/\\]app-bridge\.js$/.test(id)))).toBe(true)
    const left = chunks.flatMap((c) => {
      const i = c.code.search(calls)
      return i < 0 ? [] : [`${c.fileName}: …${c.code.slice(Math.max(0, i - 200), i + 100)}…`]
    })
    expect(left).toEqual([])
  }, 60_000 * SLOW)
})
