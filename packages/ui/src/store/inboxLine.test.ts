import { describe, expect, it } from 'vitest'
import type { InboxItem } from '@cc/core'
import { inboxLine } from './inboxLine.js'

const NOW = new Date(2026, 10, 20, 12, 0).getTime()
const RESET = new Date(2026, 10, 20, 20, 23).getTime()
const NEXT = new Date(2026, 10, 20, 19, 23).getTime()

const row = (over: Partial<InboxItem>): InboxItem => ({ id: 's', projectId: 'p', name: 'Parser', state: 'idle', waitingSince: NOW, ...over })
const line = (over: Partial<InboxItem>) => inboxLine(row(over), NOW)
const card = (detail: NonNullable<InboxItem['pendingApproval']>['detail']) => line({ state: 'waiting_approval', pendingApproval: { requestId: 'r', detail } })

describe('the line of each row of the Inbox (owner, 2026-12-22)', () => {
  it('what needs an answer', () => {
    expect(card({ kind: 'command', command: 'make', cwd: '/' })).toBe('Parser asks for approval')
    expect(line({ state: 'waiting_approval', pendingQuestions: [{ requestId: 'q', questions: [{ question: 'Which branch?', header: '', options: [], multiSelect: false }] }] })).toBe('Parser asks: Which branch?')
    expect(line({ name: 'playwright', proposal: { kind: 'mcp', name: 'playwright' } })).toBe('The assistant wants to install the MCP server playwright')
    expect(line({ name: 'weekly', proposal: { kind: 'skill', name: 'weekly' } })).toBe('The assistant wants to save the skill weekly')
  })

  it('an error, with its text when the host sent it', () => {
    expect(line({ state: 'error', lastError: 'the API key is not valid' })).toBe('Parser stopped with an error: the API key is not valid')
    expect(line({ state: 'error' })).toBe('Parser stopped with an error')
  })

  it('a stop Centralu continues by itself, and one it does not', () => {
    const at = NOW
    expect(line({ interruption: { reason: 'network', at, autoContinue: { tries: 1 } } })).toBe('Parser lost the network. It continues when the network is back')
    expect(line({ interruption: { reason: 'network', at, gaveUpAfter: 5 } })).toBe('Parser stopped: the network was lost. Centralu gave up after 5 tries')
    expect(line({ interruption: { reason: 'sign_in', at, autoContinue: { tries: 1 } } })).toBe('Parser lost its sign-in. It continues when you sign in again')
    expect(line({ interruption: { reason: 'sign_in', at } })).toBe('Parser stopped: its sign-in was lost')
    expect(line({ interruption: { reason: 'network', at } })).toBe('Parser stopped: the network was lost')
    expect(line({ interruption: { reason: 'limit', at, autoContinue: { at: NEXT, tries: 0 } } })).toBe('Parser reached its usage limit. It continues at 19:23')
    expect(line({ interruption: { reason: 'limit', at, resetAt: RESET } })).toBe('Parser stopped at its usage limit, which resets at 20:23')
    expect(line({ interruption: { reason: 'limit', at, resetAt: RESET, gaveUpAfter: 1 } })).toBe('Parser stopped at its usage limit, which resets at 20:23. Centralu gave up after 1 try')
    expect(line({ interruption: { reason: 'limit', at } })).toBe('Parser stopped at its usage limit')
  })

  it('a stop with its process or its computer, one its tool made, and a long reconnect', () => {
    const at = NOW
    expect(line({ interruption: { reason: 'quit', at } })).toBe('Parser stopped because Centralu quit or restarted')
    expect(line({ interruption: { reason: 'shutdown', at } })).toBe('Parser stopped because the computer shut down, restarted or signed out')
    expect(line({ state: 'waiting_input', interruption: { reason: 'interrupted', at } })).toBe('Parser was interrupted before it finished')
    expect(line({ state: 'working', interruption: { reason: 'reconnecting', at } })).toBe('Parser has been retrying for more than 5 minutes')
  })

  it('a message the agent never got (#3111)', () => {
    expect(line({ interruption: { reason: 'interrupted', at: NOW, undelivered: true } })).toBe('Parser stopped before it got your message. Send it again')
  })

  it('a message the agent never got, after the stop, the error or the wait that came with it (#3166)', () => {
    const lost = { at: NOW, undelivered: true }
    expect(line({ interruption: { ...lost, reason: 'limit', resetAt: RESET } })).toBe('Parser stopped at its usage limit, which resets at 20:23. It did not get your message. Send it again')
    expect(line({ interruption: { ...lost, reason: 'network', autoContinue: { tries: 1 } } })).toBe('Parser lost the network. It continues when the network is back. It did not get your message. Send it again')
    const failed = (lastError: string) => line({ state: 'error', lastError, interruption: { ...lost, reason: 'interrupted' } })
    for (const said of ['the tool crashed', 'the tool crashed.']) expect(failed(said)).toBe('Parser stopped with an error: the tool crashed. It did not get your message. Send it again')
  })

  it('a new app, and what it may do', () => {
    const arrival = { key: 'p/a', projectId: 'p', appId: 'a', title: 'Board', asks: ['Read this project'], at: NOW }
    expect(line({ name: 'Board', arrival })).toBe('Board is a new mini app. Can read this project')
  })
})
