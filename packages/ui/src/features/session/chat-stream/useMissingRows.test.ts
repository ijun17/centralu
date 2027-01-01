import { act, createElement, Fragment, useLayoutEffect, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetIOSDetectionForTests as looksAtTheDeviceAgain, useVirtualizer, type Virtualizer } from '@tanstack/react-virtual'
import { GAP_ROW } from '../../../store/historyGap.js'
import { useStore, type ChatItem } from '../../../store/store.js'
import { writeScroll } from '../scroll.js'
import { AroundCommit } from './AroundCommit.jsx'
import { useMissingRows } from './useMissingRows.js'

const ROW = 100
const EXPECTED = 60
const DAY = 40
const VIEW = 500
const { loadOlder } = useStore.getState()

const rows = (from: number, to: number): ChatItem[] => Array.from({ length: to - from + 1 }, (_, i) => ({ kind: 'assistant', seq: from + i, text: '' }))
const newest = rows(35, 84)
const whole = rows(1, 84)

type Look = { day: number[]; folded: number[]; taller: Record<number, number> }
type Scene = Look & { session: string; line: number; follows: boolean; browserMoves: number; anchors: boolean; pictured: boolean }
let scene: Scene
const page = { top: 0, list: 0, line: 0, writes: 0, drawn: [] as { index: number; seq: number }[], starts: new Map<number, number>() }

const heightOf = (seq: number) => ROW + (scene.day.includes(seq) ? DAY : 0) + (scene.taller[seq] ?? 0)
const keepInside = (top: number) => Math.max(0, Math.min(top, page.line + page.list - VIEW))
const scroller = {
  clientHeight: VIEW,
  getBoundingClientRect: () => ({ top: 0 }),
  get scrollTop() {
    return page.top
  },
  set scrollTop(top: number) {
    if (top !== page.top) page.writes++
    page.top = keepInside(top)
  },
  scrollTo({ top }: { top: number }) {
    scroller.scrollTop = top
  },
}
const heightDrawn = (index: number) => {
  const row = page.drawn.find((r) => r.index === index)
  return row && !scene.folded.includes(row.seq) ? heightOf(row.seq) : undefined
}
const list = {
  getBoundingClientRect: () => ({ top: page.line - page.top, bottom: page.line - page.top + page.list }),
  querySelector(selector: string) {
    const height = heightDrawn(Number(/\d+/.exec(selector)![0]))
    return height === undefined ? null : { offsetHeight: scene.pictured ? 0 : height }
  },
}

let virtualizer: Virtualizer<HTMLDivElement, Element>
let view: ReturnType<typeof useMissingRows>
let hears: (top: number, scrolling: boolean) => void
let frames: FrameRequestCallback[]
let root: Root
const followsEnd = () => scene.follows

function Painted({ chat }: { chat: ChatItem[] }) {
  const height = virtualizer.getTotalSize()
  const drawn = virtualizer.getVirtualItems().map(({ index }) => ({ index, seq: chat[index]!.seq }))
  const starts = new Map(chat.map(({ seq }, i) => [seq, virtualizer.measurementsCache[i]!.start]))
  useLayoutEffect(() => {
    if (scene.anchors && page.top > 0) scene.browserMoves += height - page.list
    Object.assign(page, { list: height, line: scene.line, drawn, starts })
    page.top = keepInside(page.top + scene.browserMoves)
    scene.browserMoves = 0
  })
  return null
}

function Chat() {
  const chat = useStore((s) => s.chat[scene.session]) ?? []
  const isFolded = (i: number) => scene.folded.includes(chat[i]!.seq)
  virtualizer = useVirtualizer<HTMLDivElement, Element>({
    count: chat.length,
    getScrollElement: () => scroller as unknown as HTMLDivElement,
    estimateSize: (i) => (isFolded(i) ? 0 : EXPECTED),
    getItemKey: (i) => (isFolded(i) ? `${chat[i]!.seq}~fold` : chat[i]!.seq),
    overscan: 12,
    observeElementRect: (_, tell) => tell({ width: 300, height: VIEW }),
    observeElementOffset: (_, tell) => {
      hears = tell
    },
    scrollToFn: (offset, options) => writeScroll(scroller, offset, options, scene.follows),
  })
  view = useMissingRows({
    sessionId: scene.session,
    scrollRef: useRef(scroller as unknown as HTMLDivElement),
    chat,
    virtualizer,
    atEnd: followsEnd,
  })
  view.listRef.current = list as unknown as HTMLDivElement
  return createElement(Fragment, null, createElement(Painted, { chat }), createElement(AroundCommit, { before: view.beforeCommit, after: view.afterCommit }))
}

const heldOf = (chat: ChatItem[]) => {
  const [from, to, at] = [chat[0]?.seq ?? 0, chat.at(-1)?.seq ?? 0, chat.indexOf(GAP_ROW)]
  return at < 0 ? [{ from, to }] : [{ from, to: chat[at - 1]!.seq }, { from: chat[at + 1]!.seq, to }]
}

function shows({ chat, loading, ...change }: Partial<Scene> & { chat?: ChatItem[]; loading?: boolean } = {}) {
  act(() => {
    Object.assign(scene, change)
    useStore.setState((s) => {
      const shown = [...(chat ?? s.chat[scene.session] ?? [])]
      return {
        chat: { ...s.chat, [scene.session]: shown },
        held: { ...s.held, [scene.session]: heldOf(shown) },
        history: { ...s.history, [scene.session]: { loading: loading ?? s.history[scene.session]?.loading ?? false } },
      }
    })
  })
}

function rowsAreMeasured() {
  for (let times = 0; times < 20; times++) {
    const wrong = page.drawn.filter(({ index }) => (heightDrawn(index) ?? 0) !== virtualizer.measurementsCache[index]!.size)
    if (wrong.length === 0) return
    act(() => {
      for (const { index } of wrong) virtualizer.resizeItem(index, heightDrawn(index) ?? 0)
    })
  }
  throw new Error('the rows never settle')
}
const personScrollsTo = (top: number) => void (page.top = keepInside(top))
const itsEventComes = () => act(() => hears(page.top, true))
const scrollingEnds = () => act(() => hears(page.top, false))
const listSettles = () => {
  itsEventComes()
  rowsAreMeasured()
}

function reads(top: number, first: Parameters<typeof shows>[0] = {}) {
  shows({ chat: newest, ...first })
  rowsAreMeasured()
  for (let at = 0; at < page.list; at += VIEW) {
    personScrollsTo(at)
    listSettles()
  }
  personScrollsTo(top)
  listSettles()
}
function loadsWhileReading(top: number, first: Parameters<typeof shows>[0] = {}, inGap = false) {
  reads(top, first)
  void view.load(inGap)
  shows({ loading: true })
  page.writes = 0
}
const pageComesIn = (chat: ChatItem[], change: Partial<Scene> = {}) => shows({ chat, loading: false, ...change })

const wordsAt = (seq: number) => page.line + page.starts.get(seq)! + (scene.day.includes(seq) ? DAY : 0) - page.top
const wordsInView = () =>
  Object.fromEntries([...page.starts.keys()].filter((seq) => !scene.folded.includes(seq) && wordsAt(seq) >= 0 && wordsAt(seq) < VIEW).map((seq) => [seq, wordsAt(seq)]))

function expectWordsStay(before: Record<string, number>, happens: () => void) {
  const now = () => Object.fromEntries(Object.keys(before).filter((seq) => !scene.folded.includes(Number(seq))).map((seq) => [seq, wordsAt(Number(seq))]))
  const kept = () => Object.fromEntries(Object.entries(before).filter(([seq]) => !scene.folded.includes(Number(seq))))
  happens()
  expect(now()).toEqual(kept())
  listSettles()
  expect(now()).toEqual(kept())
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  frames = []
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f))
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} })
  Object.assign(page, { top: 0, list: 0, line: 0, writes: 0, drawn: [], starts: new Map() })
  scene = { session: 's1', day: [], folded: [], taller: {}, line: 0, follows: false, browserMoves: 0, anchors: false, pictured: false }
  useStore.setState({ chat: {}, history: {}, loadOlder: vi.fn(() => new Promise<void>(() => {})) })
  const doc = { addEventListener() {}, removeEventListener() {}, defaultView: { document: { activeElement: null }, HTMLIFrameElement: class {} } }
  root = createRoot({
    nodeType: 1, tagName: 'DIV', nodeName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: doc,
    addEventListener() {}, removeEventListener() {}, textContent: '',
  } as unknown as Element)
  act(() => root.render(createElement(Chat)))
})

afterEach(() => {
  act(() => root.unmount())
  useStore.setState({ chat: {}, history: {}, loadOlder })
  vi.unstubAllGlobals()
  looksAtTheDeviceAgain()
})

describe('the words read stay in place as earlier messages come in', () => {
  const edges: { what: string; first?: Partial<Look>; then?: Partial<Look> }[] = [
    { what: 'nothing changes in the first loaded message' },
    { what: 'the first loaded message loses its day line', first: { day: [35] }, then: { day: [] } },
    { what: 'the first loaded message is a fold and joins the one above it', first: { folded: [36, 37] }, then: { folded: [35, 36, 37] } },
    { what: 'that fold began its day, and the message below it takes the day line', first: { folded: [36, 37], day: [35] }, then: { folded: [35, 36, 37], day: [38] } },
    { what: 'a fold of one row began its day', first: { day: [35] }, then: { folded: [35], day: [36] } },
  ]
  const places = [0, 40, 99, 100, 101, 139, 140, 141, 250, 3000]
  const heights = { taller: 200, 'as expected': EXPECTED - ROW, shorter: 20 - ROW }

  it.each(edges)('$what', ({ first = {}, then = {} }) => {
    for (const top of places)
      for (const by of Object.values(heights))
        for (const line of [0, 40]) {
          shows({ chat: [], loading: false, day: [], folded: [], taller: {}, line: 0 })
          act(() => virtualizer.measure())
          loadsWhileReading(top, { ...first, line })
          expectWordsStay(wordsInView(), () => pageComesIn(whole, { ...then, line: 0, taller: Object.fromEntries(rows(1, 34).map(({ seq }) => [seq, by])) }))
        }
  })

  it('all that is loaded goes into the fold above: the view ends where the list ends', () => {
    loadsWhileReading(0, { folded: rows(36, 84).map(({ seq }) => seq) })
    pageComesIn(whole, { folded: newest.map(({ seq }) => seq) })
    expect(page.top).toBe(page.list - VIEW)
  })

  it('after a scroll the app has not heard of yet, also when the browser itself makes room for the page', () => {
    loadsWhileReading(100)
    personScrollsTo(70)
    expectWordsStay(wordsInView(), () => pageComesIn(whole, { browserMoves: 34 * EXPECTED }))
  })

  it('after a scroll far away the app has not heard of yet', () => {
    loadsWhileReading(100)
    personScrollsTo(3000)
    expectWordsStay(wordsInView(), () => pageComesIn(whole))
  })

  it('a reply is written at the end while the page is on its way: neither moves them', () => {
    loadsWhileReading(100)
    const before = wordsInView()
    expectWordsStay(before, () => shows({ chat: [...newest, ...rows(85, 85)] }))
    expectWordsStay(before, () => shows({ taller: { 85: 300 } }))
    expectWordsStay(before, () => pageComesIn(rows(1, 85)))
  })

  it.each([
    { what: 'and drops the page', comesIn: rows(35, 104) },
    { what: 'and brings the earlier ones as well', comesIn: rows(1, 104) },
  ])('the newest messages are read again while the page is on its way, $what', ({ comesIn }) => {
    loadsWhileReading(100)
    expectWordsStay(wordsInView(), () => pageComesIn(comesIn))
  })

  it('the load fails as the last message grows in view', () => {
    loadsWhileReading(4450)
    expectWordsStay(wordsInView(), () => shows({ loading: false, taller: { 84: 300 } }))
  })

  it('the panel is dragged as they come in, and its picture leaves messages out for a frame', () => {
    loadsWhileReading(100)
    expectWordsStay(wordsInView(), () => {
      pageComesIn(whole, { pictured: true })
      expect(page.drawn.map(({ index }) => virtualizer.measurementsCache[index]!.size)).not.toContain(0)
      scene.pictured = false
    })
  })

  it('a message above the view grows before the app hears of the new place', () => {
    loadsWhileReading(100)
    scrollingEnds()
    pageComesIn(whole)
    const before = wordsInView()
    const above = page.drawn.findLast(({ seq }) => wordsAt(seq) + heightOf(seq) <= 0)!
    scene.taller = { [above.seq]: 200 }
    rowsAreMeasured()
    expect(wordsInView()).toEqual(before)
  })
})

describe('nothing is moved', () => {
  it('in a conversation that follows its end', () => {
    loadsWhileReading(100, { follows: true })
    pageComesIn(whole)
    expect(page.writes).toBe(0)
  })

  it('in another conversation opened meanwhile', () => {
    loadsWhileReading(100)
    shows({ session: 's2', chat: newest, loading: false })
    shows({ chat: whole })
    expect(page.writes).toBe(0)
  })

  it.each(['failed', 'found nothing to ask for'])('by a load that %s, nor by what comes in later without one', async (how) => {
    let ends = () => {}
    useStore.setState({ loadOlder: () => new Promise<void>((done) => (ends = done)) })
    reads(100)
    void view.load(false)
    if (how === 'failed') {
      shows({ loading: true })
      shows({ chat: [...newest, ...rows(85, 85)], loading: false })
    }
    page.writes = 0
    ends()
    await vi.waitFor(() => expect(frames).toHaveLength(1))
    frames.pop()!(0)
    await new Promise(setImmediate)
    shows({ chat: whole })
    expect(page.writes).toBe(0)
  })

  it('by a message that turns out taller at its end while it fills the view', () => {
    loadsWhileReading(300, { taller: { 36: 900 } })
    pageComesIn(whole)
    const before = wordsAt(36)
    scene.taller = { 36: 950 }
    listSettles()
    expect(wordsAt(36)).toBe(before)
  })

  it('once more when the scroll ends on an iPhone, where the list puts its own corrections off until then', () => {
    vi.stubGlobal('navigator', { userAgent: 'iPhone' })
    looksAtTheDeviceAgain()
    loadsWhileReading(100)
    pageComesIn(whole)
    const before = wordsInView()
    scrollingEnds()
    expect(wordsInView()).toEqual(before)
  })
})

it('a page on its way is not asked for again', () => {
  loadsWhileReading(100)
  void view.load(false)
  expect(useStore.getState().loadOlder).toHaveBeenCalledTimes(1)
})

describe('at a line for messages not loaded', () => {
  const upper = rows(1, 10)
  const lower = rows(21, 60)
  const around = [...upper, GAP_ROW, ...lower]
  const below = 900
  const above = 600
  const sideOf = (words: Record<string, number>, isBelow: boolean) => Object.fromEntries(Object.entries(words).filter(([seq]) => Number(seq) > 0 && Number(seq) > 20 === isBelow))
  const taller = Object.fromEntries(rows(11, 20).map(({ seq }) => [seq, 74]))

  it.each([
    { what: 'some are still missing', comesIn: [...upper, GAP_ROW, ...rows(15, 20), ...lower] },
    { what: 'the line goes', comesIn: [...upper, ...rows(11, 20), ...lower] },
    { what: 'they came in at its upper edge, asked for from above', comesIn: [...upper, ...rows(11, 14), GAP_ROW, ...lower] },
  ])('read below it, the words below stay: $what', ({ comesIn }) => {
    loadsWhileReading(below, { chat: around, day: [21] }, true)
    expect(useStore.getState().loadOlder).toHaveBeenCalledWith('s1', 'before')
    expectWordsStay(sideOf(wordsInView(), true), () => pageComesIn(comesIn, { day: [], taller }))
  })

  it.each([
    { what: 'some are still missing', comesIn: [...upper, ...rows(11, 14), GAP_ROW, ...lower] },
    { what: 'the line goes', comesIn: [...upper, ...rows(11, 20), ...lower] },
  ])('read above it, the words above stay: $what', ({ comesIn }) => {
    loadsWhileReading(above, { chat: around }, true)
    expect(useStore.getState().loadOlder).toHaveBeenCalledWith('s1', 'after')
    expectWordsStay(sideOf(wordsInView(), false), () => pageComesIn(comesIn, { taller }))
  })

  it.each([
    { from: below, to: above, comesIn: [...upper, GAP_ROW, ...rows(15, 20), ...lower] },
    { from: above, to: below + 100, comesIn: [...upper, ...rows(11, 14), GAP_ROW, ...lower] },
  ])('scrolled past it while the page loads, from $from to $to: the words read now stay', ({ from, to, comesIn }) => {
    loadsWhileReading(from, { chat: around }, true)
    personScrollsTo(to)
    expectWordsStay(sideOf(wordsInView(), to > from), () => pageComesIn(comesIn, { taller }))
  })

  it('read above it while a page for the top is on its way: the newest messages read again below it move nothing', () => {
    loadsWhileReading(above - ROW, { chat: [...rows(2, 10), GAP_ROW, ...lower] })
    expectWordsStay(sideOf(wordsInView(), false), () => pageComesIn([...rows(2, 10), GAP_ROW, ...rows(15, 20), ...lower]))
  })

  it('scrolled far from it while the page loads, where it is not drawn: the words read now stay', () => {
    loadsWhileReading(below, { chat: around }, true)
    personScrollsTo(3500)
    listSettles()
    expect(page.drawn.some(({ seq }) => seq === GAP_ROW.seq)).toBe(false)
    expectWordsStay(wordsInView(), () => pageComesIn([...upper, ...rows(11, 20), ...lower], { taller }))
  })
})

describe('opening at the end', () => {
  const measured = () => page.drawn.filter(({ index, seq }) => virtualizer.measurementsCache[index]!.size === heightOf(seq))
  const gap = () => page.line + page.list - VIEW - page.top

  it.each([
    ['a long conversation', whole, false],
    ['one the browser moves along as it grows', whole, true],
    ['one that does not fill the view', rows(1, 3), false],
  ])('%s is at its end with every row drawn there measured, before anything is painted', (_, chat, anchors) => {
    shows({ chat, follows: true, anchors })
    expect(Math.max(0, gap())).toBe(0)
    expect(page.drawn.at(-1)!.seq).toBe(chat.at(-1)!.seq)
    expect(measured()).toEqual(page.drawn)
    expect(virtualizer.scrollOffset).toBe(page.top)
  })

  it('measures the rows near the end, not the whole conversation', () => {
    shows({ chat: rows(1, 2000), follows: true })
    expect(gap()).toBe(0)
    expect(virtualizer.itemSizeCache.size).toBeLessThan(60)
  })

  it('once its messages come in, when it was opened while they loaded', () => {
    shows({ chat: [], follows: true })
    shows({ chat: whole })
    expect(gap()).toBe(0)
    expect(measured()).toEqual(page.drawn)
  })
})
