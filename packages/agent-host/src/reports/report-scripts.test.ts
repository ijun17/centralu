import { expect, it } from 'vitest'
import { marksPictureDrags } from '../transport/mark-drags.test-helpers.js'
import { CAPTURE_SCRIPT, LINK_RELAY_SCRIPT, withLinkRelay } from './report-scripts.js'

marksPictureDrags('a report', LINK_RELAY_SCRIPT)

it('stands before everything of a report, after a doctype that gives every report the same layout, whatever it starts with itself (#3200)', () => {
  const first = `<!doctype html><script>${LINK_RELAY_SCRIPT}</script>`
  for (const start of ['', '<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">', '<?xml version="1.0"?>\n<!doctype html>', '<title>Costs</title>'])
    expect(withLinkRelay(`${start}<p>hi</p>`)).toBe(`${first}${start}<p>hi</p>`)
  expect(withLinkRelay('\uFEFF<!doctype html><p>hi</p>')).toBe(`${first}<!doctype html><p>hi</p>`)
})

it('asks for elements by tag when it draws a preview, as WebKit before 27.3 keeps a page whose script found something with querySelectorAll until memory runs low (#2925)', () => {
  expect(CAPTURE_SCRIPT).not.toContain('querySelectorAll')
})
