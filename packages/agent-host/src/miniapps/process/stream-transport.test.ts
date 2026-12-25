import { PassThrough } from 'node:stream'
import { ProtocolError } from '@modelcontextprotocol/client'
import { describe, expect, it } from 'vitest'
import { ANSWER_LIMIT, ANSWER_LIMIT_BYTES, SKIP_LIMIT_BYTES, isTooLarge } from './large-answer.js'
import { StreamTransport } from './stream-transport.js'

const MIB = 1024 * 1024
const MIB_OVER = ANSWER_LIMIT_BYTES / MIB + 1
const filler = Buffer.alloc(MIB, 0x61)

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
    const write = (b: Buffer) => {
      try {
        out.emit('data', b)
      } catch (e) {
        thrown.push(e)
      }
    }
    write(Buffer.from('{"note":"a log line written to stdout'))
    for (let i = 0; i < MIB_OVER; i++) write(filler)
    expect(thrown).toEqual([])
    expect(closed).toBe(1)
    expect(errors).toHaveLength(1)
    expect(broken).toHaveLength(1)
    expect(broken[0]).toContain('its connection was closed')
    expect(broken[0]).toContain('{\\"note\\":\\"a log line written to stdout')
    write(Buffer.from('{"jsonrpc":"2.0","method":"x"}\n'))
    expect([errors.length, closed]).toEqual([1, 1])
  })
})

describe('an app that mixes a log line into stdout', () => {
  it('keeps the connection open past one line that is JSON but no message: it is reported, and the next whole message still arrives', async () => {
    const out = new PassThrough()
    const t = new StreamTransport(out, new PassThrough())
    const errors: Error[] = []
    const messages: unknown[] = []
    let closed = 0
    t.onerror = (e) => errors.push(e)
    t.onmessage = (m) => messages.push(m)
    t.onclose = () => closed++
    await t.start()
    out.emit('data', Buffer.from('{"level":"info"}\n{"jsonrpc":"2.0","method":"x"}\n'))
    expect(errors).toHaveLength(1)
    expect(messages).toEqual([{ jsonrpc: '2.0', method: 'x' }])
    expect(closed).toBe(0)
  })
})

const next = '{"jsonrpc":"2.0","method":"x"}\n'
const refused = (id: string | number) => ({ jsonrpc: '2.0', id, error: { code: -32050, message: `The answer is over ${ANSWER_LIMIT}, the most one answer may hold.` } })

async function reading() {
  const out = new PassThrough()
  const seen = { messages: [] as unknown[], broken: [] as string[] }
  const t = new StreamTransport(out, new PassThrough(), { onBroken: (why) => seen.broken.push(why) })
  t.onmessage = (m) => seen.messages.push(m)
  await t.start()
  const write = (...parts: (string | Buffer)[]) => parts.forEach((p) => out.emit('data', Buffer.from(p)))
  const writeLarge = (start: string, end: string, mib = MIB_OVER) => {
    write(start)
    for (let i = 0; i < mib; i++) out.emit('data', filler)
    write(end)
  }
  return { ...seen, write, writeLarge }
}

describe('an answer past the limit', () => {
  it.each([
    ['last', '{"result":{"text":"', '"},"jsonrpc":"2.0","id":7}\n', 7],
    ['last but the version', '{"result":{"text":"', '"},"id":7,"jsonrpc":"2.0"}\r\n', 7],
    ['first', '{"jsonrpc":"2.0","id":7,"result":{"text":"', '"}}\n', 7],
    ['first, spaced, on an error', '{ "id": 7, "jsonrpc": "2.0", "error": {"code":1,"message":"', '"}}\n', 7],
    ['last, after others in its content', '{"result":{"id":1,"text":"\\"id\\":2,', ',\\"id\\":3}","more":{"a":0,"id":4}},"jsonrpc":"2.0","id":7}\n', 7],
    ['first, with another closing its content', '{"jsonrpc":"2.0","id":7,"result":{"text":"', '","id":4}}\n', 7],
    ['a string', '{"result":{"text":"', '"},"jsonrpc":"2.0","id":"a\\"7"}\n', 'a"7'],
  ])('is refused under its own id, and the next message arrives: id %s', async (_where, start, end, id) => {
    const r = await reading()
    r.writeLarge(start, end)
    r.write(next)
    expect(r.messages).toEqual([refused(id), { jsonrpc: '2.0', method: 'x' }])
    expect(r.broken).toEqual([])
  })

  it('is refused the same when chunks split its start and its end, and the last one holds the start of the next message', async () => {
    const r = await reading()
    r.write('{"res', 'ult":{"te', 'xt":"')
    r.writeLarge('', '"},"jsonrpc":"2.0","i')
    r.write(`d":7}\n${next.slice(0, 9)}`, next.slice(9))
    expect(r.messages).toEqual([refused(7), { jsonrpc: '2.0', method: 'x' }])
  })

  it('starts one byte past the limit, its newline counted', async () => {
    const line = (bytes: number) => {
      const [start, end] = ['{"result":{"text":"', '"},"jsonrpc":"2.0","id":7}\n']
      return start + 'a'.repeat(bytes - start.length - end.length) + end
    }
    const r = await reading()
    r.write(line(ANSWER_LIMIT_BYTES), line(ANSWER_LIMIT_BYTES + 1))
    expect(r.messages).toEqual([expect.objectContaining({ id: 7, result: expect.anything() as unknown }), refused(7)])
  })

  it.each([
    ['never ends', '{"result":{"text":"', '', SKIP_LIMIT_BYTES / MIB + 1],
    ['ends with an id that is no JSON number', '{"result":{"text":"', '"},"jsonrpc":"2.0","id":007}\n', MIB_OVER],
    ['ends with an id that is no JSON string', '{"result":{"text":"', '"},"jsonrpc":"2.0","id":"\\q"}\n', MIB_OVER],
    ['ends with an id of its content alone', '{"jsonrpc":"2.0","result":{"text":"', '","id":4}}\n', MIB_OVER],
  ])('closes the connection when it %s', async (_how, start, end, mib) => {
    const r = await reading()
    r.writeLarge(start, end, mib)
    r.write(next)
    expect(r.messages).toEqual([])
    expect(r.broken).toHaveLength(1)
  })

  it('is told from a request that ends with an id: that one closes the connection', async () => {
    const r = await reading()
    r.writeLarge('{"method":"m","params":{"text":"', '"},"jsonrpc":"2.0","id":7}\n')
    expect(r.messages).toEqual([])
    expect(r.broken).toHaveLength(1)
  })
})

describe('an error a mini app answers with itself', () => {
  it('is never taken for the limit, whatever its code', () => {
    const { code, message } = refused(7).error
    expect(isTooLarge(new ProtocolError(code, message))).toBe(true)
    expect(isTooLarge(new ProtocolError(code, 'quota exhausted'))).toBe(false)
  })
})
