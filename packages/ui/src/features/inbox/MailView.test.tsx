import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { MailItem, MailParty } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import { PlatformProvider } from '../../app/PlatformProvider.jsx'
import { MailView } from './MailView.js'
import { mailPane } from '../session/mailPane.js'

const PERSON: MailParty = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
const CENTRALU: MailParty = { address: 'centralu', kind: 'centralu', sessionId: null, name: null, state: null }
const PARSER: MailParty = { address: 'session:h/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }
const mail = (id: string, more: Partial<MailItem> = {}): MailItem => ({
  id, sender: PARSER, to: PERSON, body: `Body ${id}`, replyTo: null, choice: null, createdAt: 0, unread: false, needsReply: true, answered: false, rootId: id, chainSize: 1, ...more,
})

const platform = { capabilities: { shortcutKeys: { mod: '⌘', alt: '⌥', join: '' } } } as unknown as Platform

function view(m: MailItem): string {
  return renderToStaticMarkup(
    <PlatformProvider platform={platform}>
      <MailView shows={{ mail: m, thread: [m] }} onOpenSession={() => {}} />
    </PlatformProvider>,
  )
}

describe('what a mail’s pane holds (B17)', () => {
  it('a session’s mail to the person: that session’s header, the reply box, and Done while it waits', () => {
    expect(mailPane(mail('m1'))).toEqual({ sessionId: 's1', reply: true, waits: true })
    expect(mailPane(mail('m1', { needsReply: false }))).toEqual({ sessionId: 's1', reply: true, waits: false })
  })

  it('the person’s own mail: the header of the session it went to, with no reply box', () => {
    expect(mailPane(mail('m1', { sender: PERSON, to: PARSER }))).toEqual({ sessionId: 's1', reply: false, waits: false })
  })

  it('Centralu’s notice: no session header, and no reply', () => {
    expect(mailPane(mail('m1', { sender: CENTRALU, needsReply: false }))).toEqual({ sessionId: null, reply: false, waits: false })
    expect(mailPane(mail('m1', { sender: { ...CENTRALU, kind: 'centralu_elsewhere', name: 'Centralu on Box' }, needsReply: false }))).toEqual({ sessionId: null, reply: false, waits: false })
  })
})

describe('a mail’s pane', () => {
  it('that waits on the person takes their words and Done, with no needs-reply switch', () => {
    const html = view(mail('m1'))
    expect(html).toContain('data-testid="mail-reply"')
    expect(html).toContain('data-testid="mail-done-m1"')
    expect(html).not.toContain('type="checkbox"')
    expect(html).not.toContain('role="switch"')
  })

  it('shows a secret the person gave by its name and when it goes, never its file; an agent’s same words are words (#3014)', () => {
    const path = `/data/secrets/${'0a'.repeat(16)}`
    const body = `This one\n\nSecret "NPM_TOKEN": ${path}`
    const mine = view(mail('m1', { sender: PERSON, to: PARSER, body }))
    expect(mine).toMatch(/data-testid="secret-mark"[^]*NPM_TOKEN[^]*Deleted after 24 hours/)
    expect(mine).not.toContain(path)
    expect(view(mail('m1', { body }))).not.toContain('data-testid="secret-mark"')
  })

  it('shows the files the person’s mail names below its words, a picture drawn and another file by name; an agent’s mail keeps its lines (#3006)', () => {
    const [shot, notes] = ['/data/attachments/s1/1-a.png', '/data/attachments/s1/2-b.pdf']
    const body = `This one\n\n@${shot}\n@${notes}`
    const mine = view(mail('m1', { sender: PERSON, to: PARSER, body }))
    expect(mine).toContain(`data-testid="reply-image" data-path="${shot}"`)
    expect(mine).toMatch(/data-testid="msg-user-attachment" title="2-b\.pdf"/)
    expect(mine).not.toContain('@/data')
    const theirs = view(mail('m1', { body }))
    expect(theirs).not.toContain('data-testid="reply-image')
    expect(theirs).toContain('@/data')
    const picked = view(mail('m1', { sender: PERSON, to: PARSER, body: `@${shot}`, choice: { n: 1, text: `@${shot}` } }))
    expect(picked).not.toContain('data-testid="reply-image')
    expect(picked).toContain(`@${shot}`)
  })

  it('has the card of a report a session’s mail links between its words and its choices, and none under the person’s own (#3093)', () => {
    const body = 'The numbers: ~/Centralu/reports/2026-12-15-sales/index.html'
    const html = view(mail('m1', { body, choices: ['Ship it', 'Wait'] }))
    const at = ['The numbers', 'data-testid="reply-reports"', 'data-testid="mail-ask-choices-m1"'].map((part) => html.indexOf(part))
    expect(at[0]).toBeGreaterThan(-1)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    expect(view(mail('m1', { sender: PERSON, to: PARSER, body }))).not.toContain('data-testid="reply-reports"')
  })

  it('answered, keeps the reply box and folds Done away', () => {
    const html = view(mail('m1', { needsReply: false, answered: true }))
    expect(html).toContain('data-testid="mail-reply"')
    expect(html).not.toContain('data-testid="mail-done-m1"')
  })

  it('from Centralu, or sent by the person, takes no reply here', () => {
    expect(view(mail('m1', { sender: CENTRALU, needsReply: false }))).not.toContain('data-testid="mail-reply"')
    const mine = view(mail('m1', { sender: PERSON, to: PARSER }))
    expect(mine).not.toContain('data-testid="mail-reply"')
    expect(mine).not.toContain('data-testid="mail-done-m1"')
  })
})

describe('a mail and its replies (#2728)', () => {
  it('draws the mail, then each direct reply in order, each on its side, and the mail’s choices under the mail', () => {
    const m = mail('m1', { choices: ['main', 'dev'] })
    const mine = mail('r1', { sender: PERSON, to: PARSER, replyTo: 'm1', needsReply: false, body: 'Did WebKit pass?' })
    const theirs = mail('r2', { replyTo: 'm1', needsReply: false, body: 'Yes, 212 passed.' })
    const html = renderToStaticMarkup(
      <PlatformProvider platform={platform}>
        <MailView shows={{ mail: m, thread: [m, mine, theirs] }} onOpenSession={() => {}} />
      </PlatformProvider>,
    )
    const at = (id: string) => html.indexOf(`data-testid="mail-bubble-${id}"`)
    expect(at('m1')).toBeGreaterThanOrEqual(0)
    expect([at('m1') < at('r1'), at('r1') < at('r2')]).toEqual([true, true])
    expect(html.indexOf('data-testid="mail-ask-choices-m1"')).toBeLessThan(at('r1'))
    expect(html).toContain('Did WebKit pass?')
    expect(html).toContain('Yes, 212 passed.')
  })

  it('draws a whole chain first to last, the mail asked for marked by its header in ink alone, its choices under it (#2817, #2834)', () => {
    const root = mail('c1', { sender: PERSON, to: PARSER, needsReply: false, body: 'Who owns it?' })
    const m = mail('c2', { replyTo: 'c1', choices: ['A', 'B'], body: 'Which one?' })
    const after = mail('c3', { sender: PERSON, to: PARSER, replyTo: 'c2', needsReply: false, body: 'A.' })
    const html = renderToStaticMarkup(
      <PlatformProvider platform={platform}>
        <MailView shows={{ mail: m, thread: [root, m, after] }} onOpenSession={() => {}} />
      </PlatformProvider>,
    )
    const at = (id: string) => html.indexOf(`data-testid="mail-bubble-${id}"`)
    expect([at('c1') >= 0, at('c1') < at('c2'), at('c2') < at('c3')]).toEqual([true, true, true])
    expect(html.match(/data-opened="true"/g)).toHaveLength(1)
    expect(html).toMatch(/data-testid="mail-bubble-c2" data-opened="true"/)
    expect(html).toMatch(/class="text-2xs text-ink" data-testid="mail-head-c2"/)
    for (const id of ['c1', 'c3']) expect(html).toMatch(new RegExp(`class="text-2xs text-ink-faint" data-testid="mail-head-${id}"`))
    const wrapper = /<mail-message [^>]*class="([^"]*)" data-testid="mail-bubble-c2" data-opened="true">/.exec(html)?.[1]
    expect(wrapper?.split(' ').filter((c) => c.startsWith('bg-') || c.startsWith('rounded'))).toEqual([])
    expect(html.indexOf('data-testid="mail-ask-choices-c2"')).toBeLessThan(at('c3'))
  })

  it('with no replies, the mail alone', () => {
    expect(view(mail('m1'))).not.toContain('data-testid="mail-bubble-r')
  })
})
