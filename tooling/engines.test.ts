import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const readJson = (path: string) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')) as Record<string, unknown>

describe('Node version floor stays declared and consistent (#24)', () => {
  it('root, agent-host, and the published npm shim all declare the same node floor', () => {
    const root = readJson('package.json')
    const agentHost = readJson('packages/agent-host/package.json')
    const shim = readJson('packaging/npm/centralu/package.json')

    expect(root.engines, 'root package.json').toEqual({ node: '>=22.14.0' })
    expect(agentHost.engines, 'packages/agent-host/package.json').toEqual({ node: '>=22.14.0' })
    expect(shim.engines, 'packaging/npm/centralu/package.json').toEqual({ node: '>=22.14.0' })
  })

  it('the declared floor is not below what better-sqlite3 actually needs', () => {
    const require = createRequire(new URL('../packages/agent-host/package.json', import.meta.url))
    const betterSqlite3 = require('better-sqlite3/package.json') as { version: string; engines?: { node?: string } }
    const agentHost = readJson('packages/agent-host/package.json') as { engines: { node: string } }
    const major = (range: string | undefined) => Number(/(\d+)/.exec(range ?? '')?.[1])

    expect(betterSqlite3.engines?.node, 'better-sqlite3 engines.node').toBeDefined()
    expect(major(agentHost.engines.node)).toBeGreaterThanOrEqual(major(betterSqlite3.engines?.node))
    expect(betterSqlite3.version.split('.')[0], 'better-sqlite3 major: re-measure the floor (#699) before moving it').toBe('13')
  })

  it('names the Node-API level the floor comes from, and the launcher and the hub read the one value', () => {
    const shim = readJson('packaging/npm/centralu/package.json') as { engines: { node: string } }
    const hub = readFileSync(new URL('../packages/agent-host/src/machines/install.ts', import.meta.url), 'utf8')
    expect(hub).toContain("bundled('centralu-package.json'")
    expect(shim.engines.node).toMatch(/^>=22\.14\.\d+$/)
  })

  it('the desktop keeper reads the same package.json at compile time instead of keeping a number of its own', () => {
    const node = readFileSync(new URL('../apps/desktop/src-tauri/keeper/src/host_proc/node.rs', import.meta.url), 'utf8')
    expect(node).toContain('include_str!("../../../../../../packaging/npm/centralu/package.json")')
    expect(node).not.toMatch(/MIN_NODE_MAJOR/)
    const target = new URL('../apps/desktop/src-tauri/keeper/src/host_proc/', import.meta.url)
    expect(JSON.parse(readFileSync(new URL('../../../../../../packaging/npm/centralu/package.json', target), 'utf8')).engines.node).toBe('>=22.14.0')
  })
})
