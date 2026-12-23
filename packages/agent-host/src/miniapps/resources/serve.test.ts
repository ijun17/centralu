import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResourceDoor } from './port.js'
import { serveResources } from './serve.js'

const door: ResourceDoor = { projects: () => [], sessions: () => ({}), transcript: () => null, git: async () => null, listen: () => () => {} }

let server: McpServer
let client: InMemoryTransport
let sent: string[]

beforeEach(async () => {
  server = new McpServer({ name: 'broker', version: '0' }, { capabilities: { resources: { subscribe: true } } })
  sent = []
})
afterEach(() => server.close())

describe('the notices on the wire', () => {
  it('wait for the one before them, and go out once each after it', async () => {
    const updated = serveResources(server, door, 'modern')
    let taken: () => void = () => {}
    vi.spyOn(server.server, 'sendResourceUpdated').mockImplementation(({ uri }) => {
      sent.push(uri)
      return new Promise<void>((done) => (taken = done))
    })
    for (let i = 0; i < 100; i++) for (const uri of ['a', 'b']) updated(uri)
    expect(sent).toEqual(['a'])
    taken()
    await vi.waitFor(() => expect(sent).toEqual(['a', 'b']))
    taken()
    await vi.waitFor(() => expect(sent).toEqual(['a', 'b', 'a']))
  })

  it('reach a client of the older protocol only between its subscribe and its unsubscribe', async () => {
    const updated = serveResources(server, door, 'legacy')
    const [here, there] = InMemoryTransport.createLinkedPair()
    client = here
    const answered = new Map<unknown, () => void>()
    client.onmessage = (m) => {
      if ('method' in m && m.method === 'notifications/resources/updated') sent.push(String(m.params?.uri))
      else if ('id' in m) answered.get(m.id)?.()
    }
    await client.start()
    await server.connect(there)
    let id = 0
    const ask = (method: string, params: Record<string, unknown>) =>
      new Promise<void>((done) => {
        answered.set(++id, done)
        void client.send({ jsonrpc: '2.0', id, method, params })
      })
    await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'old', version: '0' } })
    updated('a')
    await ask('resources/subscribe', { uri: 'a' })
    updated('a')
    updated('b')
    await ask('resources/subscribe', { uri: 'b' })
    await ask('resources/unsubscribe', { uri: 'a' })
    updated('a')
    updated('b')
    await ask('ping', {})
    expect(sent).toEqual(['a', 'b'])
  })
})
