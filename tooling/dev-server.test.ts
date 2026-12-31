import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer as httpServer, type Server } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, resolveConfig, type Plugin, type ViteDevServer } from 'vite'
import { liveMarker } from './dev-server.js'
import { liveDevServer } from '../packages/agent-host/src/transport/dev-server.js'
import { freePort } from './free-port.js'

const servers: ViteDevServer[] = []
const plain: Server[] = []
const folders: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.resetModules()
  await Promise.all(servers.splice(0).map((s) => s.close()))
  for (const s of plain.splice(0)) {
    s.closeAllConnections()
    s.close()
  }
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true })
})

function appFolder(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dev-server-')))
  folders.push(root)
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>app</title>')
  return root
}

async function devServer(plugins: Plugin[]): Promise<string> {
  const root = appFolder()
  const port = await freePort()
  const server = await createServer({ configFile: false, root, plugins, logLevel: 'silent', server: { host: '127.0.0.1', port, strictPort: true } })
  servers.push(server)
  await server.listen()
  return `http://127.0.0.1:${port}`
}

describe('the dev server the app offers as its dev tab', () => {
  it('is found by the host only when dev:live started it', async () => {
    const plainDev = await devServer([])
    const live = await devServer([liveMarker()])
    const ports = [Number(new URL(plainDev).port), await freePort()]
    expect(await liveDevServer(ports)).toBeNull()
    expect(await liveDevServer([...ports, Number(new URL(live).port)])).toBe(live)
  })

  it('is asked by the host for its headers only, so a program on the port cannot hold the answer or fill the memory', async () => {
    const asked: (string | undefined)[] = []
    const program = httpServer((req, res) => {
      asked.push(req.method)
      res.writeHead(200, { 'content-type': 'application/json', 'centralu-dev-live': '1' })
      res.flushHeaders()
    })
    plain.push(program)
    const port = await freePort()
    await new Promise<void>((resolve) => program.listen(port, '127.0.0.1', resolve))
    expect(await liveDevServer([port])).toBe(`http://127.0.0.1:${port}`)
    expect(asked).toEqual(['HEAD'])
  })

  it.each([
    ['1', 'serve', true],
    ['', 'serve', false],
    ['1', 'build', false],
  ] as const)("is marked by the web app's vite config with CC_DEV_LIVE=%j in a %s: %s", async (live, command, marked) => {
    vi.stubEnv('CC_DEV_LIVE', live)
    vi.resetModules()
    const { default: config } = await import('../apps/web/vite.config.js')
    const resolved = await resolveConfig({ configFile: false, ...config, logLevel: 'silent' }, command)
    expect(resolved.plugins.some((p) => p.name === 'centralu-dev-live')).toBe(marked)
  })
})
