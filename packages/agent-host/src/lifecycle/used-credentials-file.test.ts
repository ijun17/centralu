import { describe, expect, it } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { credentialCheck, credentialsReport, encodeUsedRecord, parseUsedRecords, UsedCredentials, usedEvent, verifierOf, WITHDRAWN_KEPT_MS, type FullCredential, type KeyCredential, type UsedRecord } from './serve-credentials.js'
import { linkPublicKeyOf } from '../transport/link-keys.js'
import { UsedCredentialsFile, usedCredentialsPath } from './used-credentials-file.js'
import type { Os } from '../os/port.js'
import { memoryOs } from '../os/memory.js'
import { DAY_MS } from '../kernel/time-constants.js'

const c = (id: string, label: string, o: Partial<FullCredential> = {}): FullCredential => ({ id, label, verifier: verifierOf(id), created: 1, replaced: false, ...o })
const hubKey = (): string => linkPublicKeyOf(generateKeyPairSync('ed25519').privateKey)!.text
const k = (id: string, label: string, publicKey: string, o: Partial<KeyCredential> = {}): KeyCredential => ({ id, label, publicKey, created: 1, ...o })
const idOf = (n: number): string => n.toString(16).padStart(8, '0')
const recordOf = (n: number, o: Partial<UsedRecord> = {}): UsedRecord => ({ id: idOf(n), verifier: verifierOf(idOf(n)), label: 'x', created: n, replaced: false, ...o })

function counted(os: Os) {
  const read = { bytes: 0 }
  const files = new Proxy(os.files, {
    get(target, key) {
      const value = Reflect.get(target, key, target) as unknown
      if (typeof value !== 'function') return value
      const fn = value as (...a: unknown[]) => unknown
      if (key === 'readSync') {
        return (...a: unknown[]) => {
          const n = fn.apply(target, a) as number
          read.bytes += n
          return n
        }
      }
      if (key === 'readFileSync') {
        return (...a: unknown[]) => {
          const out = fn.apply(target, a) as { length: number }
          read.bytes += out.length
          return out
        }
      }
      return fn.bind(target)
    },
  })
  return { os: new Proxy(os, { get: (target, key) => (key === 'files' ? files : Reflect.get(target, key, target)) }), read }
}

describe.each(['posix', 'windows'] as const)('the record of used full credentials, kept in a file (#1712), on %s', (family) => {
  function folder() {
    const os = memoryOs({ as: family })
    const dir = os.paths.path.join(os.env.home, 'data')
    os.files.mkdirSync(dir, { recursive: true })
    const serveState = os.paths.path.join(dir, 'serve.json')
    const file = usedCredentialsPath(serveState, os)
    const said: string[] = []
    const host = (max?: number, osOf: Os = os) => {
      const used = new UsedCredentials(max)
      const store = new UsedCredentialsFile(file, used, osOf, max, (l) => said.push(l))
      store.load()
      return {
        used,
        store,
        hello: (cred: FullCredential | KeyCredential) => {
          const first = used.saw(cred)
          if (first) store.add(first)
          return first
        },
      }
    }
    return { os, serveState, file, host, said }
  }

  it('is written at the first use, so a host that starts again reports it as gone once the file no longer names it', () => {
    const f = folder()
    f.host().hello(c('aaaaaaaa', 'x'))
    const again = f.host()
    expect(credentialsReport(f.serveState, () => JSON.stringify({ v: 2, key: 'k', full: [] }), again.used).credentials).toEqual([
      { id: 'aaaaaaaa', label: 'x', created: 1, replaced: false, gone: true },
    ])
  })

  it('counts a credential once, in memory and in the file, however often it says hello and across a restart', () => {
    const f = folder()
    const first = f.host()
    expect(first.hello(c('aaaaaaaa', 'x'))).not.toBeNull()
    expect(first.hello(c('aaaaaaaa', 'x'))).toBeNull()
    const again = f.host()
    expect(again.hello(c('aaaaaaaa', 'x'))).toBeNull()
    expect(f.os.files.readFileSync(f.file, 'utf8').trim().split('\n')).toHaveLength(1)
    expect(again.used.gone([])).toHaveLength(1)
    expect(again.hello(c('aaaaaaaa', 'y', { verifier: verifierOf('other') }))).not.toBeNull()
    expect(f.host().used.gone([])).toHaveLength(2)
  })

  it('does not write the launcher’s own one-call credential, and keeps the verifier but never a credential', () => {
    const f = folder()
    const h = f.host()
    expect(h.hello(c('aaaaaaaa', 'handover', { via: 'handover' }))).toBeNull()
    expect(f.os.files.existsSync(f.file)).toBe(false)
    h.hello(c('bbbbbbbb', 'x'))
    expect(f.os.files.readFileSync(f.file, 'utf8')).toContain(verifierOf('bbbbbbbb'))
  })

  it('skips a line cut short by a stop and one written by hand, and keeps the rest', () => {
    const good = encodeUsedRecord({ id: 'aaaaaaaa', verifier: verifierOf('a'), label: 'x', created: 1, replaced: false })
    const lines = [good, '{"v":1,"id":"bbbbbbbb","verifier":"abc', 'not json', `{"v":1,"id":"zz","label":"x","verifier":"${verifierOf('b')}"}`, `{"v":2,"id":"cccccccc","label":"x","verifier":"${verifierOf('b')}"}`]
    expect(parseUsedRecords(lines.join('\n')).map((r) => r.id)).toEqual(['aaaaaaaa'])
  })

  it('starts empty, and says why, when the file cannot be read; a host before this one wrote none', () => {
    const f = folder()
    expect(f.host().used.gone([])).toEqual([])
    expect(f.said).toEqual([])
    f.os.files.mkdirSync(f.file)
    expect(f.host().used.gone([])).toEqual([])
    expect(f.said.join()).toContain('cannot be read')
  })

  it('lets the hello go on when the record cannot be written, and says so', () => {
    const f = folder()
    f.os.files.mkdirSync(f.file)
    const h = f.host()
    expect(() => h.hello(c('aaaaaaaa', 'x'))).not.toThrow()
    expect(f.said.join()).toContain('could not be written down')
    expect(h.used.gone([])).toHaveLength(1)
  })

  it('keeps at most what the memory keeps, the oldest dropped, and rewrites a file that grew far past it', () => {
    const f = folder()
    const h = f.host(2)
    for (const id of ['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd', 'eeeeeeee', 'ffffffff', '11111111', '22222222', '33333333']) h.hello(c(id, 'x'))
    expect(f.os.files.readFileSync(f.file, 'utf8').trim().split('\n').length).toBeLessThanOrEqual(3)
    expect(f.host(2).used.records().map((r) => r.id)).toEqual(['22222222', '33333333'])
  })

  it.each([
    ['', false],
    [', and a scanner holds it so removing it fails too', true],
  ])('a rewrite whose temp file could not be written (a full disk leaves it part written) says the write failed%s', (_why, held) => {
    const f = folder()
    const files = new Proxy(f.os.files, {
      get(target, key) {
        const value = Reflect.get(target, key, target) as unknown
        if (key === 'rmSync' && held) return () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) }
        if (key !== 'writeFileSync') return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
        return (path: string, data: string, options?: object) => {
          if (!path.endsWith('.tmp')) return target.writeFileSync(path, data, options)
          target.writeFileSync(path, data.slice(0, 5), options)
          throw Object.assign(new Error('no space left'), { code: 'ENOSPC' })
        }
      },
    })
    const h = f.host(2, new Proxy(f.os, { get: (target, key) => (key === 'files' ? files : Reflect.get(target, key, target)) }))
    for (const id of ['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd', 'eeeeeeee', 'ffffffff', '11111111', '22222222', '33333333']) h.hello(c(id, 'x'))
    expect(f.said.join()).toContain('could not be shortened (ENOSPC)')
    expect(f.os.files.readdirSync(f.os.paths.path.dirname(f.file)).filter((n) => n.endsWith('.tmp')).length).toBe(held ? 1 : 0)
    expect(parseUsedRecords(f.os.files.readFileSync(f.file, 'utf8')).length).toBe(9)
  })

  it('writes a first use without reading the file back, and counts its line where it stands (#1715 recheck: the read-back cost milliseconds on Windows)', () => {
    const f = folder()
    const { os, read } = counted(f.os)
    const h = f.host(256, os)
    for (let i = 1; i <= 3; i++) h.hello(c(idOf(i), 'x'))
    read.bytes = 0
    expect(h.hello(c(idOf(4), 'x'))).not.toBeNull()
    expect(read.bytes).toBe(0)
    h.store.refresh()
    expect(read.bytes).toBe(0)
    const line = encodeUsedRecord(recordOf(5))
    f.os.files.appendFileSync(f.file, line)
    h.store.refresh()
    h.store.refresh()
    expect(read.bytes).toBe(line.length)
    expect(h.used.records().map((r) => r.id)).toEqual([1, 2, 3, 4, 5].map(idOf))
    expect(f.host().used.records().map((r) => r.id)).toEqual([1, 2, 3, 4, 5].map(idOf))
  })

  it('leaves its line to the next report when the file is not as long as what was read: another host wrote first, the file was replaced, or it ends in a cut line', () => {
    const f = folder()
    const mine = f.host()
    const other = f.host()
    other.hello(c(idOf(1), 'x'))
    mine.hello(c(idOf(2), 'x'))
    mine.store.refresh()
    expect(mine.used.records().map((r) => r.id)).toEqual([idOf(1), idOf(2)])
    mine.store.refresh()
    expect(mine.used.records().map((r) => r.id)).toEqual([idOf(1), idOf(2)])
    const tmp = `${f.file}.other`
    f.os.files.writeFileSync(tmp, f.os.files.readFileSync(f.file, 'utf8'))
    f.os.files.renameSync(tmp, f.file)
    mine.hello(c(idOf(3), 'x'))
    mine.store.refresh()
    expect(f.host().used.records().map((r) => r.id)).toEqual([idOf(1), idOf(2), idOf(3)])
    expect(mine.used.records().map((r) => r.id)).toEqual([idOf(1), idOf(2), idOf(3)])
    f.os.files.appendFileSync(f.file, '{"v":1,"id":"cc')
    mine.hello(c(idOf(4), 'x'))
    mine.store.refresh()
    expect(f.host().used.records().map((r) => r.id)).toEqual([1, 2, 3, 4].map(idOf))
  })

  it('does not skip a line another host adds in the moment between the length it saw and its write', () => {
    const f = folder()
    const foreign = encodeUsedRecord(recordOf(1))
    const files = new Proxy(f.os.files, {
      get(target, key) {
        const value = Reflect.get(target, key, target) as unknown
        if (key === 'writeSync') {
          return (fd: number, data: string | Uint8Array) => {
            target.appendFileSync(f.file, foreign)
            return (value as (fd: number, data: string | Uint8Array) => number).call(target, fd, data)
          }
        }
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
      },
    })
    const os = new Proxy(f.os, { get: (target, key) => (key === 'files' ? files : Reflect.get(target, key, target)) })
    const h = f.host(256, os)
    h.hello(c(idOf(2), 'x'))
    h.store.refresh()
    expect(h.used.records().map((r) => r.id)).toEqual([idOf(1), idOf(2)])
    expect(f.host().used.records().map((r) => r.id)).toEqual([idOf(1), idOf(2)])
  })

  it('shortens a file that grows past what is kept even when no report ever reads it', () => {
    const f = folder()
    const mine = f.host(2)
    const other = f.host(2)
    for (let i = 1; i <= 12; i++) {
      other.hello(c(idOf(100 + i), 'y'))
      mine.hello(c(idOf(i), 'x'))
    }
    expect(f.os.files.readFileSync(f.file, 'utf8').trim().split('\n').length).toBeLessThan(24)
  })

  it('takes in a line another host of the folder wrote since it started, at its next report', () => {
    const f = folder()
    const mine = f.host()
    const other = f.host()
    other.hello(c('aaaaaaaa', 'x'))
    expect(mine.used.gone([])).toEqual([])
    const store = new UsedCredentialsFile(f.file, mine.used, f.os, 256, () => {})
    store.refresh()
    expect(mine.used.gone([]).map((g) => g.id)).toEqual(['aaaaaaaa'])
    store.refresh()
    expect(mine.used.ids()).toEqual(['aaaaaaaa'])
  })

  it('reads the lines a later build adds after these, whatever else they hold', () => {
    const f = folder()
    f.host().hello(c('aaaaaaaa', 'x'))
    f.os.files.appendFileSync(f.file, `${JSON.stringify({ v: 1, id: 'bbbbbbbb', label: 'y', verifier: verifierOf('b'), created: 2, replaced: true, later: 'field' })}\n`)
    expect(f.host().used.records().map((r) => r.id)).toEqual(['aaaaaaaa', 'bbbbbbbb'])
  })

  it('holds the file’s newest records however often it is read, and a use made with no hub linked shows at every read and after a restart (more in the file than are kept)', () => {
    const f = folder()
    f.os.files.writeFileSync(f.file, Array.from({ length: 30 }, (_, i) => encodeUsedRecord(recordOf(i + 1))).join(''))
    const h = f.host(8)
    const ids = () => h.used.records().map((r) => Number.parseInt(r.id, 16))
    expect(ids()).toEqual([23, 24, 25, 26, 27, 28, 29, 30])
    for (let i = 0; i < 4; i++) {
      h.store.refresh()
      expect(ids()).toEqual([23, 24, 25, 26, 27, 28, 29, 30])
    }
    expect(h.hello(c(idOf(31), 'x'))).not.toBeNull()
    for (let i = 0; i < 4; i++) {
      h.store.refresh()
      expect(ids()).toEqual([24, 25, 26, 27, 28, 29, 30, 31])
      expect(h.used.gone([]).map((g) => g.id)).toContain(idOf(31))
    }
    h.hello(c(idOf(32), 'hub:test-0123abcd'))
    h.hello(c(idOf(33), 'window'))
    expect(f.os.files.readFileSync(f.file, 'utf8').trim().split('\n')).toHaveLength(8)
    for (let i = 0; i < 4; i++) {
      h.store.refresh()
      expect(ids()).toEqual([26, 27, 28, 29, 30, 31, 32, 33])
      expect(h.used.gone([]).map((g) => g.id)).toContain(idOf(31))
    }
    const again = f.host(8)
    expect(again.used.records().map((r) => r.id)).toContain(idOf(31))
    expect(again.used.ids()).toContain(idOf(31))
    expect(again.used.gone([]).map((g) => g.id)).toContain(idOf(31))
  })

  it('keeps a credential whose newest line is among the kept ones when an older line of it is far back', () => {
    const f = folder()
    const lines = [recordOf(1), ...Array.from({ length: 12 }, (_, i) => recordOf(i + 2)), recordOf(1)]
    f.os.files.writeFileSync(f.file, lines.map(encodeUsedRecord).join(''))
    const h = f.host(8)
    expect(h.used.ids()).toContain(idOf(1))
    expect(h.used.ids()).toHaveLength(8)
    expect(h.hello(c(idOf(1), 'x'))).toBeNull()
  })

  it('writes a newline first when the file ends in a line that was cut short, so the next record is not lost with it', () => {
    const f = folder()
    f.os.files.writeFileSync(f.file, `${encodeUsedRecord(recordOf(1))}{"v":1,"id":"bbbbbbbb","verif`)
    const h = f.host()
    expect(h.used.ids()).toEqual([idOf(1)])
    expect(h.hello(c(idOf(2), 'x'))).not.toBeNull()
    expect(h.used.ids()).toEqual([idOf(1), idOf(2)])
    expect(f.host().used.ids()).toEqual([idOf(1), idOf(2)])
    const g = folder()
    g.host().hello(c(idOf(1), 'x'))
    g.host().hello(c(idOf(2), 'x'))
    expect(g.os.files.readFileSync(g.file, 'utf8')).not.toMatch(/\n\n/)
    expect(g.os.files.readFileSync(g.file, 'utf8').split('\n')).toHaveLength(3)
  })

  it('reads a line cut short once it is finished, and not before', () => {
    const f = folder()
    const h = f.host()
    const line = encodeUsedRecord(recordOf(1))
    f.os.files.appendFileSync(f.file, line.slice(0, 30))
    h.store.refresh()
    expect(h.used.ids()).toEqual([])
    f.os.files.appendFileSync(f.file, line.slice(30))
    h.store.refresh()
    expect(h.used.ids()).toEqual([idOf(1)])
  })

  it('reads the lines another program appended once, and not again at every report', () => {
    const f = folder()
    const { os, read } = counted(f.os)
    const h = f.host(256, os)
    const foreign = Array.from({ length: 3000 }, (_, i) => encodeUsedRecord(recordOf(i + 1))).join('')
    f.os.files.appendFileSync(f.file, foreign)
    read.bytes = 0
    h.store.refresh()
    expect(read.bytes).toBeGreaterThanOrEqual(foreign.length)
    expect(read.bytes).toBeLessThan(foreign.length + 1024)
    read.bytes = 0
    for (let i = 0; i < 5; i++) h.store.refresh()
    expect(read.bytes).toBe(0)
    f.os.files.appendFileSync(f.file, encodeUsedRecord(recordOf(3001)))
    read.bytes = 0
    h.store.refresh()
    expect(read.bytes).toBeLessThan(400)
    expect(h.used.records().at(-1)?.id).toBe(idOf(3001))
  })

  it('takes at most a set size of new lines at a read, the newest, and says so', () => {
    const f = folder()
    const used = new UsedCredentials()
    const h = new UsedCredentialsFile(f.file, used, f.os, 256, (l) => f.said.push(l), 2048)
    f.os.files.writeFileSync(f.file, Array.from({ length: 200 }, (_, i) => encodeUsedRecord(recordOf(i + 1))).join(''))
    h.load()
    const ids = used.records().map((r) => Number.parseInt(r.id, 16))
    expect(ids.at(-1)).toBe(200)
    expect(ids.length).toBeGreaterThan(5)
    expect(ids.length).toBeLessThan(15)
    expect(ids[0]).toBeGreaterThan(180)
    expect(f.said.join()).toContain('are taken in, the rest is skipped')
    f.os.files.appendFileSync(f.file, encodeUsedRecord(recordOf(201)))
    h.refresh()
    expect(used.records().at(-1)?.id).toBe(idOf(201))
    expect(f.said).toHaveLength(1)
  })

  it('reads a file that was replaced or made shorter from its start', () => {
    const f = folder()
    const h = f.host(8)
    for (let i = 1; i <= 5; i++) f.os.files.appendFileSync(f.file, encodeUsedRecord(recordOf(i)))
    h.store.refresh()
    expect(h.used.ids()).toHaveLength(5)
    f.os.files.writeFileSync(f.file, encodeUsedRecord(recordOf(9)))
    h.store.refresh()
    expect(h.used.ids()).toContain(idOf(9))
    f.os.files.rmSync(f.file)
    h.store.refresh()
    f.os.files.writeFileSync(f.file, encodeUsedRecord(recordOf(10)))
    h.store.refresh()
    expect(h.used.ids()).toContain(idOf(10))
  })

  it('notes a withdrawn credential when it first finds it so, keeps that across a restart, and drops the record 7 days after, from memory and the file', () => {
    const f = folder()
    const h = f.host()
    h.hello(c(idOf(1), 'x'))
    h.hello(c(idOf(2), 'y'))
    const held = [{ id: idOf(2), verifier: verifierOf(idOf(2)) }]
    const t0 = Date.UTC(2026, 5, 1)
    h.store.settle(held, t0)
    expect(f.os.files.readFileSync(f.file, 'utf8')).toContain(`"goneAt":${t0}`)
    expect(h.used.ids()).toEqual([idOf(1), idOf(2)])
    let restarted = f.host()
    restarted.store.settle(held, t0 + 3 * DAY_MS)
    expect(restarted.used.ids()).toEqual([idOf(1), idOf(2)])
    restarted = f.host()
    restarted.store.settle(held, t0 + WITHDRAWN_KEPT_MS - 1)
    expect(restarted.used.ids()).toEqual([idOf(1), idOf(2)])
    restarted.store.settle(held, t0 + WITHDRAWN_KEPT_MS)
    expect(restarted.used.ids()).toEqual([idOf(2)])
    expect(restarted.used.gone(held)).toEqual([])
    expect(f.os.files.readFileSync(f.file, 'utf8')).not.toContain(idOf(1))
    expect(f.host().used.ids()).toEqual([idOf(2)])
  })

  it('forgets the note of a credential that serve.json names again, so a later withdrawal starts a new week and is reported, also after a restart', () => {
    const f = folder()
    const h = f.host()
    h.hello(c(idOf(1), 'x'))
    const t0 = Date.UTC(2026, 5, 1)
    const named = [{ id: idOf(1), verifier: verifierOf(idOf(1)) }]
    h.store.settle([], t0)
    h.store.settle(named, t0 + 3 * DAY_MS)
    h.store.settle([], t0 + 9 * DAY_MS)
    expect(h.used.ids()).toEqual([idOf(1)])
    expect(h.used.gone([]).map((g) => g.id)).toEqual([idOf(1)])
    expect(f.os.files.readFileSync(f.file, 'utf8')).toContain(`"goneAt":${t0 + 9 * DAY_MS}`)
    const restarted = f.host()
    restarted.store.settle([], t0 + 9 * DAY_MS + WITHDRAWN_KEPT_MS - 1)
    expect(restarted.used.ids()).toEqual([idOf(1)])
    restarted.store.settle([], t0 + 9 * DAY_MS + WITHDRAWN_KEPT_MS)
    expect(restarted.used.ids()).toEqual([])
    const g = folder()
    const first = g.host()
    first.hello(c(idOf(1), 'x'))
    first.store.settle([], t0)
    first.store.settle(named, t0 + 3 * DAY_MS)
    const second = g.host()
    expect(second.used.records()).toEqual([{ id: idOf(1), verifier: verifierOf(idOf(1)), label: 'x', created: 1, replaced: false }])
    second.store.settle([], t0 + 9 * DAY_MS)
    expect(second.used.ids()).toEqual([idOf(1)])
  })

  it('notes nothing withdrawn while serve.json cannot be read, and never drops a credential still named', () => {
    const f = folder()
    const h = f.host()
    h.hello(c(idOf(1), 'x'))
    const settled: unknown[] = []
    credentialsReport(f.serveState, () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) }, h.used, undefined, (l) => settled.push(l))
    expect(settled).toEqual([])
    const named = JSON.stringify({ v: 2, key: 'k', full: [{ id: idOf(1), label: 'x', verifier: verifierOf(idOf(1)), created: 1 }] })
    const report = credentialsReport(f.serveState, () => named, h.used, undefined, (l) => h.store.settle(l, Date.now() + 365 * DAY_MS))
    expect(report.usedIds).toEqual([idOf(1)])
    expect(f.os.files.readFileSync(f.file, 'utf8')).not.toContain('goneAt')
  })
  it('records a key entry under its public key, writes the key and no verifier, and reports it as gone after a restart with the key and no check', () => {
    const f = folder()
    const key = hubKey()
    const first = f.host().hello(k('aaaaaaaa', 'hub:test-0123abcd', key))
    expect(first).toEqual({ id: 'aaaaaaaa', publicKey: key, label: 'hub:test-0123abcd', created: 1, replaced: false })
    const text = f.os.files.readFileSync(f.file, 'utf8')
    expect(text).toContain(key)
    expect(text).not.toContain('verifier')
    const again = f.host()
    const empty = () => JSON.stringify({ v: 2, key: 'k', full: [] })
    const report = credentialsReport(f.serveState, empty, again.used, 'bm9uY2Vub25jZQ')
    expect(report.credentials).toEqual([{ id: 'aaaaaaaa', label: 'hub:test-0123abcd', created: 1, replaced: false, gone: true, publicKey: key }])
    expect(report.usedUnderHubLabels).toEqual([{ id: 'aaaaaaaa', label: 'hub:test-0123abcd', created: 1, publicKey: key }])
    expect(report.usedIds).toEqual(['aaaaaaaa'])
  })

  it('reports no earlier key of a label once it has a newer one, though a build up to 0.1.0-beta.137 marked each as replacing the last', () => {
    const f = folder()
    const keys = [hubKey(), hubKey(), hubKey()]
    const marked = keys.map((publicKey, i) => ({ v: 1, id: idOf(i + 1), publicKey, label: 'hub:a', created: i, replaced: i > 0 }))
    f.os.files.writeFileSync(f.file, marked.map((r) => `${JSON.stringify(r)}\n`).join(''))
    const h = f.host()
    const [last] = marked.slice(-1)
    const serve = () => JSON.stringify({ v: 2, key: 'k', full: [], keys: [{ ...last, via: 'pair-key' }] })
    const report = credentialsReport(f.serveState, serve, h.used)
    expect(report.credentials).toEqual([{ id: last!.id, label: 'hub:a', created: 2, replaced: false, publicKey: last!.publicKey }])
    expect(h.used.gone([]).map((g) => g.id)).toEqual([last!.id])
  })

  it('keeps an id reused under another key apart, and a verifier entry of the same id apart from a key entry', () => {
    const f = folder()
    const [one, two] = [hubKey(), hubKey()]
    const h = f.host()
    expect(h.hello(k('aaaaaaaa', 'hub:a', one))).not.toBeNull()
    expect(h.hello(k('aaaaaaaa', 'hub:a', one))).toBeNull()
    expect(h.hello(k('aaaaaaaa', 'hub:a', two))).not.toBeNull()
    expect(h.hello(c('aaaaaaaa', 'hub:a'))).not.toBeNull()
    expect(h.used.records().map((r) => r.publicKey ?? 'verifier')).toEqual([one, two, 'verifier'])
    expect(f.host().used.records().map((r) => r.publicKey ?? 'verifier')).toEqual([one, two, 'verifier'])
  })

  it('records a key entry that carries the via of the launcher one-call credential, which only a verifier entry is spared', () => {
    const f = folder()
    const h = f.host()
    expect(h.hello({ ...k('aaaaaaaa', 'hub:a', hubKey()), via: 'handover' })).not.toBeNull()
    expect(h.used.gone([]).map((g) => g.id)).toEqual(['aaaaaaaa'])
    expect(f.host().used.gone([]).map((g) => g.id)).toEqual(['aaaaaaaa'])
  })

  it('forgets the note of a key record that serve.json names again, so a later withdrawal starts a new week and is reported, also after a restart', () => {
    const f = folder()
    const key = hubKey()
    const h = f.host()
    h.hello(k('aaaaaaaa', 'hub:a', key))
    const t0 = Date.UTC(2026, 5, 1)
    const named = [{ id: 'aaaaaaaa', publicKey: key }]
    h.store.settle([], t0)
    h.store.settle(named, t0 + 3 * DAY_MS)
    h.store.settle([], t0 + 9 * DAY_MS)
    expect(h.used.ids()).toEqual(['aaaaaaaa'])
    expect(h.used.gone([]).map((g) => g.publicKey)).toEqual([key])
    expect(f.os.files.readFileSync(f.file, 'utf8')).toContain(`"goneAt":${t0 + 9 * DAY_MS}`)
    const restarted = f.host()
    restarted.store.settle([], t0 + 9 * DAY_MS + WITHDRAWN_KEPT_MS - 1)
    expect(restarted.used.ids()).toEqual(['aaaaaaaa'])
    restarted.store.settle([], t0 + 9 * DAY_MS + WITHDRAWN_KEPT_MS)
    expect(restarted.used.ids()).toEqual([])
    const g = folder()
    const first = g.host()
    first.hello(k('aaaaaaaa', 'hub:a', key))
    first.store.settle([], t0)
    first.store.settle(named, t0 + 3 * DAY_MS)
    const second = g.host()
    expect(second.used.records()).toEqual([{ id: 'aaaaaaaa', publicKey: key, label: 'hub:a', created: 1, replaced: false }])
    second.store.settle([], t0 + 9 * DAY_MS)
    expect(second.used.ids()).toEqual(['aaaaaaaa'])
  })

  it('settles a key record by id and public key: the same id under another key does not keep it named, and withdrawn it is noted and expires', () => {
    const f = folder()
    const [one, two] = [hubKey(), hubKey()]
    const h = f.host()
    h.hello(k('aaaaaaaa', 'hub:a', one))
    const t0 = Date.UTC(2026, 5, 1)
    h.store.settle([{ id: 'aaaaaaaa', publicKey: one }], t0)
    expect(f.os.files.readFileSync(f.file, 'utf8')).not.toContain('goneAt')
    h.store.settle([{ id: 'aaaaaaaa', publicKey: two }], t0)
    expect(f.os.files.readFileSync(f.file, 'utf8')).toContain(`"goneAt":${t0}`)
    expect(h.used.gone([{ id: 'aaaaaaaa', publicKey: two }]).map((g) => g.publicKey)).toEqual([one])
    h.store.settle([{ id: 'aaaaaaaa', publicKey: one }], t0 + 1000)
    expect(h.used.gone([{ id: 'aaaaaaaa', publicKey: one }])).toEqual([])
    h.store.settle([], t0 + 2000)
    h.store.settle([], t0 + 2000 + WITHDRAWN_KEPT_MS)
    expect(h.used.ids()).toEqual([])
  })
})

describe('a key record in the file (#1711)', () => {
  const key = hubKey()
  const verifier = verifierOf('a')

  it('round-trips both shapes, a verifier record and a key record, and skips a line with both secrets, with neither, or with a refused key', () => {
    const records: UsedRecord[] = [
      { id: 'aaaaaaaa', verifier, label: 'x', created: 1, replaced: false },
      { id: 'bbbbbbbb', publicKey: key, label: 'hub:y', created: 2, replaced: false, goneAt: 9 },
    ]
    expect(parseUsedRecords(records.map(encodeUsedRecord).join(''))).toEqual(records)
    expect(encodeUsedRecord(records[1]!)).not.toContain('verifier')
    expect(encodeUsedRecord(records[0]!)).not.toContain('publicKey')
    const identity = Buffer.concat([Buffer.from([1]), Buffer.alloc(31)]).toString('base64url')
    const base = { v: 1, id: 'cccccccc', label: 'x', created: 1, replaced: false }
    const lines = [
      { ...base, verifier, publicKey: key },
      base,
      { ...base, publicKey: identity },
      { ...base, publicKey: 'short' },
      { ...base, verifier: 'not hex' },
      { ...base, publicKey: key },
    ].map((l) => JSON.stringify(l))
    expect(parseUsedRecords(lines.join('\n')).map((r) => r.publicKey)).toEqual([key])
  })

  it('is told to the hubs with the public key and no nonce or check, which a hub compares with its own key', () => {
    const e = usedEvent({ id: 'aaaaaaaa', publicKey: key, label: 'hub:y', created: 5, replaced: false })
    expect(e).toEqual({ type: 'host_credential_used', credential: { id: 'aaaaaaaa', label: 'hub:y', created: 5, replaced: false, publicKey: key } })
    expect(Object.keys(e.credential)).not.toContain('check')
    expect(Object.keys(e.credential)).not.toContain('nonce')
  })
})

describe('the record in memory', () => {
  it('counts a credential once however many lines name it: it keeps the place of its first use, whichever way it is read again', () => {
    const used = new UsedCredentials()
    const a = recordOf(1, { label: 'x' })
    const b = recordOf(2, { label: 'x' })
    used.load([a, b])
    used.load([a])
    expect(used.records().map((r) => r.id)).toEqual([idOf(2), idOf(1)])
    expect(used.ids().sort()).toEqual([idOf(1), idOf(2)])
    expect(used.gone([]).map((g) => g.id)).toEqual([idOf(2)])
  })

  it('drops the one whose newest line is the oldest, not the one used longest ago', () => {
    const used = new UsedCredentials(2)
    used.load([recordOf(1), recordOf(2), recordOf(3)])
    expect(used.ids().sort()).toEqual([idOf(2), idOf(3)])
    expect(used.saw({ ...c(idOf(2), 'x'), verifier: verifierOf(idOf(2)) })).toBeNull()
    used.load([recordOf(4)])
    expect(used.ids().sort()).toEqual([idOf(3), idOf(4)])
  })
})

describe('what a hub is told (#1712)', () => {
  it('carries the record without its verifier, and a check of its own nonce that only a holder of the secret can make', () => {
    const rec = { id: 'aaaaaaaa', verifier: verifierOf('secret'), label: 'x', created: 5, replaced: false }
    const e = usedEvent(rec, 'bm9uY2Vub25jZQ')
    expect(e).toEqual({ type: 'host_credential_used', credential: { id: 'aaaaaaaa', label: 'x', created: 5, replaced: false, nonce: 'bm9uY2Vub25jZQ', check: credentialCheck(verifierOf('secret'), 'bm9uY2Vub25jZQ') } })
    expect(JSON.stringify(e)).not.toContain(rec.verifier)
    expect(usedEvent(rec).credential.nonce).not.toBe(usedEvent(rec).credential.nonce)
  })
})
