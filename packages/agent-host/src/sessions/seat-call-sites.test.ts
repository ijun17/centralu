import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Question } from '@cc/protocol'
import type { CentraluTools, RoutedCard } from '../adapters/contract.js'
import type { Seat } from '../apps/contract.js'
import { runCentraluTool } from './centralu-tools.js'
import { cardCall } from './delegated-cards.js'
import { SEATS } from './tool-profiles.js'
import { DEFAULT_RARE_TIER, setRareTier } from './tool-seats.js'
import { UpdatesAsked, type UpdatesAskedHost } from './updates-asked.js'

/*
 * The answers that differ by seat ask the seat's grants or its call forms, never its name (#2633): each is checked here on
 * the seats that get one form and on those that get the other.
 */

const QUESTION: Question = { question: 'Which database?', header: 'Database', multiSelect: false, options: [{ label: 'Postgres', description: 'the server' }, { label: 'SQLite', description: 'the file' }] }
const CARD: RoutedCard = { card: 'q-1.h', requestId: 'q-1', answerable: true, kind: 'question', questions: [QUESTION] }

afterEach(() => setRareTier(DEFAULT_RARE_TIER))

describe('cardCall: how a giver reads and answers a card, by what its seat can call', () => {
  it('the Assistant answers with answer_question, through centralu_run in the commands tier', () => {
    expect(cardCall(SEATS.assistant, 's-1')).toEqual({ call: 'read_session(sessionId="s-1") shows it; centralu_run(command="answer_question", args={sessionId: "s-1", text: …}) answers it', canAnswer: true })
  })

  it('a worker answers with agent_session', () => {
    expect(cardCall(SEATS.worker, 's-1')).toEqual({ call: 'agent_session(sessionId="s-1", action="status") shows it; action="answer" answers it', canAnswer: true })
  })

  it('a seat with neither tool only reads it', () => {
    for (const seat of [SEATS.coordinator, SEATS.builder, SEATS.assistantChild, null] as const) {
      expect(cardCall(seat, 's-1').canAnswer, JSON.stringify(seat)).toBe(false)
    }
  })
})

describe("read_session's waiting cards: the answer named in the form the reader's seat calls", () => {
  const tools = { readSession: async () => ({ ok: true, state: 'idle', lines: ['[1] agent: asks'], cards: [CARD] }) } as unknown as CentraluTools
  const read = async (seat: Seat) => (await runCentraluTool(tools, 'read_session', { sessionId: 's-1' }, { sessionId: 'me', seat })).text

  it("the Assistant's names answer_question", async () => {
    expect(await read(SEATS.assistant)).toContain('centralu_run(command="answer_question"')
  })

  it("a worker's names agent_session's answer", async () => {
    const text = await read(SEATS.worker)
    expect(text).toContain('agent_session(sessionId="s-1", action="answer"')
    expect(text).not.toContain('answer_question')
  })

  it('a seat with neither tells the reader only the person can answer', async () => {
    expect(await read(SEATS.coordinator)).toContain('Only the person can answer it from here')
  })
})

describe('find_apps with nothing to attach: which apps the seat could have attached', () => {
  const tools = { findApps: async () => ({ ok: true, apps: [] }) } as unknown as CentraluTools
  const find = async (seat: Seat) => (await runCentraluTool(tools, 'find_apps', {}, { sessionId: 'me', seat })).text

  it("a directing seat is told of trusted projects' and the person's own apps", async () => {
    setRareTier('resident')
    expect(await find(SEATS.assistant)).toContain('no trusted project is an app')
  })

  it('a worker is told of shared apps', async () => {
    expect(await find(SEATS.worker)).toContain('no other project shares one')
  })
})

describe("update_centralu asks the person for a worker's update, not for the Assistant's", () => {
  const asked = (seat: Seat) => {
    const askHost = vi.fn(async () => 'deny' as const)
    const host = { seatOf: () => seat, hostCards: { askHost, withdrawHostAsk: () => {} }, meta: new Map(), apps: {} } as unknown as UpdatesAskedHost
    const flow = new UpdatesAsked(host)
    flow.updates = { check: async () => ({ phase: 'idle' }) } as unknown as NonNullable<UpdatesAsked['updates']>
    return { flow, askHost }
  }

  it("a worker's check is behind the card, and a denial stops it", async () => {
    const { flow, askHost } = asked(SEATS.worker)
    expect((await flow.updateCentraluAsked('me', 'check')).ok).toBe(false)
    expect(askHost).toHaveBeenCalledOnce()
  })

  it("the Assistant's check runs without one", async () => {
    const { flow, askHost } = asked(SEATS.assistant)
    expect((await flow.updateCentraluAsked('me', 'check')).ok).toBe(true)
    expect(askHost).not.toHaveBeenCalled()
  })
})
