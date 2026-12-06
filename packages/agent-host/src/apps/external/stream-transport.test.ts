import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { StreamTransport } from './stream-transport.js'

// #2680: an app that wrote more than the read buffer takes with no newline threw in a stream handler, and that ended the host
describe('an app line past the read buffer’s ceiling', () => {
  it('fails that one connection, said with the line’s first bytes, and nothing is thrown out of the stream', async () => {
    const out = new PassThrough()
    const broken: string[] = []
    const t = new StreamTransport(out, new PassThrough(), { onBroken: (why) => broken.push(why) })
    const errors: Error[] = []
    let closed = 0
    t.onerror = (e) => errors.push(e)
    t.onclose = () => closed++
    await t.start()
    const thrown: unknown[] = []
    // A throw in a 'data' handler surfaces as the stream's emit throwing, which in the host had no catch above it
    const write = (b: Buffer) => {
      try {
        out.emit('data', b)
      } catch (e) {
        thrown.push(e)
      }
    }
    write(Buffer.from('{"note":"a log line written to stdout'))
    for (let i = 0; i < 11; i++) write(Buffer.alloc(1024 * 1024, 0x61))
    expect(thrown).toEqual([])
    expect(closed).toBe(1)
    expect(errors).toHaveLength(1)
    expect(broken).toHaveLength(1)
    expect(broken[0]).toContain('its connection was closed')
    expect(broken[0]).toContain('{\\"note\\":\\"a log line written to stdout')
    // What comes after the break is not read
    write(Buffer.from('{"jsonrpc":"2.0","method":"x"}\n'))
    expect([errors.length, closed]).toEqual([1, 1])
  })
})
