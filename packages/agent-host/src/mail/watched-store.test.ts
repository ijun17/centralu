import { describe, expect, it } from 'vitest'
import type { MailStore } from '../dev-services/store/mailbox.js'
import { watched } from './watched-store.js'

describe('the watched mail store', () => {
  // A store with a repository MailStore does not name: the watch must not depend on the list of repositories
  const store = () => {
    const calls: string[] = []
    const repo = { insert: (x: number) => (calls.push(`insert ${x}`), x + 1), message: () => (calls.push('message'), 'm') }
    return { calls, store: { messages: repo, other: { settle: () => calls.push('settle') }, transaction: <T>(fn: () => T) => fn() } as unknown as MailStore }
  }

  it('tells after each mutator of every repository it holds, whatever its name, and not after a read', () => {
    const { calls, store: raw } = store()
    let told = 0
    const w = watched(raw, () => told++) as unknown as { messages: { insert(x: number): number; message(): string }; other: { settle(): void } }
    expect(w.messages.insert(1)).toBe(2)
    expect(told).toBe(1)
    expect(w.messages.message()).toBe('m')
    expect(told).toBe(1)
    w.other.settle()
    expect(told).toBe(2)
    expect(calls).toEqual(['insert 1', 'message', 'settle'])
    // One watched repository per name, so it can be held and compared
    expect(w.messages).toBe(w.messages)
  })

  it('passes the transaction through', () => {
    const { store: raw } = store()
    expect(watched(raw, () => {}).transaction(() => 7)).toBe(7)
  })
})
