import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Platform } from '@cc/platform/ports'
import { createWebPlatform } from '@cc/platform/web'
import { hubHost, machineHost, W1 } from '../packages/agent-host/src/links/reverse-link.test-helpers.js'
import { runCleanups, TOKEN } from '../packages/agent-host/src/links/links-world.test-helpers.js'
import { eventually } from './test-timing.js'
import { useStore } from '../packages/ui/src/store/store.js'
import { resetStore } from '../packages/ui/src/store/store.test-helpers.js'

const s = () => useStore.getState()
let platform: Platform | undefined
beforeEach(resetStore)
afterEach(async () => {
  await platform?.dispose()
  await runCleanups()
})

type Kind = 'message_delta' | 'reasoning_delta'
const SHOWN = { message_delta: 'assistant', reasoning_delta: 'reasoning' } as const

async function joiningAfter(pieces: readonly string[], linked: boolean, kind: Kind = 'message_delta') {
  const machine = await machineHost()
  const hub = linked ? await hubHost(machine.port, { mail: true }) : null
  if (hub) await eventually(() => hub.machine().status === 'connected')
  const id = hub ? `m1.${W1}` : W1
  let said = ''
  const say = (text: string, messageId?: string) => {
    said += text
    const e = { sessionId: W1, text, ...(messageId ? { messageId } : {}) }
    machine.mgr.events.onEvent(kind === 'message_delta' ? { ...e, type: kind, role: 'assistant' } : { ...e, type: kind })
  }
  for (const text of pieces) say(text, kind === 'message_delta' ? 'm1' : undefined)
  const shown = () => (s().chat[id] ?? []).flatMap((it) => (it.kind === SHOWN[kind] ? [it.text] : [])).join('')
  const window = createWebPlatform({ hostUrl: `ws://127.0.0.1:${hub?.port ?? machine.port}`, token: TOKEN })
  platform = window
  await s().attach(window)
  await eventually(() => !!s().sessions[id])
  const whilePageIsHeld = (then: () => Promise<void>) => {
    const { load } = window.messages
    window.messages.load = async (q) => {
      window.messages.load = load
      const rows = await load(q)
      await then()
      return rows
    }
  }
  const isWhole = async () => {
    await eventually(() => shown().endsWith(said.slice(-5)))
    expect(shown()).toBe(kind === 'message_delta' ? said : said.trimStart())
  }
  return { machine, id, say, shown, whilePageIsHeld, isWhole }
}

describe.each([['on this computer', false], ['on a linked computer', true]])('#3265: a reply under way %s', (_where, linked) => {
  it.each(['message_delta', 'reasoning_delta'] as const)('is whole when it is opened in the middle (%s)', async (kind) => {
    const { id, say, isWhole } = await joiningAfter(['  one ', 'two ', 'three '], linked, kind)
    await s().loadHistory(id)
    await isWhole()
    say('four ')
    await isWhole()
  })

  it.each(['message_delta', 'reasoning_delta'] as const)('is whole when pieces arrive before the page is drawn (%s)', async (kind) => {
    const { id, say, shown, whilePageIsHeld, isWhole } = await joiningAfter(['  again ', 'again '], linked, kind)
    whilePageIsHeld(async () => {
      say('again ')
      say('again 4 ')
      await eventually(() => shown().endsWith('4 '))
    })
    await s().loadHistory(id)
    await isWhole()
    say('five ')
    await isWhole()
  })

  it('is whole when it goes on beside a tool call before the page is drawn', async () => {
    const { machine, id, say, shown, whilePageIsHeld } = await joiningAfter(['one '], linked)
    whilePageIsHeld(async () => {
      say('two ', 'm1')
      machine.mgr.events.onEvent({ type: 'tool_call', sessionId: W1, callId: 'c1', summary: { tool: 'Read', title: 'Read', paths: [] } })
      say('three ', 'm1')
      await eventually(() => shown().endsWith('three '))
    })
    await s().loadHistory(id)
    expect(shown()).toBe('one two three ')
  })

  it('is whole when a tool call overtakes its next pieces before the page is drawn', async () => {
    const { machine, id, say, shown, whilePageIsHeld } = await joiningAfter(['one '], linked)
    whilePageIsHeld(async () => {
      machine.mgr.events.onEvent({ type: 'tool_call', sessionId: W1, callId: 'c1', summary: { tool: 'Read', title: 'Read', paths: [] } })
      say('two ', 'm1')
      say('three ', 'm1')
      machine.mgr.events.onEvent({ type: 'tool_call', sessionId: W1, callId: 'c2', summary: { tool: 'Read', title: 'Read', paths: [] } })
      await eventually(() => s().chat[id]?.filter((it) => it.kind === 'tool').length === 2)
    })
    await s().loadHistory(id)
    expect(shown()).toBe('one two three ')
    say('four ', 'm1')
    await eventually(() => shown().includes('four '))
    expect(shown()).toBe('one two three four ')
  })

  it('is whole when it ends before the page is drawn', async () => {
    const { machine, id, say, shown, whilePageIsHeld } = await joiningAfter(['one '], linked)
    whilePageIsHeld(async () => {
      say('two ')
      machine.mgr.events.onEvent({ type: 'turn_complete', sessionId: W1 })
      await eventually(() => shown().endsWith('two '))
    })
    await s().loadHistory(id)
    expect(shown()).toBe('one two ')
    await s().loadHistory(id, { rowsChanged: true })
    expect(shown()).toBe('one two ')
  })

  it('is whole when the connection dropped before the page was drawn', async () => {
    const { machine, id, say, shown, whilePageIsHeld, isWhole } = await joiningAfter(['one '], linked)
    s().focusSession(id)
    await s().loadHistory(id)
    whilePageIsHeld(async () => {
      say('two ')
      await eventually(() => shown().endsWith('two '))
      await machine.bounce(undefined, async () => say('three '))
      await eventually(() => shown().includes('three '))
      say('four ')
      await eventually(() => shown().endsWith('four '))
    })
    await s().loadHistory(id, { rowsChanged: true })
    await isWhole()
  })
})
