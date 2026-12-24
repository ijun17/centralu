import { expect, it } from 'vitest'
import { WindowTabs } from './window-tabs.js'

const KEY = 'k'.repeat(44)
const OTHER = 'o'.repeat(44)

function tabs() {
  const clock = { at: 0 }
  const ended: string[] = []
  return { clock, ended, tabs: new WindowTabs((code) => ended.push(code), () => clock.at) }
}

it.each([
  [299_999, true],
  [300_000, false],
])('takes an unused code after %i ms: %s', (after, taken) => {
  const t = tabs()
  const code = t.tabs.code(undefined)
  t.clock.at = after
  expect(t.tabs.enter(`${code}.${KEY}`) !== null).toBe(taken)
})

it('keeps the first key once the code is old, and the old code found later ends nothing', () => {
  const t = tabs()
  const code = t.tabs.code(undefined)
  t.tabs.enter(`${code}.${KEY}`)
  t.clock.at = 300_000
  expect(t.tabs.enter(`${code}.${OTHER}`)).toBeNull()
  expect(t.ended).toEqual([])
  t.tabs.code(undefined)
  expect(t.tabs.enter(`${code}.${KEY}`)).toMatchObject({ code })
})
