import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION } from '../packages/protocol/src/envelope.js'

describe('a hello from plain JavaScript', () => {
  it.each(['../packages/agent-host/src/adapters/codex/centralu-bridge.mjs', '../packages/agent-host/scripts/host-client.mjs', '../scripts/keeper-test-processes.mjs'])('%s says the protocol the host speaks', (file) => {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8')
    expect(/const HOST_PROTOCOL = (\d+)/.exec(text)?.[1]).toBe(String(PROTOCOL_VERSION))
  })
})

it('a script that starts a host from source names the data folder it runs on (#3398)', () => {
  const root = new URL('../', import.meta.url)
  const scripts = execFileSync('git', ['ls-files', 'scripts', 'packages/agent-host/scripts', 'e2e'], { cwd: root, encoding: 'utf8' }).split('\n').filter((f) => /\.m?[jt]s$/.test(f) && !f.includes('.test.'))
  const starting = scripts.map((file) => ({ file, text: readFileSync(new URL(file, root), 'utf8') })).filter(({ text }) => text.includes('src/main.ts') && /\bspawn\(/.test(text))
  expect(starting.map(({ file }) => file)).toContain('packages/agent-host/scripts/host-client.mjs')
  expect(starting.filter(({ text }) => !text.includes('CC_DATA_DIR')).map(({ file }) => file)).toEqual([])
})
