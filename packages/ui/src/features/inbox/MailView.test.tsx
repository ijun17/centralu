import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { MailItem, MailParty } from '@cc/protocol/client'
import { AskCard } from './AskCard.js'
import { MailView } from './MailView.js'

// The person's mail as the Inbox draws it (design §8): one mail at a time, with the one it answers and its replies; a reply and Done on one mail

const PERSON: MailParty = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
const CENTRALU: MailParty = { address: 'centralu', kind: 'centralu', sessionId: null, name: null, state: null }
const PARSER: MailParty = { address: 'session:h/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }
const mail = (id: string, more: Partial<MailItem> = {}): MailItem => ({
  id, sender: PARSER, to: PERSON, body: `Body ${id}`, replyTo: null, choice: null, createdAt: 0, unread: false, needsReply: true, answered: false, ...more,
})

function view(m: MailItem, answers: MailItem | null = null, replies: MailItem[] = []): string {
  return renderToStaticMarkup(<MailView opened={{ mail: m, answers, replies }} onOpenSession={() => {}} />)
}

describe('a mail opened in the Inbox', () => {
  it('shows the mail it answers above it and its replies under it, in that order', () => {
    const html = view(mail('m2', { replyTo: 'm1' }), mail('m1', { sender: PERSON, to: PARSER, needsReply: false }), [mail('m3', { sender: PERSON, to: PARSER, needsReply: false })])
    const list = html.slice(html.indexOf('data-testid="mail-messages"'))
    const at = (s: string) => list.indexOf(s)
    expect(at('Body m1')).toBeGreaterThan(-1)
    expect(at('Body m1')).toBeLessThan(at('Body m2'))
    expect(at('Body m2')).toBeLessThan(at('Body m3'))
    expect(html).toContain('data-testid="mail-message-answers"')
    expect(html).toContain('data-testid="mail-message-reply"')
  })

  it('that waits on the person takes their words and Done, with no needs-reply switch', () => {
    const html = view(mail('m1'))
    expect(html).toContain('data-testid="mail-reply"')
    expect(html).toContain('data-testid="mail-done"')
    expect(html).toContain('Waiting on you')
    expect(html).not.toContain('type="checkbox"')
    expect(html).not.toContain('role="switch"')
  })

  it('answered, keeps the reply box and folds Done away', () => {
    const html = view(mail('m1', { needsReply: false, answered: true }))
    expect(html).toContain('data-testid="mail-reply"')
    expect(html).not.toContain('data-testid="mail-done"')
    expect(html).toContain('Answered')
  })

  it('from Centralu, or sent by the person, takes no reply here', () => {
    expect(view(mail('m1', { sender: CENTRALU, needsReply: false }))).not.toContain('data-testid="mail-reply"')
    const mine = view(mail('m1', { sender: PERSON, to: PARSER }))
    expect(mine).not.toContain('data-testid="mail-reply"')
    expect(mine).not.toContain('data-testid="mail-done"')
    expect(mine).toContain('Needs a reply')
  })
})

describe('a card in Waiting on you', () => {
  it('says who asks with no state word, offers its choices, the person’s words, Done and Open', () => {
    const html = renderToStaticMarkup(<AskCard mail={mail('m1', { choices: ['main', 'dev'] })} />)
    expect(html).toContain('data-testid="mail-ask-from-m1"')
    expect(html).not.toContain('asks you')
    expect(html).not.toContain('Waiting on you')
    expect(html).toContain('Choose one')
    expect(html).toContain('>main<')
    for (const id of ['mail-ask-answer-m1', 'mail-ask-send-m1', 'mail-done-m1', 'mail-open-m1']) expect(html).toContain(`data-testid="${id}"`)
  })
})
