import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { MailItem, MailParty } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import { PlatformProvider } from '../../app/PlatformProvider.jsx'
import { MailView } from './MailView.js'
import { WaitingMail } from './WaitingMail.js'
import { mailPane } from './inboxList.js'

// The person's mail as the Inbox's pane draws it (design §8, B17): a session's mail at the foot of its pane, any other mail alone, a reply and Done on one mail

const PERSON: MailParty = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
const CENTRALU: MailParty = { address: 'centralu', kind: 'centralu', sessionId: null, name: null, state: null }
const PARSER: MailParty = { address: 'session:h/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }
const mail = (id: string, more: Partial<MailItem> = {}): MailItem => ({
  id, sender: PARSER, to: PERSON, body: `Body ${id}`, replyTo: null, choice: null, createdAt: 0, unread: false, needsReply: true, answered: false, ...more,
})

// The reply box's Send names its key from the platform
const platform = { capabilities: { shortcutKeys: { mod: '⌘', alt: '⌥', join: '' } } } as unknown as Platform

function view(m: MailItem): string {
  return renderToStaticMarkup(
    <PlatformProvider platform={platform}>
      <MailView mail={m} replies={[]} />
    </PlatformProvider>,
  )
}

describe('which pane shows a mail (B17)', () => {
  it('a session’s mail to the person: that session’s pane, the reply box, and the mail at its foot while it waits', () => {
    expect(mailPane(mail('m1'))).toEqual({ sessionId: 's1', reply: true, waits: true })
    expect(mailPane(mail('m1', { needsReply: false }))).toEqual({ sessionId: 's1', reply: true, waits: false })
  })

  it('the person’s own mail: the session it went to, as a conversation, with no reply box', () => {
    expect(mailPane(mail('m1', { sender: PERSON, to: PARSER }))).toEqual({ sessionId: 's1', reply: false, waits: false })
  })

  it('Centralu’s notice: no session, and no reply', () => {
    expect(mailPane(mail('m1', { sender: CENTRALU, needsReply: false }))).toEqual({ sessionId: null, reply: false, waits: false })
  })
})

describe('a mail shown alone', () => {
  it('that waits on the person takes their words and Done, with no needs-reply switch', () => {
    const html = view(mail('m1'))
    expect(html).toContain('data-testid="mail-reply"')
    expect(html).toContain('data-testid="mail-done-m1"')
    expect(html).not.toContain('type="checkbox"')
    expect(html).not.toContain('role="switch"')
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

describe('a mail waiting at the foot of its sender’s pane', () => {
  it('says who sent it, offers its choices and Done, and leaves the words to the pane’s reply box', () => {
    const html = renderToStaticMarkup(<WaitingMail mail={mail('m1', { choices: ['main', 'dev'] })} />)
    expect(html).toContain('data-testid="mail-ask-from-m1"')
    expect(html).not.toContain('Waiting on you')
    expect(html).toContain('Choose one')
    expect(html).toContain('>main<')
    expect(html).toContain('data-testid="mail-done-m1"')
    for (const gone of ['mail-ask-answer-m1', 'mail-ask-send-m1', 'mail-open-m1']) expect(html).not.toContain(`data-testid="${gone}"`)
  })
})
