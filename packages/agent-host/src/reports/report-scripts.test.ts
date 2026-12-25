import { expect, it } from 'vitest'
import { marksPictureDrags } from '../transport/mark-drags.test-helpers.js'
import { LINK_RELAY_SCRIPT, withLinkRelay } from './report-scripts.js'

marksPictureDrags('a report', LINK_RELAY_SCRIPT)

it('stands before everything of a report but its doctype, which has to stay first for the page to keep its layout (#3200)', () => {
  const relay = `<script>${LINK_RELAY_SCRIPT}</script>`
  for (const start of ['', '<!doctype html>', '\uFEFF\n<!DOCTYPE html PUBLIC "x">', '<!-- a --> <!-- <!doctype b> -->\n<!doctype html>', '<?xml version="1.0"?>\n<!doctype html>', '<!--><!---><!-- a --!><!doctype html>'])
    expect(withLinkRelay(`${start}<p>hi</p>`)).toBe(`${start}${relay}<p>hi</p>`)
  for (const each of ['<!-- a -->', '<!-->', '<!--->', '<?a>']) {
    const many = each.repeat(20_000)
    expect(withLinkRelay(many) === `${relay}${many}`, each).toBe(true)
  }
})
