import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** How many chunks the reader took from a rollout */
let reads = 0
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const open: typeof real.open = async (...a) => {
    const file = await real.open(...a)
    const read = file.read.bind(file)
    return Object.assign(file, { read: (...r: Parameters<typeof read>) => (reads++, read(...r)) })
  }
  return { ...real, open }
})
const { findRolloutPath, lastCompactSummary } = await import('./rollout.js')

/**
 * Extracting a dead codex process's compact summary (#78) — pinning the rollout format as
 * measured (2026-09-04). compacted.payload.message is empty, and replacement_history's first user
 * message is the summary text. The file is found by its file name (thread id) — zero dependency on the binary.
 */

const SUMMARY = '# 1. Project and Goals\n\n' + 'Sprite effect work status and rules. '.repeat(20)

const compactedLine = (message: string, historyText: string | null) =>
  JSON.stringify({
    timestamp: '2026-09-03T06:09:56.803Z',
    type: 'compacted',
    payload: {
      message,
      replacement_history: historyText
        ? [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: historyText }] }]
        : [],
      window_number: 1,
    },
  })

describe("codex rollout's compact summary (#78)", () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cc-rollout-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const put = (threadId: string, lines: string[], sub = '2026/09/03') => {
    const d = join(dir, sub)
    mkdirSync(d, { recursive: true })
    const p = join(d, `rollout-2026-09-03T14-44-48-${threadId}.jsonl`)
    writeFileSync(p, lines.join('\n') + '\n')
    return p
  }

  it('finds the file by the thread id in its file name — with no codex binary involved', async () => {
    const p = put('aaaa-bbbb', [JSON.stringify({ type: 'session_meta' })])
    put('cccc-dddd', [JSON.stringify({ type: 'session_meta' })])

    expect(await findRolloutPath('aaaa-bbbb', dir)).toBe(p)
    expect(await findRolloutPath('missing-thread', dir)).toBeNull()
  })

  it("gives the last compacted item's summary — if message is empty, replacement_history's first user message is the text", async () => {
    put('t1', [
      JSON.stringify({ type: 'session_meta' }),
      compactedLine('', 'first summary. ' + SUMMARY),
      JSON.stringify({ type: 'response_item' }),
      compactedLine('', 'last summary. ' + SUMMARY),
    ])

    const s = await lastCompactSummary('t1', dir)
    expect(s).toContain('last summary')
    expect(s).not.toContain('first summary')
  })

  /** JSON leaves U+2028 raw inside a string, and readline ended a line there: the summary was a broken line, skipped (#428) */
  it('reads a summary holding a line separator, which JSON leaves raw', async () => {
    put('t-ls', [compactedLine('', 'pasted from a web page:\u2028 ' + SUMMARY)])
    expect(await lastCompactSummary('t-ls', dir)).toContain('pasted from a web page:\u2028 ')
  })

  it('a short fragment, a broken line, or no compaction at all — all give null, a failure lying down quietly while the builder falls back', async () => {
    // Under 200 characters is not a summary, but a preserved ordinary message
    put('t-short', [compactedLine('', 'short')])
    expect(await lastCompactSummary('t-short', dir)).toBeNull()

    // The last line the tool left half-written — broken JSON is skipped and the intact one before it is used
    put('t-broken', [compactedLine('', 'intact summary. ' + SUMMARY), '{"type":"compacted","payl'])
    expect(await lastCompactSummary('t-broken', dir)).toContain('intact summary')

    put('t-none', [JSON.stringify({ type: 'session_meta' })])
    expect(await lastCompactSummary('t-none', dir)).toBeNull()

    expect(await lastCompactSummary('t-missing', dir)).toBeNull()
  })

  /*
   * A remote compaction (codex-cli 0.153.4 on a ChatGPT login, measured 2026-10-03) keeps the
   * summary encrypted. The line below is the measured one, with the encrypted blob and metadata
   * shortened: the first user message is the person's own prompt (215 characters, so it passes
   * the length check), not a summary.
   */
  const PROMPT =
    'Use the spawn_agent tool to start exactly one sub-agent. Its task: reply with the single word pong and do nothing else. ' +
    'Wait for it to finish, then reply with the single word done. Do not run commands or read files.'
  const encryptedLine = JSON.stringify({
    timestamp: '2026-10-02T17:11:11.953Z',
    ordinal: 41,
    type: 'compacted',
    payload: {
      message: '',
      replacement_history: [
        { type: 'message', id: 'msg_01a0fd98', role: 'user', content: [{ type: 'input_text', text: PROMPT }] },
        { type: 'compaction', id: 'cmp_04ef218d', encrypted_content: 'gAAAAABqv-Wvz9B5bzA6lhRcH9AHg0Dz' },
      ],
      window_number: 1,
    },
  })

  it("an encrypted (remote) compaction has no readable summary — the person's own message is never passed off as one", async () => {
    put('t-remote', [JSON.stringify({ type: 'session_meta' }), encryptedLine])
    expect(await lastCompactSummary('t-remote', dir)).toBeNull()
  })

  it('an encrypted compaction after a readable one leaves no summary — the older one stopped covering the conversation', async () => {
    put('t-mixed', [compactedLine('', 'older summary. ' + SUMMARY), encryptedLine])
    expect(await lastCompactSummary('t-mixed', dir)).toBeNull()
  })

  // #2786: read from the end back to the last compaction, so a gigabyte rollout costs its tail
  it('reads the same summary whatever the chunk, a line and a character split across chunks', async () => {
    put('t-chunks', [
      compactedLine('', 'older summary. ' + SUMMARY),
      JSON.stringify({ type: 'response_item', text: '한국어 응답 '.repeat(30) }),
      compactedLine('', '마지막 요약. ' + SUMMARY),
      compactedLine('', 'short'),
      JSON.stringify({ type: 'response_item' }),
    ])
    for (const chunk of [1, 7, 64, 1000, 1 << 20]) {
      expect(await lastCompactSummary('t-chunks', dir, chunk)).toMatch(/^마지막 요약\. # 1\. Project/)
    }
  })

  it('stops at the last compaction: what is before it is never read', async () => {
    const big = JSON.stringify({ type: 'response_item', text: 'x'.repeat(200_000) })
    put('t-tail', [...Array.from({ length: 20 }, () => big), compactedLine('', 'tail summary. ' + SUMMARY), JSON.stringify({ type: 'response_item' })])
    reads = 0
    expect(await lastCompactSummary('t-tail', dir, 4096)).toContain('tail summary')
    // 20 lines of 200 kB before it would be about a thousand chunks of 4 kB
    expect(reads).toBeGreaterThan(0)
    expect(reads).toBeLessThan(5)
  })
})

describe('where the rollout is looked for when no folder is given', () => {
  let home = ''
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cc-codex-home-'))
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('reads the summary under CODEX_HOME, where the CLI writes the rollout', async () => {
    const day = join(home, 'sessions', '2026', '10', '17')
    mkdirSync(day, { recursive: true })
    writeFileSync(join(day, 'rollout-2026-10-17T01-02-03-t-home.jsonl'), compactedLine('', SUMMARY) + '\n')
    vi.stubEnv('CODEX_HOME', home)

    expect(await lastCompactSummary('t-home')).toContain('Sprite effect')
  })
})
