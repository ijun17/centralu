import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { MailItem, MailParty } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import { PlatformProvider } from '../../app/PlatformProvider.jsx'
import { ConversationMail } from './ConversationMail.js'

const PERSON: MailParty = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
const PARSER: MailParty = { address: 'session:h/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }
const SHOT = '/data/attachments/s1/1-a.png'
const shown = (sender: MailParty, more: Partial<MailItem> = {}) => {
  const mail: MailItem = { id: 'm1', sender, to: PARSER, body: `This one\n\n@${SHOT}`, replyTo: null, choice: null, createdAt: 0, unread: false, needsReply: false, answered: false, rootId: 'm1', chainSize: 1, ...more }
  return renderToStaticMarkup(
    <PlatformProvider platform={{} as unknown as Platform}>
      <ConversationMail mail={mail} sessionId="s1" sent={false} arriving={false} />
    </PlatformProvider>,
  )
}

it('the person’s mail in a conversation shows the picture its closing line names; an agent’s keeps the line (#3006)', () => {
  expect(shown(PERSON)).toContain(`data-testid="reply-image" data-path="${SHOT}"`)
  expect(shown(PERSON)).not.toContain(`@${SHOT}`)
  expect(shown(PARSER)).not.toContain('data-testid="reply-image')
})

it('the person’s mail in a conversation shows a secret by its name and when it goes, not its file; an agent’s same words are words (#3014)', () => {
  const path = `/data/secrets/${'0a'.repeat(16)}`
  const body = `This one\n\nSecret "NPM_TOKEN": ${path}`
  expect(shown(PERSON, { body })).toMatch(/data-testid="secret-mark"[^]*Secret[^]*NPM_TOKEN[^]*Deleted after 24 hours/)
  expect(shown(PERSON, { body })).not.toContain(path)
  expect(shown(PARSER, { body })).not.toContain('data-testid="secret-mark"')
})

it('the reports a mail of a session links have their card between the mail and its choices; the person’s mail and one that links none have no card (#3093)', () => {
  const body = 'The numbers: ~/Centralu/reports/2026-12-15-sales/index.html'
  const html = shown(PARSER, { to: PERSON, body, choices: ['Ship it', 'Wait'] })
  const at = ['mail-line-body', 'reply-reports', 'mail-ask-choices-m1'].map((id) => html.indexOf(`data-testid="${id}"`))
  expect(at[0]).toBeGreaterThan(-1)
  expect(at).toEqual([...at].sort((a, b) => a - b))
  for (const none of [shown(PERSON, { body }), shown(PARSER, { to: PERSON })]) expect(none).not.toContain('data-testid="reply-reports"')
})
