import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { isObj } from '../../kernel/json-value.js'
import { newInputId } from '@cc/protocol'
import { realOs } from '../../os/real.js'
import { namedFolder, removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { __setSessionApiForTest, readClaudeHistory } from './history.js'

const { files, paths } = realOs()
const join = paths.path.join
const TRANSCRIPTS = join(import.meta.dirname, 'transcripts')
const SESSIONS = { '2.1.296': '7a1d2c3e-0000-4000-8000-000000002296', '2.1.263': '7a1d2c3e-0000-4000-8000-000000002263' } as const
type Version = keyof typeof SESSIONS

const fixture = (v: Version): string => join(TRANSCRIPTS, `claude-code-${v}`, 'provenance.jsonl')

let root = ''
let cwd = ''
let dir = ''

beforeAll(() => {
  root = tempRoot('cc-claude-provenance-')
  cwd = namedFolder(root, 'project')
  dir = join(root, 'config', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  files.mkdirSync(dir, { recursive: true })
  for (const v of ['2.1.296', '2.1.263'] as const) files.copyFileSync(fixture(v), join(dir, `${SESSIONS[v]}.jsonl`))
})

beforeEach(() => vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'config')))

afterAll(async () => {
  await removeTree(root)
})

afterEach(() => __setSessionApiForTest(undefined))

const SAY_HI = [
  { role: 'user', text: 'say hi', id: 'a22cef78-3d77-45db-ac78-ce6ef0813641' },
  { role: 'assistant', text: 'Hi! What would you like to work on?', id: 'msg_011CgNHJwP1X2PvqJbhGmZvy' },
  { role: 'user', text: 'hi', id: '977fff1a-4bd0-4315-9343-ce47a1ce47a1', sent: true },
  { role: 'system', event: { type: 'compaction', sessionId: '', failed: false } },
]

describe('claude history — who wrote a user line (#2323)', () => {
  it("drops the CLI's recorded task notifications from the person's words, of 2.1.296 and of 2.1.263", async () => {
    expect(await readClaudeHistory(SESSIONS['2.1.296'], cwd, 100)).toEqual(SAY_HI)
    expect(await readClaudeHistory(SESSIONS['2.1.263'], cwd, 100)).toMatchObject([{ role: 'user', text: 'Reply OK. Use no tools.' }])
  })

  it("goes by what the SDK says of a line, not by its text: a notification and another session's message in plain words", async () => {
    const id = '7a1d2c3e-0000-4000-8000-000000002297'
    const lines = files.readFileSync(fixture('2.1.296'), 'utf8').split('\n').filter(Boolean).map((l): unknown => JSON.parse(l))
    const inPlainWords = (e: unknown) =>
      isObj(e) && isObj(e.origin) && e.origin.kind !== 'human' && isObj(e.message) ? { ...e, message: { ...e.message, content: 'Plain words' } } : e
    const plain = lines.map((e) => JSON.stringify(inPlainWords(e))).join('\n')
    expect(plain.match(/Plain words/g)).toHaveLength(2)
    files.writeFileSync(join(dir, `${id}.jsonl`), plain)
    expect(await readClaudeHistory(id, cwd, 100)).toEqual(SAY_HI)
  })

  it("keeps Centralu's own input as Centralu's when its entry names an origin other than the person (#2326 review)", async () => {
    const nudge = newInputId()
    __setSessionApiForTest({
      getSessionMessages: async () => [{ type: 'user', uuid: nudge, message: { content: 'Mail arrived for this session' }, origin: { kind: 'channel', server: 'centralu' } }],
    })
    expect(await readClaudeHistory('s', cwd, 100)).toEqual([{ role: 'user', text: 'Mail arrived for this session', id: nudge, sent: true }])
  })
})
