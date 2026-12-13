import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { isObj } from '../../kernel/json-value.js'
import { centraluInputId } from '../input-receipts.js'
import { realOs } from '../../os/real.js'
import { namedFolder, removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { __setSessionApiForTest, readClaudeHistory, writtenByTheCli, type TranscriptEntry } from './history.js'

const { files, paths } = realOs()
const join = paths.path.join
const TRANSCRIPTS = join(import.meta.dirname, 'transcripts')
const SESSIONS = { '2.1.296': '7a1d2c3e-0000-4000-8000-000000002296', '2.1.263': '7a1d2c3e-0000-4000-8000-000000002263' } as const
type Version = keyof typeof SESSIONS

const fixture = (v: Version): string => join(TRANSCRIPTS, `claude-code-${v}`, 'provenance.jsonl')
const entries = (v: Version): TranscriptEntry[] =>
  files.readFileSync(fixture(v), 'utf8').split('\n').filter(Boolean).map((l): unknown => JSON.parse(l)).filter(isObj)

let root = ''
let cwd = ''

beforeAll(() => {
  root = tempRoot('cc-claude-provenance-')
  cwd = namedFolder(root, 'project')
  const dir = join(root, 'config', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  files.mkdirSync(dir, { recursive: true })
  for (const v of ['2.1.296', '2.1.263'] as const) files.copyFileSync(fixture(v), join(dir, `${SESSIONS[v]}.jsonl`))
})

beforeEach(() => vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'config')))

afterAll(async () => {
  await removeTree(root)
})

afterEach(() => __setSessionApiForTest(undefined))

async function installedSdk(importSessionToStore?: () => Promise<void>): Promise<Parameters<typeof __setSessionApiForTest>[0]> {
  const sdk = await import('@anthropic-ai/claude-agent-sdk')
  return { listSessions: sdk.listSessions, getSessionMessages: sdk.getSessionMessages, ...(importSessionToStore ? { importSessionToStore } : {}) }
}

const SAY_HI = [
  { role: 'user', text: 'say hi' },
  { role: 'assistant', text: 'Hi! What would you like to work on?' },
  { role: 'user', text: 'hi', sent: true },
  { role: 'system', event: { type: 'compaction', sessionId: '', failed: false } },
]

describe('claude history — who wrote a user line (#2323)', () => {
  it("drops the CLI's recorded task notifications from the person's words, of 2.1.296 and of 2.1.263", async () => {
    expect(await readClaudeHistory(SESSIONS['2.1.296'], cwd, 100)).toEqual(SAY_HI)
    expect(await readClaudeHistory(SESSIONS['2.1.263'], cwd, 100)).toEqual([{ role: 'user', text: 'Reply OK. Use no tools.' }])
  })

  it("judges every recorded user line by its own fields: the person's words, the CLI's, or left to the text rules", () => {
    const person = ['say hi', 'hi', 'Reply OK']
    const unsaid = ['<command-name>', '<local-command-stdout>', 'This session is being continued']
    const verdicts = (['2.1.296', '2.1.263'] as const).flatMap((v) =>
      entries(v)
        .filter((e) => e.type === 'user')
        .map((e) => {
          const m = isObj(e.message) ? e.message.content : undefined
          const text = typeof m === 'string' ? m : Array.isArray(m) && isObj(m[0]) ? String(m[0].text) : ''
          return { text: text.slice(0, 40), cli: writtenByTheCli(e) }
        }),
    )
    expect(new Set(verdicts.map((v) => v.cli))).toEqual(new Set([true, false]))
    for (const { text, cli } of verdicts) {
      const expected = ![...person, ...unsaid].some((p) => text.startsWith(p))
      expect({ text, cli }).toEqual({ text, cli: expected })
    }
  })

  it("takes the entry's word over the text: a line the CLI wrote in plain words is not the person's", async () => {
    const uuid = '4d66f5ba-7ef4-499a-9559-24e73a18e626'
    __setSessionApiForTest({
      getSessionMessages: async (_id, o) => {
        expect(o?.sessionStore).toBeDefined()
        return [
          { type: 'user', uuid: 'a22cef78-3d77-45db-ac78-ce6ef0813641', message: { content: 'say hi' } },
          { type: 'user', uuid, message: { content: 'Background task finished' } },
        ]
      },
      importSessionToStore: async (_id, store) => store.append({}, [{ type: 'user', uuid, promptSource: 'system', origin: { kind: 'a-later-kind' } }]),
    })
    expect(await readClaudeHistory('s', cwd, 100)).toEqual([{ role: 'user', text: 'say hi' }])
  })

  it("keeps Centralu's own input as Centralu's when its entry names an origin other than the person (#2326 review)", async () => {
    const nudge = centraluInputId()
    __setSessionApiForTest({
      getSessionMessages: async () => [{ type: 'user', uuid: nudge, message: { content: 'Mail arrived for this session' } }],
      importSessionToStore: async (_id, store) =>
        store.append({}, [{ type: 'user', uuid: nudge, promptSource: 'sdk', origin: { kind: 'channel', server: 'centralu' } }]),
    })
    expect(await readClaudeHistory('s', cwd, 100)).toEqual([{ role: 'user', text: 'Mail arrived for this session', sent: true }])
  })

  it('falls back to the text rules when the SDK cannot hand over the entries, and says why when it fails', async () => {
    __setSessionApiForTest(await installedSdk())
    expect(await readClaudeHistory(SESSIONS['2.1.296'], cwd, 100)).toEqual(SAY_HI)
    __setSessionApiForTest(
      await installedSdk(async () => {
        throw new Error('store refused')
      }),
    )
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await readClaudeHistory(SESSIONS['2.1.296'], cwd, 100)).toEqual(SAY_HI)
      expect(log.mock.calls.flat().join(' ')).toContain('store refused')
    } finally {
      log.mockRestore()
    }
  })
})
