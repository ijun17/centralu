import { describe, expect, it } from 'vitest'
import { dedupeNearbyHits, windowAround, windowAroundLines } from './snippet.js'

describe('cutting out the area around a found spot', () => {
  const body = `${'앞'.repeat(400)}은하수 그라데이션${'뒤'.repeat(400)}`

  it('gives context around the word — a 15-character fragment gives no way to tell what it is', () => {
    const s = windowAround(body, '은하수', 160)
    expect(s).toContain('은하수 그라데이션')
    expect(s.length).toBeGreaterThan(300)
    expect(s).toMatch(/^…앞/)
    expect(s).toMatch(/뒤…$/)
  })

  it('gives a short body whole (nothing is cut if there is nothing to cut)', () => {
    expect(windowAround('짧은 말', '짧은', 160)).toBe('짧은 말')
  })

  it('does not return empty-handed even when the word cannot be found', () => {
    const s = windowAround(body, '없는낱말', 50)
    expect(s.length).toBeGreaterThan(0)
  })

  it('collapses a newline to a single space — a multi-line result would break a one-line-per-entry list', () => {
    expect(windowAround('가\n\n나   다', '가', 100)).toBe('가 나 다')
  })
})

describe('sweeping out nearby hits', () => {
  it('treats hits in the same session as one when their seq are close together', () => {
    const hits = [
      { sessionId: 'a', seq: 100 },
      { sessionId: 'a', seq: 103 },
      { sessionId: 'a', seq: 118 },
      { sessionId: 'a', seq: 400 },
    ]
    expect(dedupeNearbyHits(hits)).toEqual([
      { sessionId: 'a', seq: 100 },
      { sessionId: 'a', seq: 400 },
    ])
  })

  it('keeps both if the sessions differ, even with the same seq — they are different stories', () => {
    const hits = [
      { sessionId: 'a', seq: 100 },
      { sessionId: 'b', seq: 100 },
    ]
    expect(dedupeNearbyHits(hits)).toHaveLength(2)
  })

  it('keeps the earliest one (the one that ranks higher in search)', () => {
    const hits = [
      { sessionId: 'a', seq: 200 },
      { sessionId: 'a', seq: 201 },
    ]
    expect(dedupeNearbyHits(hits)[0]!.seq).toBe(200)
  })
})

describe('cutting out the area around a recall hit, its lines kept', () => {
  const context = ['[person] hello', '[mini app "Slider"] ok', '  [person] push to main', '[agent] done'].join('\n')

  it('keeps the line breaks and indentation, and folds spaces inside a line', () => {
    expect(windowAroundLines(context, 'push', 160)).toBe(context)
    expect(windowAroundLines('[person] a \t  b\n  c   d', 'a', 160)).toBe('[person] a b\n  c d')
  })

  it("starts a window cut inside a message with that message's mark, the one at its first line being cut away", () => {
    const long = ['[agent] start', `[mini app "Slider"] ${'x'.repeat(300)} ok`, '  [person] push to main', '[agent] done'].join('\n')
    const s = windowAroundLines(long, 'push', 40)
    expect(s.startsWith('[mini app "Slider"] …')).toBe(true)
    expect(s).toContain('\n  [person] push to main')
    expect(s.split('\n').filter((l) => l.startsWith('[person]'))).toEqual([])
  })

  it.each(['[person, not delivered]', '[person, to the predecessor, not delivered]', '[mini app "a ] b", not delivered]', '[script "ci runner"]'])('a window cut inside a message starts with its mark: %s', (mark) => {
    expect(windowAroundLines(`[agent] start\n${mark} ${'x'.repeat(300)} push`, 'push', 40).startsWith(`${mark} …`)).toBe(true)
  })

  it('takes a mark whole when the window would start inside it, after a line break that says the window starts there', () => {
    const marks = [`[agent] ${'y'.repeat(100)}`, '[session "Worker \\"two\\""] report here', '[agent] done'].join('\n')
    expect(windowAroundLines(marks, 'report', 14).startsWith('…\n[session "Worker \\"two\\""] report')).toBe(true)
  })
})
