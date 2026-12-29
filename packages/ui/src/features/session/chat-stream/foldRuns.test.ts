import { describe, expect, it } from 'vitest'
import type { ChatItem, FoldFacts, NoticeLine } from '../../../store/store.js'
import { dayBreaksOnPage, drawnRows, foldIsOpen, foldKeys, foldRuns, foldSummary, liveRun, rowsBeyond, runningCall } from './foldRuns.js'

let n = 0
type Draft = ChatItem extends infer T ? (T extends unknown ? Omit<T, 'seq'> & { seq?: number } : never) : never
const row = (item: Draft): ChatItem => ({ ...item, seq: item.seq ?? ++n })
const user = () => row({ kind: 'user', text: 'q' })
const said = () => row({ kind: 'assistant', text: 'a' })
const thought = (over: Partial<Extract<ChatItem, { kind: 'reasoning' }>> = {}) => row({ kind: 'reasoning', text: 't', ...over })
const tool = (over: Partial<Extract<ChatItem, { kind: 'tool' }>> = {}) =>
  row({ kind: 'tool', tool: 'Bash', title: 'ls', callId: `c${++n}`, result: 'ok', ok: true, ...over })
const PERSONS = 'm_person'
const none: FoldFacts = { hasView: () => false, withPerson: (id) => id === PERSONS }
const mail = (ids: string[] = ['m_1'], over: { sent?: true; at?: number } = {}) => {
  const { sent, ...rest } = over
  return row({ kind: 'mark', mark: 'notice', text: '', notice: { head: '', from: 'Centralu', body: 'Sent a mail', mail: true, delivered: ids.map((messageId) => ({ messageId })), ...(sent ? { sent } : {}) }, ...rest })
}
const notice = (over: Partial<NoticeLine> = {}) => row({ kind: 'mark', mark: 'notice', text: '', notice: { head: 'Centralu', from: 'Centralu', body: 'b', ...over } })

const approval = (over: Partial<Extract<ChatItem, { kind: 'approval' }>> = {}) => row({ kind: 'approval', requestId: 'r', summary: 'x', ...over })

describe('foldRuns: which rows fold', () => {
  it('makes one run of the reasoning and tool rows between two bubbles', () => {
    const chat = [user(), said(), thought(), tool(), tool(), said()]
    const { runs, runOf } = foldRuns(chat, none)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ first: 2, last: 4, thoughts: 1, tools: 2, failed: 0 })
    expect([...runOf]).toEqual([-1, -1, 2, 2, 2, -1])
  })

  it('folds a run that ends the conversation, and one between a message and a bubble', () => {
    const { runs } = foldRuns([user(), tool(), said(), tool()], none)
    expect(runs.map((r) => [r.first, r.last])).toEqual([[1, 1], [3, 3]])
  })

  it('splits a run at an approval that waits, and takes it in once it is answered, whatever the answer (#3427)', () => {
    const waiting = [tool(), approval(), tool()]
    expect(foldRuns(waiting, none).runs.map((r) => [r.first, r.last, r.approvals])).toEqual([[0, 0, 0], [2, 2, 0]])
    for (const decision of ['allow', 'always', 'deny']) {
      const answered = [waiting[0]!, approval({ decision }), waiting[2]!]
      expect(foldRuns(answered, none).runs.map((r) => [r.first, r.last, r.tools, r.approvals])).toEqual([[0, 2, 2, 1]])
    }
  })

  it('leaves the wait for the answer to an approval out of the time (#3427)', () => {
    const hour = 3_600_000
    const chat = [tool({ at: 0 }), approval({ at: 20_000, decision: 'allow' }), tool({ at: hour }), tool({ at: hour + 30_000 })]
    expect(foldRuns(chat, none).runs[0]).toMatchObject({ seconds: 50 })
  })

  it('never folds a marker: an error line, a usage limit, a stop cut, compaction, a handoff', () => {
    const chat = [tool(), row({ kind: 'mark', text: 'The turn failed', mark: 'failed' }), thought(), row({ kind: 'mark', text: 'compacted', mark: 'compaction' }), tool()]
    expect(foldRuns(chat, none).runs.map((r) => [r.first, r.last])).toEqual([[0, 0], [2, 2], [4, 4]])
  })

  it('never folds an image the agent shows', () => {
    const chat = [thought(), row({ kind: 'image', readable: true }), thought()]
    expect(foldRuns(chat, none).runs).toHaveLength(2)
  })

  it('never folds the call that opened an app view in the conversation', () => {
    const chat = [tool({ callId: 'a' }), tool({ callId: 'view' }), tool({ callId: 'b' })]
    const { runs, runOf } = foldRuns(chat, { ...none, hasView: (id) => id === 'view' })
    expect(runs.map((r) => [r.first, r.last])).toEqual([[0, 0], [2, 2]])
    expect(runOf[1]).toBe(-1)
  })

  it("never folds a manager's worktree proposal, which waits on the person to take it", () => {
    const chat = [tool(), tool({ tool: 'mcp__centralu__propose_worktree_session' }), tool()]
    expect(foldRuns(chat, none).runs).toHaveLength(2)
  })

  it('takes a mail between agents, one no longer kept or not read, and an old line without an id, and counts each mail (#3099)', () => {
    const chat = [tool(), mail(['m_1', 'm_2'], { sent: true }), thought(), mail([]), tool(), said(), mail()]
    const { runs } = foldRuns(chat, none)
    expect(runs.map((r) => [r.first, r.last, r.tools, r.mails])).toEqual([[0, 4, 2, 3], [6, 6, 0, 1]])
  })

  it('never folds a mail to or from the person, also beside one of an agent in the same row (#3099)', () => {
    const chat = [tool(), mail([PERSONS]), tool(), mail(['m_1', PERSONS]), tool()]
    expect(foldRuns(chat, none).runs.map((r) => [r.first, r.last, r.mails])).toEqual([[0, 0, 0], [2, 2, 0], [4, 4, 0]])
  })

  it('takes a notice that folds, counts it, and makes a run of one that stands alone; no other notice (#3099, #3424)', () => {
    const chat = [tool(), notice({ folds: 'in turn' }), notice({ folds: 'new turn' }), tool(), notice(), tool(), said(), notice({ folds: 'new turn' }), said()]
    expect(foldRuns(chat, none).runs.map((r) => [r.first, r.last, r.notices])).toEqual([[0, 3, 2], [5, 5, 0], [7, 7, 1]])
  })

  it('leaves the wait before a mail that came in out of the time (#3099)', () => {
    const hour = 3_600_000
    const chat = [tool({ at: 0 }), tool({ at: 60_000 }), mail(['m_1'], { at: 2 * hour }), tool({ at: 2 * hour + 30_000 }), mail(['m_2'], { at: 2 * hour + 40_000, sent: true })]
    expect(foldRuns(chat, none).runs[0]).toMatchObject({ seconds: 100 })
  })

  it('counts the failed calls, and the time from the run first row to its last', () => {
    const chat = [thought({ at: 1_000 }), tool({ ok: false, at: 61_000 }), tool({ ok: false, result: 'x', at: 121_000 }), tool({ at: 241_000 })]
    expect(foldRuns(chat, none).runs[0]).toMatchObject({ failed: 2, seconds: 240 })
  })
})

describe('foldRuns: how a run is remembered and drawn', () => {
  it('names a row by the host number when it has one (a re-read keeps the open state) and by its render key (a row stored while the run is open keeps it open)', () => {
    expect(foldKeys({ seq: 9, storedSeq: 4 })).toEqual(['s4', 'r9'])
    expect(foldKeys({ seq: 9 })).toEqual(['r9'])
  })

  it('is open when any row of it is, so a run that grows at either end stays open', () => {
    const [run] = foldRuns([tool({ storedSeq: 5 }), tool({ storedSeq: 6 })], none).runs
    expect(foldIsOpen(run!, undefined, null)).toBe(false)
    expect(foldIsOpen(run!, { s6: true }, null)).toBe(true)
    const [live] = foldRuns([tool({ seq: 70 })], none).runs
    const opened = Object.fromEntries(live!.keys.map((k) => [k, true as const]))
    const [stored] = foldRuns([tool({ seq: 70, storedSeq: 12 })], none).runs
    expect(foldIsOpen(stored!, opened, null)).toBe(true)
    expect(foldIsOpen(run!, { s9: true }, null)).toBe(false)
  })

  it('is open while a search hit is inside it', () => {
    const [run] = foldRuns([user(), tool(), tool(), said()], none).runs
    expect(foldIsOpen(run!, undefined, 2)).toBe(true)
    expect(foldIsOpen(run!, undefined, 3)).toBe(false)
  })

  it('says what a run holds and, from five seconds, how long it took', () => {
    const run = (chat: ChatItem[]) => foldRuns(chat, none).runs[0]!
    expect(foldSummary(run([thought(), tool(), tool()]))).toBe('1 thought · 2 tools')
    expect(foldSummary(run([thought(), thought(), tool()]))).toBe('2 thoughts · 1 tool')
    expect(foldSummary(run([tool(), mail(['m_1', 'm_2']), notice({ folds: 'new turn' })]))).toBe('1 tool · 2 mails · 1 notice')
    expect(foldSummary(run([mail()]))).toBe('1 mail')
    expect(foldSummary(run([tool(), approval({ decision: 'allow' })]))).toBe('1 tool · 1 approval')
    expect(foldSummary(run([approval({ decision: 'deny' }), approval({ decision: 'allow' })]))).toBe('2 approvals')
    expect(foldSummary(run([tool({ at: 0 }), tool({ at: 4_000 })]))).toBe('2 tools')
    expect(foldSummary(run([tool({ at: 0 }), tool({ at: 252_000 })]))).toBe('2 tools · 4m 10s')
  })

  it('moves a day divider off a row the fold hides onto the first row after the run', () => {
    const chat = [said(), tool(), tool(), said()]
    const { runs } = foldRuns(chat, none)
    const breaks = new Map([[2, 'Sunday']])
    expect([...dayBreaksOnPage(breaks, runs, chat.length, () => false)]).toEqual([[3, 'Sunday']])
    expect([...dayBreaksOnPage(breaks, runs, chat.length, () => true)]).toEqual([[2, 'Sunday']])
  })

  it('leaves the next row its own divider, and lets a run that ends the conversation carry the day on its line', () => {
    const chat = [said(), tool(), tool(), said()]
    const { runs } = foldRuns(chat, none)
    expect([...dayBreaksOnPage(new Map([[2, 'Sunday'], [3, 'Monday']]), runs, chat.length, () => false)]).toEqual([[3, 'Monday']])
    const ending = [said(), tool(), tool()]
    expect([...dayBreaksOnPage(new Map([[2, 'Sunday']]), foldRuns(ending, none).runs, ending.length, () => false)]).toEqual([[1, 'Sunday']])
  })
})

describe('runningCall and liveRun', () => {
  it('a mail between agents that comes in leaves the live line and the name of the call that runs; one of the person ends the live line alone (#3099, #3361)', () => {
    const running = tool({ result: undefined, ok: undefined })
    const among = [running, mail()]
    expect(runningCall(among, [], [], 0, none)).toBe('Bash')
    expect(liveRun(among, foldRuns(among, none).runs, true)).toMatchObject({ first: 0, last: 1 })
    const persons = [running, mail([PERSONS])]
    expect(runningCall(persons, [], [], 0, none)).toBe('Bash')
    expect(liveRun(persons, foldRuns(persons, none).runs, true)).toBeNull()
  })

  it('is the last call by its name while it runs, and none once it is done', () => {
    const chat = [tool({ title: 'first' }), tool({ tool: 'Read', title: 'Read: /repo/src/a.ts', result: undefined, ok: undefined })]
    expect(runningCall(chat, [], [], 0, none)).toBe('Read')
    expect(runningCall([tool()], [], [], 0, none)).toBeNull()
    expect(runningCall([tool(), thought()], [], [], 0, none)).toBeNull()
  })

  it('names the call that still runs when one sent beside it is done', () => {
    const chat = [tool({ callId: 'b1', result: undefined, ok: undefined }), tool({ tool: 'Read', callId: 'r1' })]
    expect(runningCall(chat, [], [], 0, none)).toBe('Bash')
    expect(runningCall([...chat, said()], [], [], 0, none)).toBeNull()
  })

  it('names a call the person wrote after while its turn goes on, and none a process left open in an earlier turn', () => {
    const chat = [tool({ callId: 'b1', at: 2_000, result: undefined, ok: undefined }), row({ kind: 'user', text: 'also the lexer', at: 3_000 })]
    expect(runningCall(chat, [], [], 1_000, none)).toBe('Bash')
    expect(runningCall(chat, [], [], 3_000, none)).toBeNull()
    expect(runningCall([...chat, tool({ tool: 'Read', at: 4_000 })], [], [], 3_000, none)).toBeNull()
  })

  it("takes the person's mail as it takes their message, and still stops at a line that is no mail (#3361)", () => {
    const running = tool({ at: 2_000, result: undefined, ok: undefined })
    const chat = [running, mail([PERSONS], { at: 3_000 })]
    expect(runningCall(chat, [], [], 1_000, none)).toBe('Bash')
    expect(runningCall(chat, [], [], 3_000, none)).toBeNull()
    expect(runningCall([running, notice()], [], [], 1_000, none)).toBeNull()
  })

  it('names the call that runs on past a notice inside the turn, whenever the count of the turn began, and none that an update cut (#3424)', () => {
    const running = tool({ at: 2_000, result: undefined, ok: undefined })
    const ended = notice({ folds: 'in turn' })
    const updated = notice({ folds: 'new turn' })
    for (const began of [1_000, 3_000]) {
      expect(runningCall([running, ended], [], [], began, none)).toBe('Bash')
      expect(runningCall([running, ended, updated], [], [], began, none)).toBeNull()
      expect(runningCall([running, updated, ended], [], [], began, none)).toBeNull()
    }
    const chat = [running, ended, updated]
    expect(liveRun(chat, foldRuns(chat, none).runs, true)).toMatchObject({ first: 0, last: 2 })
  })

  it('does not name a call that goes on in the background', () => {
    const chat = [tool({ tool: 'Agent', title: 'Research', callId: 'a1', result: undefined, ok: undefined }), tool({ title: 'git status' })]
    expect(runningCall(chat, [], [{ parentCallId: 'a1' }], 0, none)).toBeNull()
  })

  it('names a Centralu call by its own label, and shows neither its words nor a command', () => {
    const call = tool({ title: 'write the parser', centralu: { tool: 'start_agent', label: 'Started an agent' }, result: undefined, ok: undefined })
    expect(runningCall([call], [], [], 0, none)).toBe('Started an agent')
    const chat = [tool({ title: 'cd app\nnpm test', result: undefined, ok: undefined })]
    expect(runningCall(chat, [], [], 0, none)).toBe('Bash')
  })

  it("names a mini app's call by the mini app's name, as its card does", () => {
    const step = (over: Parameters<typeof tool>[0]) => {
      const chat = [tool({ title: '{"status":"Ready"}', result: undefined, ok: undefined, ...over })]
      return runningCall(chat, [{ appId: 'board', name: 'Project board' }], [], 0, none)
    }
    expect(step({ tool: 'mcp__centralu__app', centralu: { tool: 'list_items', app: 'board' } })).toBe('Project board: list items')
    expect(step({ tool: 'mcp__app-board__list_items' })).toBe('Project board: list items')
  })

  it("names a call of a mini app this window does not know by the mini app's id when it is marked, and by the tool's own name when it is not", () => {
    const step = (over: Parameters<typeof tool>[0]) => {
      const chat = [tool({ title: '{"status":"Ready"}', result: undefined, ok: undefined, ...over })]
      return runningCall(chat, [], [], 0, none)
    }
    expect(step({ tool: 'mcp__centralu__app', centralu: { tool: 'list_items', app: 'board' } })).toBe('board: list items')
    expect(step({ tool: 'mcp__app-board__list_items' })).toBe('mcp__app-board__list_items')
  })

  it('is live only while working, for the last run, while an approval after it waits and once it is answered in the turn (#3427)', () => {
    const running = tool({ result: undefined, ok: undefined })
    for (const [asked, last] of [[approval(), 0], [approval({ decision: 'allow' }), 1]] as const) {
      const chat = [running, asked]
      const { runs } = foldRuns(chat, none)
      expect(runs.map((r) => [r.first, r.last])).toEqual([[0, last]])
      expect(runningCall(chat, [], [], 0, none)).toBe('Bash')
      expect(liveRun(chat, runs, true)).toBe(runs[0])
      expect(liveRun(chat, runs, false)).toBeNull()
    }
    const answered = [tool(), said()]
    expect(liveRun(answered, foldRuns(answered, none).runs, true)).toBeNull()
  })
})

describe('drawnRows', () => {
  it('gives the line of a closed run and what is around it, and none of the rows it hides (#3165)', () => {
    const hidden = new Uint8Array(5_000)
    hidden.fill(1, 3, 4_998)
    expect(drawnRows(Array.from(hidden.keys()), hidden)).toEqual([0, 1, 2, 4_998, 4_999])
  })
})

describe('rowsBeyond', () => {
  it('counts the rows between a row and the drawn range, and none inside it', () => {
    const range = { startIndex: 20, endIndex: 30 }
    const none = new Uint8Array(60)
    expect(rowsBeyond(range, 25, none)).toBe(0)
    expect(rowsBeyond(range, 5, none)).toBe(15)
    expect(rowsBeyond(range, 45, none)).toBe(15)
  })

  it('does not count the rows a closed run hides, which stand at no height', () => {
    const range = { startIndex: 20, endIndex: 30 }
    const hidden = new Uint8Array(60)
    hidden.fill(1, 6, 20)
    expect(rowsBeyond(range, 5, hidden)).toBe(1)
    hidden.fill(1, 31, 60)
    expect(rowsBeyond(range, 45, hidden)).toBe(0)
  })

  it('stops counting at the limit', () => {
    expect(rowsBeyond({ startIndex: 500, endIndex: 510 }, 0, new Uint8Array(600), 12)).toBe(13)
  })
})
