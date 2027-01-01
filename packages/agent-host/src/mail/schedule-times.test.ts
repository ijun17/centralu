import { afterEach, describe, expect, it, vi } from 'vitest'
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../kernel/time-constants.js'
import { momentOf, momentText, nextOf, readZoneAgain, repeatOf, repeatWords } from './schedule-times.js'

afterEach(() => void vi.unstubAllEnvs())
const inZone = (zone: string) => vi.stubEnv('TZ', zone)
const local = (text: string) => momentOf(text, 0) ?? NaN

function times(every: string, from: string, n: number): string[] {
  const repeat = repeatOf(every)!
  const out: string[] = []
  for (let at = local(from); out.length < n; ) {
    at = nextOf(repeat, at) ?? NaN
    out.push(momentText(at))
  }
  return out
}

describe('the next time of a repeat', () => {
  it.each([
    ['0 9 * * *', ['2027-01-04 09:00', '2027-01-05 09:00', '2027-01-06 09:00']],
    ['0 9 * * 1-5', ['2027-01-04 09:00', '2027-01-05 09:00', '2027-01-06 09:00']],
    ['30 8 * * 0', ['2027-01-10 08:30', '2027-01-17 08:30', '2027-01-24 08:30']],
    ['30 8 * * 7', ['2027-01-10 08:30', '2027-01-17 08:30', '2027-01-24 08:30']],
    ['*/20 22-23 * * 6', ['2027-01-09 22:00', '2027-01-09 22:20', '2027-01-09 22:40']],
    ['5,50 * * * *', ['2027-01-03 12:50', '2027-01-03 13:05', '2027-01-03 13:50']],
    ['0 0 31 * *', ['2027-01-31 00:00', '2027-03-31 00:00', '2027-05-31 00:00']],
    ['0 12 29 2 *', ['2028-02-29 12:00', '2032-02-29 12:00', '2036-02-29 12:00']],
    ['0 6 1 * 1', ['2027-01-04 06:00', '2027-01-11 06:00', '2027-01-18 06:00']],
  ])('%s', (every, expected) => {
    inZone('Asia/Seoul')
    expect(times(every, '2027-01-03 12:07', 3)).toEqual(expected)
  })

  it('is after the moment given, never the moment itself', () => {
    inZone('UTC')
    expect(times('0 9 * * *', '2027-01-03 09:00', 1)).toEqual(['2027-01-04 09:00'])
    expect(times('0 9 * * *', '2027-01-03 08:59', 1)).toEqual(['2027-01-03 09:00'])
  })

  it.each(['', '0 9 * *', '0 9 * * * *', '60 9 * * *', '0 24 * * *', '0 9 0 * *', '0 9 * 13 *', '0 9 * * 8', '5-1 * * * *', '*/0 * * * *', '0 9 * * MON', '@daily', 'a b c d e'])('reads %j as no repeat', (every) => {
    expect(repeatOf(every)).toBeNull()
  })

  it('has no next time for a day that never comes', () => {
    expect(nextOf(repeatOf('0 9 30 2 *')!, local('2027-01-03 12:00'))).toBeNull()
  })

  it('runs once, an hour later, on the day its hour does not exist', () => {
    inZone('America/New_York')
    expect(times('30 2 * * *', '2027-03-13 12:00', 2)).toEqual(['2027-03-14 03:30', '2027-03-15 02:30'])
  })

  it('runs once in the hour that comes twice', () => {
    inZone('America/New_York')
    const repeat = repeatOf('30 1 * * *')!
    const first = nextOf(repeat, local('2027-11-06 12:00'))!
    expect(momentText(first)).toBe('2027-11-07 01:30')
    expect(momentText(nextOf(repeat, first)!)).toBe('2027-11-08 01:30')
    expect(nextOf(repeat, first)! - first).toBe(DAY_MS + HOUR_MS)
    const hourly = repeatOf('0 * * * *')!
    const one = nextOf(hourly, local('2027-11-07 00:30'))!
    expect(nextOf(hourly, one)! - one).toBe(2 * HOUR_MS)
  })

  it('follows the computer to another zone', () => {
    inZone('Asia/Seoul')
    const ran = local('2027-01-04 09:00')
    inZone('Europe/Berlin')
    expect(momentText(nextOf(repeatOf('0 9 * * *')!, ran)!)).toBe('2027-01-04 09:00')
    expect(nextOf(repeatOf('0 9 * * *')!, ran)! - ran).toBe(8 * HOUR_MS)
  })

  it('keeps the zone the host was started with by TZ when it reads the zone again', () => {
    inZone('Asia/Seoul')
    readZoneAgain()
    expect(momentText(0)).toBe('1970-01-01 09:00')
  })
})

describe('a moment given in words', () => {
  it('takes a span or a local date and time, and nothing else', () => {
    inZone('Asia/Seoul')
    expect(momentOf('30m', 1000)).toBe(1000 + 30 * MINUTE_MS)
    expect(momentOf('2h', 1000)).toBe(1000 + 2 * HOUR_MS)
    expect(momentText(local('2027-01-03 09:00'))).toBe('2027-01-03 09:00')
    expect(momentText(local('2027-01-03T09:00'))).toBe('2027-01-03 09:00')
    for (const wrong of ['tomorrow', '09:00', '2027-02-30 09:00', '2027-13-01 09:00', '2027-01-03 24:00', '2027-01-03 09:60', '2027-01-03', '99999999999999d']) expect(momentOf(wrong, 0), wrong).toBeNull()
  })
})

it.each([
  ['0 9 * * *', 'Every day at 09:00'],
  ['5 17 * * 1-5', 'Weekdays at 17:05'],
  ['0 9 * * 1', 'Every Monday at 09:00'],
  ['0 9 * * 7', 'Every Sunday at 09:00'],
  ['0 * * * *', 'Every hour'],
  ['15 * * * *', 'Every hour at :15'],
  ['*/20 8-18 * * 1-5', 'Every 20 minutes from 08:00 to 18:59, weekdays'],
  ['* * * * *', 'Every minute'],
  ['*/5 * * * *', 'Every 5 minutes'],
  ['*/30 * * * 6,0', 'Every 30 minutes, every Saturday and Sunday'],
  ['0 9-17 * * *', 'Every hour from 09:00 to 17:00'],
  ['15 9-17 * * 1', 'Every hour from 09:15 to 17:15, every Monday'],
  ['0 9 * * 1,3,5', 'Every Monday, Wednesday and Friday at 09:00'],
  ['0 9 * * 0,7', 'Every Sunday at 09:00'],
  ['30 6 1 * *', 'Day 1 of every month at 06:30'],
  ['*/10 * 15 * *', 'Every 10 minutes, day 15 of every month'],
  ...['*/7 * * * *', '0 */2 * * *', '0,30 9 * * *', '0 9 1 * 1', '0 9 1 6 *', '0 9 * * 2-4', '5-10 9 * * *', '0 9 31 * *', '0 9-9 * * *'].map((odd): [string, string] => [odd, odd]),
])('says %s as %s', (every, words) => {
  expect(repeatWords(every)).toBe(words)
})
