import { mkdtempSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { alive, heldChildren, request, waitFor } from '../scripts/keeper-test-processes.mjs'
import { SLOW } from './test-timing.js'

const servers: Server[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r))
})

const SOCKET_PATH_MAX = 103

async function fakeKeeper(dir: string, name: string, answer: (req: Record<string, unknown>, c: Socket) => void): Promise<string> {
  const path = process.platform === 'win32' ? `\\\\.\\pipe\\cc-keeper-test-${process.pid}-${Date.now()}-${name}` : join(dir, name)
  const server = createServer((c) => {
    let buf = ''
    c.on('data', (d) => {
      buf += String(d)
      for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
        answer(JSON.parse(buf.slice(0, nl)) as Record<string, unknown>, c)
        buf = buf.slice(nl + 1)
      }
    })
    c.on('error', () => {})
  })
  if (process.platform !== 'win32' && path.length > SOCKET_PATH_MAX) throw new Error(`the socket path ${path} is ${path.length} characters; macOS allows ${SOCKET_PATH_MAX}, and the test run's temporary folder (tooling/vitest-tmp-root.ts) is part of it`)
  servers.push(server)
  await new Promise<void>((r) => server.listen(path, r))
  return path
}

const tempDir = () => mkdtempSync(join(tmpdir(), 'kt-'))

describe('keeper integration helpers', () => {
  it('waits 8 s for a keeper slow to answer', async () => {
    const sock = await fakeKeeper(tempDir(), 'keeper.sock', (req, c) => {
      setTimeout(() => c.write(`${JSON.stringify({ ok: true, view: { op: req.op } })}\n`), 6_000)
    })
    expect(await request(sock, { op: 'status' })).toEqual({ ok: true, view: { op: 'status' } })
  }, 20_000 * SLOW)

  it('still gives up on a keeper that never answers', async () => {
    const sock = await fakeKeeper(tempDir(), 'keeper.sock', () => {})
    await expect(request(sock, { op: 'status' }, 200)).rejects.toThrow('timeout')
  })

  it('reads the held children from keeper.sock', async () => {
    const d = tempDir()
    const children = [{ id: 'c1', tag: { kind: 'terminal', id: 't1' } }]
    const sock = await fakeKeeper(d, 'keeper.sock', (req, c) => {
      c.write(`${JSON.stringify(req.op === 'children' ? { ok: true, children } : { ok: false, error: `unknown op ${String(req.op)}` })}\n`)
    })
    const held = process.platform === 'win32' ? ((await request(sock, { op: 'children' })) as { children: unknown }).children : await heldChildren(d)
    expect(held).toEqual(children)
  })

  it('waitFor returns the first truthy value, counts a throw as not yet, and gives undefined at the limit', async () => {
    let n = 0
    expect(await waitFor(() => {
      if (++n < 3) throw new Error('not there yet')
      return 'up'
    }, 5_000 * SLOW, 5)).toBe('up')
    expect(await waitFor(() => false, 50, 5)).toBeUndefined()
  })

  it('alive: this process is, a process that exists but may not be signalled is, no pid is not', () => {
    expect(alive(process.pid)).toBe(true)
    expect(alive(process.platform === 'win32' ? 4 : 1)).toBe(true)
    expect(alive(0)).toBe(false)
  })
})
