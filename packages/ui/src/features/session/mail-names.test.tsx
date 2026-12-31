import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@cc/core'
import type { MailItem, MailParty } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import type { AppState } from '../../store/store.js'

let sessions: Record<string, SessionSummary> = {}
vi.mock('../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector({ ...real.useStore.getState(), sessions, machines: { m1: { name: 'Studio' } } } as unknown as AppState)
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})

const { PlatformProvider } = await import('../../app/PlatformProvider.jsx')
const { ConversationMail } = await import('./ConversationMail.jsx')
const { ReplyStrip } = await import('./ReplyStrip.jsx')

const held = (id: string, name: string, machine?: string) => ({ id, name, machine, state: 'idle', pendingQuestions: [] }) as unknown as SessionSummary
const party = (sessionId: string, name: string | null): MailParty => ({ address: `session:h/${sessionId}`, kind: 'session', sessionId, name, state: null })
const mailOf = (sender: MailParty, to: MailParty): MailItem => ({ id: 'm', sender, to, body: 'Go on.', replyTo: null, choice: null, createdAt: 0, unread: false, needsReply: false, answered: false, rootId: 'm', chainSize: 1 })
const platform = { capabilities: { shortcutKeys: { mod: '⌘', alt: '⌥', join: '' } } } as unknown as Platform
const drawn = (node: React.ReactNode) => renderToStaticMarkup(<PlatformProvider platform={platform}>{node}</PlatformProvider>)
const line = (sender: MailParty) => {
  const html = drawn(<ConversationMail mail={mailOf(sender, party('m1.w1', 'Parser'))} sessionId="m1.w1" sent={false} arriving={false} />)
  const part = (id: string) => new RegExp(`data-testid="mail-line-${id}"[^>]*>([^<]*)<`).exec(html)?.[1] ?? null
  return { name: part('party'), computer: part('computer')?.trim() ?? null, title: /title="Open ([^"]*)"/.exec(html)?.[1] ?? null }
}

beforeEach(() => {
  sessions = {}
})

it('a mail in a conversation names a session of this window as it is called now, else as the mail was listed (#3021)', () => {
  expect(line(party('m1.w2', 'Old name on Studio'))).toEqual({ name: 'Old name', computer: 'on Studio', title: null })
  expect(line(party('s1', 'Planner on Desk'))).toEqual({ name: 'Planner on Desk', computer: null, title: null })
  expect(line(party('s1', null))).toEqual({ name: 'A session that is gone', computer: null, title: null })
  sessions = { 'm1.w2': held('m1.w2', 'Lexer', 'm1') }
  expect(line(party('m1.w2', 'Old name on Studio'))).toEqual({ name: 'Lexer', computer: 'on Studio', title: 'Lexer on Studio' })
})

it('a session of this computer has no computer beside its name, whatever the other computer calls it (#3021)', () => {
  sessions = { s1: held('s1', 'Planner') }
  for (const name of ['Planner on Desk', 'Old name on Desk', null]) expect(line(party('s1', name))).toEqual({ name: 'Planner', computer: null, title: 'Planner' })
})

it('the strip over a reply names the session as it is called now (#3021)', () => {
  const sender = party('m1.w2', 'Old name on Studio')
  const strip = () => /data-testid="reply-strip-to" title="([^"]*)">([^<]*)</.exec(drawn(<ReplyStrip mail={mailOf(sender, party('person', null))} answered={false} onClose={() => {}} />))?.slice(1)
  expect(strip()).toEqual(['Old name on Studio', 'Reply to Old name on Studio'])
  sessions = { 'm1.w2': held('m1.w2', 'Lexer', 'm1') }
  expect(strip()).toEqual(['Lexer on Studio', 'Reply to Lexer on Studio'])
})
