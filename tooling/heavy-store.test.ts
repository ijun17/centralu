import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { NormalizedEvent } from '@cc/protocol'
import { seedHeavyStore, type SeedSummary } from '../e2e/fixtures/heavy-store.js'
import { Store } from '../packages/agent-host/src/dev-services/store.js'
import { PERSON } from '../packages/agent-host/src/kernel/address.js'
import { storedRows } from '../packages/agent-host/src/dev-services/stored-rows.test-helpers.js'
import { SLOW } from './test-timing.js'

const dirs: string[] = []
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), 'centralu-heavy-store-'))
  dirs.push(d)
  return join(d, 'data')
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

function digest(s: SeedSummary): string {
  const store = new Store(s.db)
  try {
    const h = createHash('sha256')
    for (const session of s.sessions) {
      for (const m of storedRows(store, session.id)) {
        h.update(JSON.stringify(m))
      }
    }
    return h.digest('hex')
  } finally {
    store.close()
  }
}

const turn = () => new Promise<void>((r) => setImmediate(r))

describe('heavy-store fixture', () => {
  let a: SeedSummary
  beforeAll(async () => {
    await turn()
    a = seedHeavyStore(fresh(), 'small', 1)
  }, 30_000 * SLOW)

  it('writes the same rows for the same seed, and other rows for another', async () => {
    const dir = fresh()
    const once = async (seed: number) => {
      await turn()
      rmSync(dir, { recursive: true, force: true })
      return digest(seedHeavyStore(dir, 'small', seed))
    }
    const first = await once(1)
    expect(await once(1)).toBe(first)
    expect(await once(2)).not.toBe(first)
  }, 90_000 * SLOW)

  it('has the real store’s mix: calls and results dominate, then texts, then reasoning', () => {
    const k = a.rowsByKind
    expect(k.tool_call).toBe(k.tool_result)
    expect(k.tool_call! / k.text!).toBeGreaterThan(2)
    expect(k.tool_call! / k.text!).toBeLessThan(4.5)
    expect(k.reasoning! / k.tool_call!).toBeGreaterThan(0.08)
    expect(k.reasoning! / k.tool_call!).toBeLessThan(0.3)
    expect(a.images).toBe(2)
    expect(a.subagentSteps).toBeGreaterThan(0)
  })

  it('stores rows the host reads back as events, with the image bytes on disk', () => {
    const store = new Store(a.db)
    try {
      expect(
        store
          .sessions.listSessions()
          .map((s) => s.id)
          .sort(),
      ).toEqual(a.sessions.map((s) => s.id).sort())
      expect(store.grid.listGridView()).toHaveLength(4)
      const rows = store.messages.loadMessagesFrom(a.longSessionId, 0, 1_000_000)
      expect(rows).toHaveLength(a.sessions[0]!.rows)
      for (const r of rows) {
        if (r.role === 'user') continue
        expect(NormalizedEvent.safeParse(r.payload).success, `${r.kind} at ${r.seq}`).toBe(true)
      }
      const images = rows.filter((r) => r.kind === 'image').map((r) => (r.payload as { path: string }).path)
      expect(images).toHaveLength(2)
      for (const path of images) expect(existsSync(path), path).toBe(true)
      const page = store.messages.loadMessages(a.longSessionId, 100)
      expect(page.some((r) => r.kind === 'tool_result' && 'output' in (r.payload as object))).toBe(false)
    } finally {
      store.close()
    }
  })

  it('holds no mail unless asked, and the same session rows either way', async () => {
    expect(a.mail).toBe(0)
    const at = Date.UTC(2026, 11, 13)
    const dir = fresh()
    await turn()
    const without = digest(seedHeavyStore(dir, 'small', 1))
    rmSync(dir, { recursive: true, force: true })
    await turn()
    const withMail = seedHeavyStore(dir, 'small', 1, { mailAt: at })
    expect(digest(withMail)).toBe(without)
    expect(withMail.mail).toBe(40)
    await turn()
    expect(seedHeavyStore(join(dir, 'in-a-folder-with-a-longer-path'), 'small', 1, { mailAt: at }).mailRoots).toEqual(withMail.mailRoots)
    const store = new Store(withMail.db)
    try {
      const mail = store.mailbox.messages.search({ party: PERSON })
      expect(mail).toHaveLength(40)
      expect(new Set(mail.map((x) => x.rootId))).toEqual(new Set(withMail.mailRoots))
      const waiting = store.mailbox.messages.search({ unansweredBy: PERSON })
      expect(waiting.length).toBeGreaterThan(0)
      for (const q of waiting) expect(store.mailbox.messages.repliesTo(q.id).filter((r) => r.sender === PERSON)).toEqual([])
      expect(await store.mailbox.messages.sweep(at)).toEqual({ messages: 0 })
    } finally {
      store.close()
    }
  }, 60_000 * SLOW)

  it('refuses a folder that already holds a store', () => {
    expect(() => seedHeavyStore(a.dataDir, 'small', 1)).toThrow(/already exists/)
  })
})
