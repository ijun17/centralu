import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, PermissionPreset, ToolName } from '@cc/protocol'
import { PROBLEM, REPLAYED, replayAdapters } from '../adapters/frames/replay-agent.test-helpers.js'
import { temporaryFolder } from '../adapters/frames/replay.test-helpers.js'
import { Store } from '../dev-services/store.js'
import { realOs } from '../os/real.js'
import { testHost, type TestHost } from '../test-host.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { trustedProject } from './trusted-project.test-helpers.js'

const { files, paths } = realOs()
const COMMANDS = 'Run these shell commands one after the other, each in a call of its own: `sleep 8 && echo first`, then `echo last`. Then say done.'
const LINE = 'the mail'
const soon = { timeout: 10_000 * SLOW }

let folder: ReturnType<typeof temporaryFolder>
let store: Store
let mgr: TestHost
let events: NormalizedEvent[]
const problems: string[] = []

beforeEach(() => {
  folder = temporaryFolder('mail-order-')
  store = new Store()
  events = []
  problems.length = 0
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => void (String(line).startsWith(PROBLEM) && problems.push(String(line))))
})
afterEach(async () => {
  await mgr.tenure.disposeAll()
  store.close()
  folder.remove()
  vi.restoreAllMocks()
})

async function played(tool: ToolName, scenario: string, permissionPreset: PermissionPreset): Promise<string> {
  const cwd = paths.path.join(folder.path, scenario)
  files.mkdirSync(cwd)
  mgr = testHost(store, replayAdapters(REPLAYED.filter((r) => r.tool === tool)), (e) => events.push(e))
  const project = await trustedProject(mgr, cwd)
  return (await mgr.starts.createSession({ projectId: project.id, cwd, tool, permissionPreset })).id
}

const mail = (id: string, text: string, messageId: string, taken?: () => void) =>
  mgr.events.deliverMail(id, { text, quiet: false, line: LINE, listed: [{ messageId, relation: 'a session' }], ...(taken ? { taken } : {}) })
const heard = (type: NormalizedEvent['type']) => vi.waitFor(() => expect(events.some((e) => e.type === type)).toBe(true), soon)

const wordOf = (p: Record<string, unknown>): string[] => {
  if (Array.isArray(p.mail)) return ['mail']
  if (p.type === 'tool_result') return [`result: ${String(p.summary)}`]
  if (p.type === 'message_delta') return [String(p.text)]
  return []
}
const stored = (id: string) => store.messages.loadMessages(id, 200).flatMap((m) => wordOf(m.payload as Record<string, unknown>))
const live = () =>
  events.reduce<{ words: string[]; messageId: unknown }>(
    ({ words, messageId }, e) => {
      const next = wordOf(e)
      if (e.type !== 'message_delta' || e.messageId !== messageId) return { words: [...words, ...next], messageId: e.type === 'message_delta' ? e.messageId : messageId }
      return { words: [...words.slice(0, -1), words.at(-1)! + next[0]!], messageId }
    },
    { words: [], messageId: null },
  ).words

describe('a mail handed over during a turn (#3044)', () => {
  it('stands where Claude Code read it, before all it did about it, in the open window and in a later one', async () => {
    const id = await played('claude', 'steered', 'auto')
    await mgr.inputs.send(id, COMMANDS)
    await heard('tool_call')
    await mail(id, 'Before you go on, write the word understood, then run the shell command `echo second`, then go on.', 'm1')
    await heard('turn_complete')
    const order = ['result: first', 'mail', 'understood', 'result: second', 'result: last', 'done']
    expect(live()).toEqual(order)
    expect(stored(id)).toEqual(order)
    expect(problems).toEqual([])
  }, 30_000 * SLOW)

  it('is given when the turn is stopped after Claude Code read it: the next turn still knows it', async () => {
    const id = await played('claude', 'steered-stopped', 'auto')
    await mgr.inputs.send(id, COMMANDS)
    await heard('tool_call')
    const taken = vi.fn()
    const given = mail(id, 'The code word is pelican. Before you go on, write a poem of twenty lines, then go on.', 'm1', taken)
    await heard('tool_result')
    await vi.waitFor(() => expect(stored(id)).toContain('mail'), soon)
    expect(taken).not.toHaveBeenCalled()
    mgr.inputs.interrupt(id)
    await given
    expect(taken).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(events.some((e) => e.type === 'state_change' && e.state === 'waiting_input')).toBe(true), soon)
    await mgr.inputs.send(id, 'What is the code word? Answer with the word only, or with none if you were told none.')
    await heard('turn_complete')
    expect(stored(id).filter((w) => w === 'mail')).toHaveLength(1)
    expect(stored(id).find((w) => w.includes('pelican'))).toBeDefined()
    expect(problems).toEqual([])
  }, 30_000 * SLOW)

  it('stands before the answer to it in Codex, which takes it at once', async () => {
    const id = await played('codex', 'queued', 'ask')
    await Promise.all([mail(id, 'Write a two-sentence story about a lighthouse.', 'm1'), mail(id, 'What is 2+2? Answer in one word.', 'm2')])
    await heard('turn_complete')
    const words = stored(id)
    expect(words.filter((w) => w === 'mail')).toHaveLength(2)
    expect(words.at(-1)).toBe('Four')
    expect(live()).toEqual(words)
    expect(problems).toEqual([])
  }, 30_000 * SLOW)
})
