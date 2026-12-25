import { afterEach, describe, expect, it } from 'vitest'
import { nextPort, OwnPort, PORTS_TRIED, type AskAround } from './own-port.js'
import { HostServer, type HostServerOptions } from './server.js'

const open: HostServer[] = []
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.close()))
})

function host(port: number, nextPorts?: HostServerOptions['nextPorts']): HostServer {
  const h = new HostServer({ rights: new Map(), port, token: 'tok', servedBy: 'serve', nextPorts, onRpc: async () => ({}) })
  open.push(h)
  return h
}

const holds = (port: number) => host(port).listen().then(() => true, () => false)

async function freeRun(length: number): Promise<number> {
  for (let first = 12_000 + Math.floor(Math.random() * 6000); first < 19_900; first += length) {
    const free = await Promise.all(Array.from({ length }, (_, i) => holds(first + i)))
    await Promise.all(open.splice(0).map((s) => s.close()))
    if (free.every(Boolean)) return first
  }
  throw new Error('no run of free ports')
}

const relay: AskAround = async (url) => ({ said: await (await fetch(url)).text() })

describe('the port a served host listens on (#2699)', () => {
  it('two hosts started at once with one first port both listen, each on its own', async () => {
    const first = await freeRun(2)
    const got = await Promise.all([host(first, { around: null }).listen(), host(first, { around: null }).listen()])
    expect(got.sort()).toEqual([first, first + 1])
  })

  it('a port the person gave is not left for another', async () => {
    const first = await freeRun(1)
    await host(first).listen()
    await expect(host(first).listen()).rejects.toThrow(`Port ${first} is already in use.`)
  })

  it('says how many ports it tried once none is left', async () => {
    const first = await freeRun(PORTS_TRIED)
    for (let i = 0; i < PORTS_TRIED; i++) expect(await holds(first + i)).toBe(true)
    await expect(host(first, { around: null }).listen()).rejects.toThrow(`Port ${first} is already in use, and so are the ${PORTS_TRIED - 1} above it.`)
  })

  it('stays within its ports and below 20000', () => {
    const tried = (first: number) => {
      const ports: number[] = []
      for (let p: number | null = first; p !== null; p = nextPort(first, p)) ports.push(p)
      return ports
    }
    expect(tried(17_000)).toEqual(Array.from({ length: PORTS_TRIED }, (_, i) => 17_000 + i))
    expect(tried(19_998)).toEqual([19_998, 19_999])
    expect(tried(19_999)).toEqual([19_999])
    expect(tried(25_000)).toEqual([25_000])
    expect(tried(65_535)).toEqual([65_535])
  })
})

describe('a port Windows holds, seen from WSL (#2699)', () => {
  const opens = (port: number) =>
    new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`)
      ws.addEventListener('open', () => resolve(true))
      ws.addEventListener('error', () => resolve(false))
    })

  it('is left for the next one, and no window is let in before the port is settled', async () => {
    const first = await freeRun(2)
    const early: boolean[] = []
    const around: AskAround = async (url, ...within) => {
      early.push(await opens(Number(new URL(url).port)))
      return new URL(url).port === String(first) ? { said: 'another host' } : relay(url, ...within)
    }
    expect(await host(first, { around }).listen()).toBe(first + 1)
    expect(early).toEqual([false, false])
    expect(await opens(first + 1)).toBe(true)
    expect(await holds(first)).toBe(true)
  })

  it('is told by an answer that only the host asking could give, and only while it asks', async () => {
    const first = await freeRun(1)
    const seen: number[] = []
    let asked = ''
    const around: AskAround = async (url, ...within) => {
      asked = url
      const base = `http://127.0.0.1:${first}`
      const word = new URL(url).pathname.slice(1)
      for (const other of [base, `${base}/${word.slice(1)}`, `${base}/${word}x`, `${base}/${word}/more`]) seen.push((await fetch(other)).status)
      seen.push((await fetch(url, { method: 'POST' })).status)
      const heard = await relay(url, ...within)
      expect(heard).not.toEqual({ said: word })
      return heard
    }
    expect(await host(first, { around }).listen()).toBe(first)
    expect(seen).toEqual([404, 404, 404, 404, 404])
    expect((await fetch(asked)).status).toBe(404)
  })

  it('waits for the relay to come up, and keeps the port when none does or Windows cannot be asked', async () => {
    const own = new OwnPort(undefined)
    const over = async (heard: 'nobody' | 'silent' | 'cannot ask', slow = false) => {
      let at = 0
      const kept = await own.isOwn(1, async (_url, answerMs, withinMs) => ((at += slow ? withinMs : answerMs), heard), () => at)
      expect(at).toBeLessThanOrEqual(3000)
      return kept
    }
    expect([await over('nobody'), await over('silent'), await over('cannot ask'), await over('nobody', true)]).toEqual([true, false, true, true])
    const heard: ('silent' | 'nobody')[] = ['silent', 'nobody']
    let at = 0
    expect(await own.isOwn(1, async () => ((at += 1500), heard.shift()!), () => at)).toBe(false)
    let asks = 0
    const late: AskAround = async (url) => {
      if (++asks < 2) return 'nobody'
      const answer = await own.page(new URL(url).pathname.slice(1), '/')
      return { said: String(answer?.body) }
    }
    expect([await own.isOwn(1, late), asks]).toEqual([true, 2])
  })
})
