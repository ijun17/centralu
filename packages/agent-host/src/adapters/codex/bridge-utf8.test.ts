import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { bridgePath } from '../bridge-path.js'
import { eventually, quietFor, SLOW } from '../../../../../tooling/test-timing.js'

let wss: WebSocketServer | null = null
let child: ChildProcessWithoutNullStreams | null = null

afterEach(async () => {
  child?.kill()
  child = null
  await new Promise<void>((r) => (wss ? wss.close(() => r()) : r()))
  wss = null
})

describe('the Codex bridge reading its stdin', () => {
  it('keeps a Korean character that straddles two chunks', async () => {
    const seen: unknown[] = []
    wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    wss.on('connection', (ws: WebSocket) => {
      ws.on('message', (raw) => {
        const f = JSON.parse(String(raw)) as { kind: string; id?: string; params?: { args?: unknown } }
        if (f.kind === 'hello') return void ws.send(JSON.stringify({ kind: 'hello_ok', protocolVersion: 1, currentSeq: 0 }))
        seen.push(f.params?.args)
        ws.send(JSON.stringify({ kind: 'res', id: f.id, ok: true, result: { text: 'done' } }))
      })
    })
    await new Promise<void>((r) => wss!.once('listening', () => r()))
    const port = (wss.address() as { port: number }).port

    child = spawn(process.execPath, [bridgePath()], {
      env: { ...process.env, CC_HOST_URL: `ws://127.0.0.1:${port}`, CC_BRIDGE_TOKEN: 't', CC_SESSION_ID: 's1' },
    })
    const got: { id: number; result?: { isError: boolean } }[] = []
    let out = ''
    child.stdout.on('data', (d) => {
      out += String(d)
      for (let nl = out.indexOf('\n'); nl >= 0; nl = out.indexOf('\n')) {
        const line = out.slice(0, nl)
        out = out.slice(nl + 1)
        if (line.trim()) got.push(JSON.parse(line))
      }
    })

    const answered = async (id: number) => {
      await eventually(() => got.some((m) => m.id === id), 8_000)
      return got.find((m) => m.id === id)!
    }
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`)
    await answered(1)

    const line = Buffer.from(
      `${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'send_message', arguments: { text: '한국어' } } })}\n`,
    )
    const cut = line.indexOf(Buffer.from('한')) + 1
    child.stdin.write(line.subarray(0, cut))
    await quietFor(150)
    child.stdin.write(line.subarray(cut))

    expect((await answered(7)).result?.isError).toBe(false)
    expect(seen).toEqual([{ text: '한국어' }])
  }, 20_000 * SLOW)
})

async function initializeResult(instructions?: string): Promise<Record<string, unknown>> {
  const env: NodeJS.ProcessEnv = { ...process.env, CC_HOST_URL: 'ws://127.0.0.1:9', CC_BRIDGE_TOKEN: 't', CC_SESSION_ID: 's1', CC_INSTRUCTIONS: instructions }
  child = spawn(process.execPath, [bridgePath()], { env })
  const stdout = child.stdout
  const answer = new Promise<Record<string, unknown>>((resolve) => {
    let out = ''
    stdout.on('data', (d) => {
      out += String(d)
      const nl = out.indexOf('\n')
      if (nl >= 0) resolve((JSON.parse(out.slice(0, nl)) as { result: Record<string, unknown> }).result)
    })
  })
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })}\n`)
  const result = await answer
  child.kill()
  return result
}

describe("the bridge's initialize answer", () => {
  it('carries the instructions it was started with, and none when it was started with none', async () => {
    const told = await initializeResult('Use mail to reach the parent.')
    expect(told).toMatchObject({ serverInfo: { name: 'centralu' }, capabilities: { tools: {} }, instructions: 'Use mail to reach the parent.' })
    expect(await initializeResult()).not.toHaveProperty('instructions')
  }, 10_000 * SLOW)
})
