import { act, createElement, Fragment, useLayoutEffect, useReducer, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import { GAP_ROW } from '../../../store/historyGap.js'
import { useStore, type ChatItem } from '../../../store/store.js'
import { AroundCommit } from './AroundCommit.jsx'
import { useMissingRows } from './useMissingRows.js'

const ROW = 100
const VIEW = 500
const DRAWN_BEYOND = 500
const { loadOlder } = useStore.getState()

const rows = (from: number, to: number): ChatItem[] => Array.from({ length: to - from + 1 }, (_, i) => ({ kind: 'assistant', seq: from + i, text: '' }))
const newest = rows(35, 84)
const whole = rows(1, 84)

const page = { top: 0, list: 0, line: 0, writes: 0, reads: 0 }
const keepInside = (top: number) => Math.max(0, Math.min(top, page.line + page.list - VIEW))
const scroller = {
  clientHeight: VIEW,
  getBoundingClientRect: () => ({ top: 0 }),
  get scrollTop() {
    return page.top
  },
  set scrollTop(top: number) {
    page.writes++
    page.top = keepInside(top)
  },
}
const list = {
  getBoundingClientRect: () => {
    page.reads++
    return { top: page.line - page.top }
  },
  querySelector: (row: string) => {
    const drawn = virtualizer.getVirtualItems().find(({ index }) => row === `[data-index="${index}"]`)
    return drawn?.size ? { offsetHeight: ROW + (scene.redrawn[Number(drawn.key)] ?? drawn.size - ROW) } : null
  },
}

type Scene = { session: string; taller: Record<number, number>; redrawn: Record<number, number>; line: number; seenTop: number; follows: boolean; browserMoves: number }
let scene: Scene
let virtualizer: Virtualizer<HTMLDivElement, Element>
let view: ReturnType<typeof useMissingRows>
let frames: FrameRequestCallback[]
let root: Root

function laidOut(chat: ChatItem[]): VirtualItem[] {
  let end = 0
  return chat.map((it, index) => {
    const start = end
    const size = ROW + (scene.taller[it.seq] ?? 0)
    end += size
    return { index, key: it.seq, start, size, end, lane: 0 }
  })
}

function Painted({ height }: { height: number }) {
  useLayoutEffect(() => {
    page.list = height
    page.line = scene.line
    page.top = keepInside(page.top + scene.browserMoves)
    scene.browserMoves = 0
  })
  return null
}

function Chat() {
  const chat = useStore((s) => s.chat[scene.session]) ?? []
  const measured = laidOut(chat)
  const seen = scene.seenTop - scene.line
  virtualizer.measurementsCache = measured
  const drawn = measured.filter((r) => r.end > seen - DRAWN_BEYOND && r.start < seen + VIEW + DRAWN_BEYOND)
  virtualizer.getVirtualItems = Object.assign(() => drawn, { updateDeps() {} })
  const [, drawAgain] = useReducer((times: number) => times + 1, 0)
  virtualizer.resizeItem = (index, size) => {
    if (size === measured[index]!.size) return
    scene.taller = { ...scene.taller, [chat[index]!.seq]: size - ROW }
    drawAgain()
  }
  view = useMissingRows({
    sessionId: scene.session,
    scrollRef: useRef(scroller as unknown as HTMLDivElement),
    chat,
    virtualizer,
    stickToBottom: { current: scene.follows },
  })
  view.listRef.current = list as unknown as HTMLDivElement
  return createElement(
    Fragment,
    null,
    createElement(Painted, { height: measured.at(-1)?.end ?? 0 }),
    createElement(AroundCommit<ReturnType<typeof view.rowBefore>>, { before: view.rowBefore, after: view.keepRow }),
  )
}

function shows(change: Partial<Scene> & { chat?: ChatItem[]; loading?: boolean } = {}) {
  const { chat, loading, ...rest } = change
  act(() => {
    Object.assign(scene, rest)
    useStore.setState((s) => ({
      chat: { ...s.chat, [scene.session]: [...(chat ?? s.chat[scene.session] ?? [])] },
      history: { ...s.history, [scene.session]: { oldestSeq: 35, more: true, loading: loading ?? s.history[scene.session]?.loading ?? false } },
    }))
  })
}

function loadsWhileReading(top: number, first: Parameters<typeof shows>[0] = {}, inGap = false) {
  shows({ chat: newest, ...first, seenTop: top })
  page.top = top
  void view.load(inGap)
  shows({ loading: true })
}
const personScrollsTo = (top: number) => void (page.top = top)
const itsEventComes = () => shows({ seenTop: page.top })
const pageComesIn = (chat: ChatItem[], rest: Partial<Scene> = {}) => shows({ chat, loading: false, ...rest })
const onScreen = (seq: number) => page.line + virtualizer.measurementsCache.find((r) => r.key === seq)!.start - page.top

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  frames = []
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f))
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} })
  Object.assign(page, { top: 0, list: 0, line: 0, writes: 0, reads: 0 })
  scene = { session: 's1', taller: {}, redrawn: {}, line: 0, seenTop: 0, follows: false, browserMoves: 0 }
  virtualizer = {} as typeof virtualizer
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
})

describe('what is read stays in place as earlier messages come in', () => {
  it('and as they turn out taller than expected', () => {
    loadsWhileReading(100)
    pageComesIn(whole)
    expect([page.top, onScreen(36)]).toEqual([3500, 0])
    itsEventComes()
    shows({ taller: { 33: 200 } })
    expect([page.top, onScreen(36)]).toEqual([3700, 0])
  })

  it('also when the line above them goes with the last page', () => {
    loadsWhileReading(0, { line: 40 })
    pageComesIn(whole, { line: 0 })
    expect([page.top, onScreen(35)]).toEqual([3360, 40])
  })

  it('also when the line above them stays for the next page', () => {
    loadsWhileReading(0, { line: 40 })
    pageComesIn(whole)
    expect([page.top, onScreen(35)]).toEqual([3400, 40])
  })

  it('also when the first message is drawn without its day line once others stand above it: its text stays', () => {
    loadsWhileReading(0, { line: 40 })
    const textAt = onScreen(35) + 40
    pageComesIn(whole, { redrawn: { 35: -40 } })
    expect(onScreen(36)).toBe(140)
    itsEventComes()
    expect([onScreen(35), onScreen(36)]).toEqual([textAt, 140])
    shows({ taller: { 33: 200, 35: -40 } })
    expect([onScreen(35), onScreen(36)]).toEqual([textAt, 140])
    shows({ redrawn: { 35: 10 } })
    expect([onScreen(35), onScreen(36)]).toEqual([textAt, 190])
  })

  it('also when that first message is partly above the view: it is measured before it is shown', () => {
    loadsWhileReading(50)
    pageComesIn(whole, { redrawn: { 35: -40 } })
    itsEventComes()
    expect([onScreen(35), onScreen(36)]).toEqual([-10, 50])
  })

  it('a first message that fills the view and grows at its end while the page is on its way is not moved', () => {
    loadsWhileReading(0, { taller: { 35: 900 } })
    shows({ redrawn: { 35: 950 } })
    expect([page.top, onScreen(36)]).toEqual([0, 1050])
  })

  it('also when the first message folds into the line of those that came in above it: the messages below stay', () => {
    loadsWhileReading(0, { line: 40 })
    pageComesIn(whole, { taller: { 35: -ROW } })
    expect(onScreen(36)).toBe(140)
    itsEventComes()
    expect(onScreen(36)).toBe(140)
    shows({ taller: { 33: 200, 35: -ROW } })
    expect(onScreen(36)).toBe(140)
  })

  it('also when the message below that line gets the day line then: its text stays', () => {
    loadsWhileReading(0, { line: 40 })
    pageComesIn(whole, { taller: { 35: -ROW }, redrawn: { 36: 40 } })
    itsEventComes()
    expect([onScreen(36), onScreen(37)]).toEqual([100, 240])
    shows({ taller: { 33: 200, 35: -ROW, 36: 40 } })
    expect([onScreen(36), onScreen(37)]).toEqual([100, 240])
  })

  it('also a message that fills the view and grows at its end', () => {
    loadsWhileReading(300, { taller: { 36: 900 } })
    shows({ taller: { 36: 950 } })
    expect(page.top).toBe(300)
  })

  it('also the middle of a message that fills the view, as the one above it grows', () => {
    loadsWhileReading(300, { taller: { 36: 900 } })
    shows({ taller: { 35: 60, 36: 900 } })
    expect([page.top, onScreen(36)]).toEqual([360, -200])
  })

  it('a conversation that follows its end is left to that', () => {
    loadsWhileReading(100, { follows: true })
    pageComesIn(whole)
    expect(page.top).toBe(100)
  })

  it('a row that leaves the conversation takes nothing with it: the view stays where it is', () => {
    loadsWhileReading(100)
    shows({ chat: newest.filter((it) => it.seq !== 36) })
    expect(page.top).toBe(100)
  })

  it('a row that leaves after the page came in: the next one is held in its place', () => {
    loadsWhileReading(100)
    pageComesIn(whole)
    itsEventComes()
    shows({ chat: whole.filter((it) => it.seq !== 36) })
    expect([page.top, onScreen(37)]).toEqual([3500, 0])
    shows({ taller: { 33: 200 } })
    expect([page.top, onScreen(37)]).toEqual([3700, 0])
  })

  it('scrolled on down after the page came in, a row passed on the way grows: the rows read now stay', () => {
    loadsWhileReading(100)
    pageComesIn(whole)
    personScrollsTo(4200)
    itsEventComes()
    shows({ taller: { 40: 200 } })
    expect([page.top, onScreen(43)]).toEqual([4400, 0])
  })

  it('scrolled on until a last sliver of the held message shows, then it grows: the messages below stay', () => {
    loadsWhileReading(100)
    pageComesIn(whole)
    personScrollsTo(3599)
    itsEventComes()
    shows({ taller: { 36: 200 } })
    expect([page.top, onScreen(37)]).toEqual([3799, 1])
  })

  it('another conversation opened meanwhile is not moved', () => {
    loadsWhileReading(100)
    shows({ session: 's2', chat: whole, loading: false })
    expect(page.top).toBe(100)
  })

  it('with no page on its way, nothing on the page is measured', () => {
    shows({ chat: newest })
    page.reads = 0
    shows({ taller: { 40: 50 } })
    expect(page.reads).toBe(0)
  })

  it('a page on its way is not asked for again', () => {
    loadsWhileReading(100)
    void view.load(false)
    expect(useStore.getState().loadOlder).toHaveBeenCalledTimes(1)
  })

  it('nothing is written while nothing moves, so a scroll under way goes on', () => {
    loadsWhileReading(100)
    page.writes = 0
    shows()
    expect(page.writes).toBe(0)
  })
})

describe('the page is in, and the list still draws the rows of the old place until the scroll event comes', () => {
  const drawnNow = () => virtualizer.getVirtualItems().map((r) => Number(r.key))

  it('the last of them turns out taller: what is read stays in place', () => {
    loadsWhileReading(100)
    pageComesIn(whole)
    expect(drawnNow().at(-1)).toBe(11)
    shows({ taller: { 11: 400 } })
    expect([page.top, onScreen(36)]).toEqual([3900, 0])
  })

  it('all of them turn out taller: what is read stays in place', () => {
    loadsWhileReading(100)
    pageComesIn(whole)
    expect(drawnNow()).toHaveLength(11)
    shows({ taller: Object.fromEntries(drawnNow().map((seq) => [seq, 50])) })
    expect([page.top, onScreen(36)]).toEqual([4050, 0])
  })

  it('also in the middle of a message that fills the view', () => {
    loadsWhileReading(300, { taller: { 36: 900 } })
    pageComesIn(whole)
    expect(drawnNow().at(-1)).toBe(13)
    shows({ taller: { 36: 900, 13: 400 } })
    expect([page.top, onScreen(36)]).toEqual([4100, -200])
  })

  it('also after a small scroll the app has not heard of yet', () => {
    loadsWhileReading(100)
    pageComesIn(whole)
    personScrollsTo(3560)
    shows({ taller: { 11: 400 } })
    expect([page.top, onScreen(37)]).toEqual([3960, 40])
  })

  it('also after the conversation followed its end for a moment', () => {
    loadsWhileReading(100)
    pageComesIn(whole)
    shows({ follows: true, taller: { 11: 400 } })
    expect(page.top).toBe(3500)
    personScrollsTo(3900)
    shows({ follows: false })
    shows({ taller: { 11: 500 } })
    expect([page.top, onScreen(36)]).toEqual([4000, 0])
  })
})

describe('a scroll the app has not heard of yet is kept', () => {
  it('to the very top after the page came in, then rows turn out taller: still the very top', () => {
    loadsWhileReading(0)
    pageComesIn(whole)
    itsEventComes()
    personScrollsTo(0)
    shows({ taller: { 33: 74 } })
    expect(page.top).toBe(0)
  })

  it('far up, then a message is written, then the page comes in: the rows scrolled to stay', () => {
    loadsWhileReading(3000)
    personScrollsTo(100)
    shows({ chat: [...newest, ...rows(85, 85)] })
    expect([page.top, onScreen(36)]).toEqual([100, 0])
    pageComesIn(rows(1, 85))
    expect([page.top, onScreen(36)]).toEqual([3500, 0])
  })

  it('far down, then a row passed on the way turns out taller: the rows scrolled to stay', () => {
    loadsWhileReading(100)
    personScrollsTo(3000)
    shows({ taller: { 40: 200 } })
    expect([page.top, onScreen(65)]).toEqual([3200, 0])
  })

  it('to the very end, then rows above get shorter: still the very end', () => {
    loadsWhileReading(4000)
    personScrollsTo(4500)
    shows({ taller: { 71: -60 } })
    expect([page.top, page.list - VIEW]).toEqual([4440, 4440])
  })

  it('a little up while the browser itself makes room for the page: moved once, by the page', () => {
    loadsWhileReading(100)
    personScrollsTo(70)
    pageComesIn(whole, { browserMoves: 3400 })
    expect([page.top, onScreen(36)]).toEqual([3470, 30])
  })
})

it('near the end, the browser cuts the view as rows above get shorter: what is read stays in place', () => {
  loadsWhileReading(4480)
  expect(onScreen(80)).toBe(20)
  shows({ taller: { 76: -60 } })
  expect([page.top, onScreen(80)]).toEqual([4420, 20])
})

describe('at a line for messages not loaded', () => {
  const upper = rows(1, 10)
  const lower = rows(21, 60)
  const around = [...upper, GAP_ROW, ...lower]

  it('read below it, the rows below stay, also as the few new rows in view turn out taller', () => {
    loadsWhileReading(900, { chat: around }, true)
    expect(useStore.getState().loadOlder).toHaveBeenCalledWith('s1', 'before')
    pageComesIn([...upper, ...rows(19, 20), ...lower])
    expect([page.top, onScreen(21)]).toEqual([1000, 200])
    itsEventComes()
    shows({ taller: { 19: 74 } })
    expect([page.top, onScreen(21)]).toEqual([1074, 200])
  })

  it('read above it, the rows above stay', () => {
    loadsWhileReading(600, { chat: around }, true)
    expect(useStore.getState().loadOlder).toHaveBeenCalledWith('s1', 'after')
    pageComesIn([...upper, ...rows(11, 12), GAP_ROW, ...lower])
    expect(page.top).toBe(600)
  })

  it('read above it, a message that begins above the view stays, not the line', () => {
    loadsWhileReading(1150, { chat: around, taller: { 10: 400 } }, true)
    pageComesIn([...upper, ...rows(11, 12), GAP_ROW, ...lower])
    expect(page.top).toBe(1150)
  })

  it('read above it, then scrolled below it, the first message there loses its day line to those that came in above the line: its text stays', () => {
    loadsWhileReading(600, { chat: around }, true)
    expect(useStore.getState().loadOlder).toHaveBeenCalledWith('s1', 'after')
    personScrollsTo(1000)
    itsEventComes()
    expect(onScreen(21)).toBe(100)
    pageComesIn([...upper, ...rows(11, 12), GAP_ROW, ...lower], { redrawn: { 21: -40 } })
    expect([onScreen(21), onScreen(22)]).toEqual([140, 200])
  })

  it('scrolled past it while the page loads, the rows read now stay, not those read before', () => {
    loadsWhileReading(900, { chat: around }, true)
    personScrollsTo(620)
    itsEventComes()
    expect(onScreen(21)).toBe(480)
    pageComesIn([...upper, GAP_ROW, ...rows(19, 20), ...lower])
    expect(page.top).toBe(620)
  })
})

describe("the list's own corrections", () => {
  const off = () => virtualizer.shouldAdjustScrollPositionOnItemSizeChange?.({} as VirtualItem, 1, virtualizer) === false

  it('are off from the start of a load until the new rows are measured', async () => {
    let answer = () => {}
    useStore.setState({ loadOlder: () => new Promise<void>((done) => (answer = () => done())) })
    expect(off()).toBe(false)
    loadsWhileReading(100)
    expect(off()).toBe(true)
    pageComesIn(whole)
    answer()
    for (let frame = 0; frame < 10; frame++) {
      await vi.waitFor(() => expect(frames).toHaveLength(1))
      expect(off()).toBe(true)
      frames.pop()!(0)
    }
    await vi.waitFor(() => expect(off()).toBe(false))
  })

  it('stay off when a second load starts before the first has let go', async () => {
    const answers: (() => void)[] = []
    useStore.setState({ loadOlder: () => new Promise<void>((done) => answers.push(done)) })
    const framesPass = async (count: number) => {
      for (let frame = 0; frame < count; frame++) {
        await vi.waitFor(() => expect(frames).toHaveLength(1))
        frames.pop()!(0)
      }
    }
    loadsWhileReading(100)
    pageComesIn(rows(20, 84))
    answers[0]!()
    await framesPass(9)
    void view.load(false)
    shows({ loading: true })
    await framesPass(1)
    await new Promise(setImmediate)
    expect(off()).toBe(true)
    pageComesIn(whole)
    answers[1]!()
    await framesPass(10)
    await vi.waitFor(() => expect(off()).toBe(false))
  })

  it('are back on in another conversation opened meanwhile', () => {
    loadsWhileReading(100)
    shows({ session: 's2', chat: whole, loading: false })
    expect(off()).toBe(false)
  })
})
