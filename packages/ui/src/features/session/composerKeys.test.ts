import { describe, expect, it } from 'vitest'
import { autocompleteKeyAction, isComposerSendKey, type ComposerKey } from './composerKeys.js'

const key = (over: Partial<ComposerKey> = {}): ComposerKey => ({
  key: 'Enter',
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  composing: false,
  ...over,
})

describe('isComposerSendKey — with the setting off (default)', () => {
  it('plain Enter sends', () => {
    expect(isComposerSendKey(key(), false)).toBe(true)
  })

  it('Shift+Enter breaks the line', () => {
    expect(isComposerSendKey(key({ shiftKey: true }), false)).toBe(false)
  })

  it('pressing a modifier key too still sends — some people already sent with Cmd+Enter before turning the setting on', () => {
    expect(isComposerSendKey(key({ metaKey: true }), false)).toBe(true)
    expect(isComposerSendKey(key({ ctrlKey: true }), false)).toBe(true)
  })
})

describe('isComposerSendKey — with the setting on', () => {
  it('plain Enter does not send (the composer breaks the line as usual)', () => {
    expect(isComposerSendKey(key(), true)).toBe(false)
  })

  it('Shift+Enter still breaks the line', () => {
    expect(isComposerSendKey(key({ shiftKey: true }), true)).toBe(false)
  })

  it('Cmd+Enter and Ctrl+Enter both send — accepted regardless of keyboard', () => {
    expect(isComposerSendKey(key({ metaKey: true }), true)).toBe(true)
    expect(isComposerSendKey(key({ ctrlKey: true }), true)).toBe(true)
  })

  it('sends even with Shift mixed in, as long as a modifier key is held — someone pressing Shift+Cmd+Enter still means to send', () => {
    expect(isComposerSendKey(key({ metaKey: true, shiftKey: true }), true)).toBe(true)
  })
})

describe('isComposerSendKey — while the IME is composing a character', () => {
  it('plain Enter does not send even with the setting off', () => {
    expect(isComposerSendKey(key({ composing: true }), false)).toBe(false)
  })

  it('Cmd+Enter does not send even with the setting on', () => {
    expect(isComposerSendKey(key({ composing: true, metaKey: true }), true)).toBe(false)
  })
})

describe('isComposerSendKey — a key that is not Enter', () => {
  it('is never involved, under either setting', () => {
    expect(isComposerSendKey(key({ key: 'a' }), false)).toBe(false)
    expect(isComposerSendKey(key({ key: 'a', metaKey: true }), true)).toBe(false)
  })
})

describe('autocompleteKeyAction (#842 item 12)', () => {
  const k = (key: string, shiftKey = false) => ({ key, shiftKey })

  it('moves with the arrows, closes on Esc, and picks on Enter and Tab', () => {
    expect(autocompleteKeyAction(k('ArrowDown'))).toBe('down')
    expect(autocompleteKeyAction(k('ArrowUp'))).toBe('up')
    expect(autocompleteKeyAction(k('Escape'))).toBe('close')
    expect(autocompleteKeyAction(k('Enter'))).toBe('pick')
    expect(autocompleteKeyAction(k('Tab'))).toBe('pick')
  })

  it('leaves Shift+Tab to move focus back and Shift+Enter to break the line', () => {
    expect(autocompleteKeyAction(k('Tab', true))).toBeNull()
    expect(autocompleteKeyAction(k('Enter', true))).toBeNull()
    expect(autocompleteKeyAction(k('a'))).toBeNull()
  })
})
