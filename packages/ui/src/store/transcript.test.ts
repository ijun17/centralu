import { describe, expect, it } from 'vitest'
import { AGENT_UPDATE_LABEL, BACKGROUND_TASK_LABEL, COMPACT_LABELS, DEPRECATION_LABEL, SIGN_IN_REFRESH_LABEL, STOP_NOT_CONFIRMED_LABEL, UPDATE_LABEL, type NormalizedEvent, type StoredMessage } from '@cc/protocol'
import { appendChat, bumpChatKeysAbove, mailIdsIn, messagesToChat, nextChatKey, type ChatItem, type NoticeLine } from './transcript.js'
import { mergePage } from './historyPages.js'

const feed = (events: object[], start: ChatItem[] = []): ChatItem[] =>
  events.reduce<ChatItem[]>((items, e) => appendChat(items, { sessionId: 's', ...e } as NormalizedEvent), start)

const row = (seq: number, kind: StoredMessage['kind'], payload: object, role: StoredMessage['role'] = 'system'): StoredMessage =>
  ({ sessionId: 's', seq, role, kind, payload, ts: seq }) as StoredMessage

describe('the line of a mail the session sent (#2985)', () => {
  const sent = { type: 'notice', level: 'info', from: 'Centralu', label: 'mail', text: 'Sent a mail', sent: true, mail: [{ messageId: 'm_out' }] }
  const delivered = { type: 'notice', level: 'info', from: 'Centralu', label: 'mail', text: '1 message from a session', mail: [{ messageId: 'm_in' }] }

  it('is a line of its own, live and stored, marked as sent, and names its mail to read as a line of mail delivered does', () => {
    const live = feed([{ ...sent, seq: 4 }, { ...delivered, seq: 5 }])
    const stored = messagesToChat([row(4, 'marker', { ...sent, sessionId: 's', seq: 4 }), row(5, 'marker', { ...delivered, sessionId: 's', seq: 5 })])
    for (const items of [live, stored]) {
      expect(items.map((i) => (i as { notice: NoticeLine }).notice)).toMatchObject([{ body: 'Sent a mail', sent: true }, { body: '1 message from a session' }])
      expect(items[1]).not.toHaveProperty('notice.sent')
      expect(mailIdsIn(items)).toEqual(['m_out', 'm_in'])
    }
  })
})

describe('the notices that fold: over, and nothing asked of the person (#3099, #3424, #3427)', () => {
  const theirs = 'centralu'
  const cases: [from: string, label: string | undefined, folds: NoticeLine['folds'], over?: object][] = [
    ['Centralu', COMPACT_LABELS.contextFilling, 'in turn', { audience: theirs }],
    ['Centralu', BACKGROUND_TASK_LABEL, 'in turn'],
    ['Centralu', BACKGROUND_TASK_LABEL, 'in turn', { level: 'warning' }],
    ['Centralu', UPDATE_LABEL, 'new turn'],
    ['Centralu', COMPACT_LABELS.stepAfter, 'new turn', { audience: theirs }],
    ['Centralu', COMPACT_LABELS.refused, 'new turn', { audience: theirs }],
    ['Centralu', COMPACT_LABELS.wentOnAfterRestart, 'new turn', { audience: theirs }],
    ['Centralu', COMPACT_LABELS.restarted, 'new turn', { audience: theirs }],
    ['Centralu', AGENT_UPDATE_LABEL, 'new turn'],
    ['Codex', DEPRECATION_LABEL, 'in turn', { level: 'warning', audience: theirs }],
    ['Claude Code', SIGN_IN_REFRESH_LABEL, 'new turn', { audience: theirs }],
    ['Centralu', COMPACT_LABELS.stepNotSent, undefined, { audience: theirs }],
    ['Centralu', COMPACT_LABELS.refusedStepLost, undefined, { audience: theirs }],
    ['Centralu', AGENT_UPDATE_LABEL, undefined, { level: 'warning' }],
    ['Codex', DEPRECATION_LABEL, undefined, { level: 'warning', audience: 'you' }],
    ['Codex', DEPRECATION_LABEL, undefined, { level: 'warning' }],
    ['Codex', 'MCP server', undefined, { level: 'warning', audience: theirs }],
    ['Codex', 'config warning', undefined, { level: 'warning', audience: 'you' }],
    ['Claude Code', 'model switch', undefined, { level: 'warning' }],
    ['Hook', UPDATE_LABEL, undefined, { audience: 'you' }],
    ['Centralu', STOP_NOT_CONFIRMED_LABEL, undefined, { level: 'warning' }],
    ['Centralu', 'continue', undefined, { level: 'warning' }],
    ['Centralu', 'restart', undefined],
    ['Centralu', 'compaction', undefined],
    ['Centralu', undefined, undefined],
  ]

  it.each(cases)('%s · %s: %s %o, live and stored', (from, label, folds, over) => {
    const notice = { type: 'notice', level: 'info', from, label, text: 'Said once.', seq: 1, ...over }
    for (const items of [feed([notice]), messagesToChat([row(1, 'marker', { ...notice, sessionId: 's' })])]) expect((items[0] as { notice: NoticeLine }).notice.folds).toBe(folds)
  })
})

describe('a script’s first message', () => {
  it('is a message of its own kind live and stored, and the host’s copy of a pending send takes the bubble with that label (#2469)', () => {
    const pending: ChatItem[] = [{ kind: 'user', seq: 1, text: 'Triage the build', pending: true, inputId: 'mine' }]
    const live = feed([{ type: 'user_message', seq: 9, text: 'Triage the build', inputId: 'mine', fromScript: { credential: 'ci runner' } }], pending)
    expect(live).toEqual([{ kind: 'user', seq: 1, text: 'Triage the build', pending: false, inputId: 'mine', storedSeq: 9, fromScript: { credential: 'ci runner' } }])
    const stored = messagesToChat([row(3, 'text', { text: 'Triage the build', fromScript: { credential: 'ci runner' } }, 'user')])
    expect(stored[0]).toMatchObject({ kind: 'user', fromScript: { credential: 'ci runner' } })
  })
})

describe('another sender’s message with the words of a pending send', () => {
  it('from another session or an app is a row of its own: the bubble, its attachments and its undo stay the person’s', () => {
    const shot = { kind: 'image', path: '/a/shot.png', name: 'shot.png', mime: 'image/png', bytes: 3 }
    const pending: ChatItem[] = [{ kind: 'user', seq: 1, text: 'go', pending: true, inputId: 'mine', attachments: [shot] as never }]
    const live = feed(
      [
        { type: 'user_message', seq: 5, text: 'go', from: { sessionId: 'orch', name: 'Assistant' } },
        { type: 'user_message', seq: 6, text: 'go', fromApp: { appId: 'a', projectId: null, name: 'Board' } },
      ],
      pending,
    )
    expect(live).toHaveLength(3)
    expect(live[0]).toMatchObject({ seq: 1, pending: true, attachments: [shot] })
  })
})

describe('an image the agent viewed keeps the path it was viewed under (#1464)', () => {
  it('live and stored, apart from `path`, which a stored row holds as the host’s own copy', () => {
    const viewed = '/work/shots/out.png'
    const live = feed([{ type: 'message_image', mime: 'image/png', data: '', path: viewed, name: viewed, note: 'the file is gone' }])
    expect(live[0]).toMatchObject({ kind: 'image', path: viewed, name: viewed })
    const stored = messagesToChat([row(4, 'image', { mime: 'image/png', data: '', path: '/data/attachments/ab12.png', name: viewed })])
    expect(stored[0]).toMatchObject({ kind: 'image', path: '/data/attachments/ab12.png', name: viewed })
  })
})

describe('appendChat — live events', () => {
  it('chunks with the same stored number are one item, a different number starts the next one (#77)', () => {
    const items = feed([
      { type: 'message_delta', role: 'assistant', text: 'One review ', seq: 5 },
      { type: 'message_delta', role: 'assistant', text: 'is still running.', seq: 5 },
      { type: 'message_delta', role: 'assistant', text: 'All six reviews are in.', seq: 6 },
    ])
    expect(items.map((i) => [i.kind, i.storedSeq, (i as { text: string }).text])).toEqual([
      ['assistant', 5, 'One review is still running.'],
      ['assistant', 6, 'All six reviews are in.'],
    ])
  })

  it("the parent's result goes to the parent's card and the agent's steps to the agent's card (#98)", () => {
    const items = feed([
      { type: 'tool_call', callId: 'toolu_agent', summary: { tool: 'Agent', title: 'Research', paths: [] } },
      { type: 'tool_output_delta', callId: 'toolu_agent', text: 'Running in the background\n' },
      { type: 'tool_call', callId: 'toolu_bash', summary: { tool: 'Bash', title: 'git status', paths: [] } },
      { type: 'tool_output_delta', callId: 'toolu_agent', text: 'Grep: boundaries\n' },
      { type: 'tool_result', callId: 'toolu_bash', ok: true, summary: 'nothing to commit' },
    ])
    expect(items.flatMap((i) => (i.kind === 'tool' ? [{ tool: i.tool, result: i.result, live: i.live }] : []))).toEqual([
      { tool: 'Agent', result: undefined, live: 'Running in the background\nGrep: boundaries\n' },
      { tool: 'Bash', result: 'nothing to commit', live: undefined },
    ])
  })

  it('an event for a row history already brought in is not drawn a second time (#79)', () => {
    const restored = messagesToChat([row(3, 'tool_call', { callId: 'c1', summary: { tool: 'Bash', title: 'ls' } })])
    const items = feed([{ type: 'tool_call', callId: 'c1', seq: 3, summary: { tool: 'Bash', title: 'ls', paths: [] } }], restored)
    expect(items).toBe(restored)
  })

  it('an empty chunk after a tool starts no bubble; one that continues an open bubble leaves it as it was (#2447)', () => {
    const items = feed([
      { type: 'message_delta', role: 'assistant', text: 'Checking the tests.' },
      { type: 'tool_call', callId: 'exec-1', seq: 4, summary: { tool: 'Bash', title: 'pnpm test', paths: [] } },
      { type: 'message_delta', role: 'assistant', text: '', messageId: 'msg_1' },
      { type: 'reasoning_delta', text: '**Reading the results**', seq: 5 },
      { type: 'message_delta', role: 'assistant', text: 'All green.', seq: 6, messageId: 'msg_2' },
      { type: 'message_delta', role: 'assistant', text: '', seq: 6, messageId: 'msg_2' },
    ])
    expect(items.map((i) => [i.kind, i.storedSeq, i.kind === 'tool' ? i.tool : (i as { text: string }).text])).toEqual([
      ['assistant', undefined, 'Checking the tests.'],
      ['tool', 4, 'Bash'],
      ['reasoning', 5, '**Reading the results**'],
      ['assistant', 6, 'All green.'],
    ])
  })

  it('a chunk of a message tools interrupted grows its own bubble above them, as a re-read draws it (#2657)', () => {
    const say = (text: string) => ({ type: 'message_delta', role: 'assistant', text, seq: 1, messageId: 'msg_1' })
    const live = feed([
      say('I’ll run'),
      { type: 'tool_call', callId: 'exec-1', seq: 2, summary: { tool: 'Bash', title: 'sleep 1', paths: [] } },
      say(' the command'),
      { type: 'tool_result', callId: 'exec-1', seq: 3, ok: true, summary: '' },
      say(' and wait.'),
      { type: 'message_delta', role: 'assistant', text: 'done', seq: 4, messageId: 'msg_2' },
    ])
    const drawn = (items: ChatItem[]) => items.map((i) => [i.kind, i.storedSeq, i.kind === 'tool' ? i.tool : (i as { text: string }).text])
    expect(drawn(live)).toEqual([
      ['assistant', 1, 'I’ll run the command and wait.'],
      ['tool', 2, 'Bash'],
      ['assistant', 4, 'done'],
    ])
    const stored = messagesToChat([
      row(1, 'text', { type: 'message_delta', text: 'I’ll run the command and wait.', messageId: 'msg_1' }, 'assistant'),
      row(2, 'tool_call', { type: 'tool_call', callId: 'exec-1', summary: { tool: 'Bash', title: 'sleep 1' } }),
      row(3, 'tool_result', { type: 'tool_result', callId: 'exec-1', ok: true, summary: '' }),
      row(4, 'text', { type: 'message_delta', text: 'done', messageId: 'msg_2' }, 'assistant'),
    ])
    expect(drawn(stored)).toEqual(drawn(live))
  })

  it('gives an answer to the newest call when a model server uses an id again, live and stored', () => {
    const call = (seq: number, title: string) => ({ type: 'tool_call', callId: 'c1', seq, summary: { tool: 'Bash', title, paths: [] } })
    const result = (seq: number, summary: string) => ({ type: 'tool_result', callId: 'c1', seq, ok: true, summary })
    const events = [call(1, 'old'), result(2, 'old answer'), call(3, 'new'), { type: 'tool_output_delta', callId: 'c1', text: 'new li' }, result(4, 'new answer')]
    const live = feed(events)
    const stored = messagesToChat(events.flatMap((e) => ('seq' in e ? [row(e.seq, e.type as StoredMessage['kind'], e)] : [])))
    for (const items of [live, stored]) expect(items).toMatchObject([{ title: 'old', result: 'old answer' }, { title: 'new', result: 'new answer' }])
    expect(feed(events.slice(0, 4))).toMatchObject([{ result: 'old answer' }, { live: 'new li' }])
  })

  it('a live key is always above every key brought in from the store', () => {
    bumpChatKeysAbove([{ seq: 100_000 }])
    const [item] = feed([{ type: 'message_delta', role: 'assistant', text: 'hi' }])
    expect(item!.seq).toBeGreaterThan(100_000)
    expect(nextChatKey()).toBeGreaterThan(item!.seq)
  })
})

describe('appendChat — one copy per streamed delta (#364)', () => {
  const history = (last: object): ChatItem[] =>
    feed([
      ...Array.from({ length: 1000 }, (_, i) => ({ type: 'message_delta', role: 'assistant', text: `row ${i}`, seq: i + 1 })),
      last,
    ])

  const step = (items: ChatItem[], e: object): { next: ChatItem[]; copied: number } => {
    const proto = Array.prototype as unknown as Record<string | symbol, (...args: unknown[]) => unknown>
    const originals = { slice: proto.slice!, map: proto.map!, iterator: proto[Symbol.iterator]! }
    let copied = 0
    const long = (a: unknown[]) => a.length >= 1000
    proto.slice = function (this: unknown[], ...args) {
      const r = originals.slice.apply(this, args) as unknown[]
      if (long(this)) copied += r.length
      return r
    }
    proto.map = function (this: unknown[], ...args) {
      const r = originals.map.apply(this, args) as unknown[]
      if (long(this)) copied += r.length
      return r
    }
    proto[Symbol.iterator] = function (this: unknown[]) {
      if (long(this)) copied += this.length
      return originals.iterator.call(this)
    }
    try {
      const next = appendChat(items, { sessionId: 's', ...e } as NormalizedEvent)
      return { next, copied }
    } finally {
      Object.assign(proto, { slice: originals.slice, map: originals.map, [Symbol.iterator]: originals.iterator })
    }
  }

  const textDeltas = [
    ['message_delta', { type: 'message_delta', role: 'assistant', text: 'Hel', seq: 2000 }, { type: 'message_delta', role: 'assistant', text: 'lo', seq: 2000 }],
    ['reasoning_delta', { type: 'reasoning_delta', text: 'Thin', seq: 2000 }, { type: 'reasoning_delta', text: 'king', seq: 2000 }],
  ] as const
  const call = { type: 'tool_call', callId: 'c1', summary: { tool: 'Bash', title: 'ls', paths: [] } }
  const toolDeltas = [
    ['tool_output_delta', call, { type: 'tool_output_delta', callId: 'c1', text: 'a.txt\n' }],
    ['tool_result', call, { type: 'tool_result', callId: 'c1', ok: true, summary: 'a.txt' }],
  ] as const

  it.each([...textDeltas, ...toolDeltas])('a %s copies the list once, keeping every untouched row as the same object', (_, open, delta) => {
    const items = history(open)
    const { next, copied } = step(items, delta)
    expect(next).not.toBe(items)
    expect(next).toHaveLength(items.length)
    expect(next[items.length - 1]).not.toBe(items[items.length - 1])
    expect(next.slice(0, -1).every((it, i) => it === items[i])).toBe(true)
    expect(copied).toBe(items.length)
  })
})

describe('messagesToChat — restoration', () => {
  const call = (seq: number) => row(seq, 'tool_call', { type: 'tool_call', callId: `c${seq}`, summary: { tool: 'Bash', title: 'pnpm test' } })
  const result = (seq: number, summary: string, ok = true, callId = 'c1') => row(seq, 'tool_result', { type: 'tool_result', callId, ok, summary })

  it('with several calls, results pair in the order they were emitted — never swapped', () => {
    const items = messagesToChat([call(1), call(2), result(3, 'first'), result(4, 'second', false, 'c2')])
    expect(items.map((i) => (i.kind === 'tool' ? [i.result, i.ok] : null))).toEqual([
      ['first', true],
      ['second', false],
    ])
  })

  it('a stored row is drawn as far as its fields can be read', () => {
    const shot = { kind: 'image', path: '/s/shot.png', name: 'shot.png', mime: 'image/png', bytes: 9 }
    const said = (seq: number, role: StoredMessage['role'], kind: StoredMessage['kind'], payload: unknown): StoredMessage => ({ sessionId: 's', seq, role, kind, payload, ts: seq })
    const items = messagesToChat([
      said(1, 'assistant', 'text', { text: 7 }),
      said(2, 'assistant', 'reasoning', { text: null }),
      said(3, 'user', 'text', { text: 'look', attachments: 'shot.png' }),
      said(4, 'system', 'tool_call', { callId: 'c', summary: { tool: 'Read', title: 'a.ts', paths: 'a.ts' } }),
      said(5, 'user', 'text', { text: 'these', attachments: [null, shot] }),
    ])
    expect(items.map((i) => ('text' in i ? i.text : i.kind))).toEqual(['7', '', 'look', 'tool', 'these'])
    expect(items[4]).toMatchObject({ attachments: [shot] })
    expect(items[2]).not.toHaveProperty('attachments')
    expect(items[3]).not.toHaveProperty('paths')
  })

  it('a result with no match is discarded — never creates a row that never existed', () => {
    expect(messagesToChat([result(1, 'output with no owner')])).toEqual([])
  })

  it('a marker kind this build does not know is left out, not drawn as a compaction', () => {
    const items = messagesToChat([
      row(1, 'marker', { type: 'from_a_newer_host', text: 'x' }),
      row(2, 'marker', { type: 'compaction', failed: false }),
    ])
    expect(items.map((i) => (i as { text: string }).text)).toEqual(['Earlier messages were compacted here'])
  })

  const cut = [
    { type: 'tool_call', callId: 'c1', summary: { tool: 'Agent', title: 'Research', paths: [] } },
    { type: 'tool_result', callId: 'c1', ok: false, summary: '(cut off before it finished)' },
    { type: 'tool_result', callId: 'c1', ok: true, summary: 'the report' },
  ]
  it.each<[string, (events: Record<string, unknown>[]) => ChatItem[]]>([
    ['live', (events) => feed(events)],
    ['read back', (events) => messagesToChat(events.map((e, i) => row(i + 1, String(e.type) as StoredMessage['kind'], e)))],
  ])('a result that comes after its call was closed as cut takes its place, %s (#3426)', (_, items) => {
    expect(items(cut.slice(0, 2))).toMatchObject([{ kind: 'tool', ok: false, result: '(cut off before it finished)' }])
    expect(items(cut)).toMatchObject([{ kind: 'tool', ok: true, result: 'the report' }])
  })

  const sized = { type: 'compaction', failed: false, before: 230_000, after: 51_400 }
  it.each([
    ['live', () => feed([sized])],
    ['read back', () => messagesToChat([row(1, 'marker', sized)])],
  ])('a compaction that carries sizes says none, %s (#3183)', (_, items) => {
    expect(items()).toMatchObject([{ kind: 'mark', mark: 'compaction', text: 'Earlier messages were compacted here' }])
  })

  it('neighboring reasoning rows stay separate thoughts and keep their stored numbers as keys (#77)', () => {
    const items = messagesToChat([
      row(1, 'reasoning', { type: 'reasoning_delta', text: '**Path review**' }, 'assistant'),
      row(2, 'reasoning', { type: 'reasoning_delta', text: '**Test check**' }, 'assistant'),
      row(3, 'text', { type: 'message_delta', text: 'reply' }, 'assistant'),
    ])
    expect(items).toEqual([
      { kind: 'reasoning', seq: 1, storedSeq: 1, at: 1, text: '**Path review**' },
      { kind: 'reasoning', seq: 2, storedSeq: 2, at: 2, text: '**Test check**' },
      { kind: 'assistant', seq: 3, storedSeq: 3, at: 3, text: 'reply' },
    ])
  })
})

describe("a Centralu call's mark (#730)", () => {
  it('rides on the card live and when the conversation is read back', () => {
    const mark = { tool: 'start_agent', label: 'Started an agent', sessionId: 'c1' }
    const summary = { tool: 'start_agent', title: 'write the parser', paths: [], centralu: mark }
    expect(feed([{ type: 'tool_call', callId: 'c1', summary }])[0]).toMatchObject({ kind: 'tool', centralu: mark })
    expect(messagesToChat([row(3, 'tool_call', { callId: 'c1', summary })])[0]).toMatchObject({ kind: 'tool', centralu: mark })
    expect(feed([{ type: 'tool_call', callId: 'c2', summary: { tool: 'Bash', title: 'ls', paths: [] } }])[0]).not.toHaveProperty('centralu')
  })
})

describe('an agent image and a re-read of history (#868)', () => {
  it('takes its row number live, so the host\'s row (a path, no bytes) merges with it instead of showing twice', () => {
    const live = appendChat(
      appendChat([], { type: 'message_delta', sessionId: 's', role: 'assistant', text: 'Here: ', seq: 1 } as NormalizedEvent),
      { type: 'message_image', sessionId: 's', mime: 'image/png', data: 'AAAA', seq: 2 } as NormalizedEvent,
    )
    expect(live.map((i) => [i.kind, i.storedSeq])).toEqual([['assistant', 1], ['image', 2]])

    const rows: StoredMessage[] = [
      { sessionId: 's', seq: 1, role: 'assistant', kind: 'text', payload: { type: 'message_delta', sessionId: 's', role: 'assistant', text: 'Here: ' }, ts: 1 },
      { sessionId: 's', seq: 2, role: 'system', kind: 'image', payload: { type: 'message_image', sessionId: 's', mime: 'image/png', data: '', path: '/a/agent-image.png' }, ts: 2 },
    ]
    const merged = mergePage(live, messagesToChat(rows), rows)
    expect(merged.map((i) => i.kind)).toEqual(['assistant', 'image'])
  })
})
