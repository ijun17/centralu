import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { MailItem, MailParty } from '@cc/protocol/client'
import { ConversationMail } from './ConversationMail.js'

const PERSON: MailParty = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
const PARSER: MailParty = { address: 'session:h/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }
const SHOT = '/data/attachments/s1/1-a.png'
const shown = (sender: MailParty, body = `This one\n\n@${SHOT}`) => {
  const mail: MailItem = { id: 'm1', sender, to: PARSER, body, replyTo: null, choice: null, createdAt: 0, unread: false, needsReply: false, answered: false, chainSize: 1 }
  return renderToStaticMarkup(<ConversationMail mail={mail} sessionId="s1" sent={false} arriving={false} />)
}

it('the person’s mail in a conversation shows the picture its closing line names; an agent’s keeps the line (#3006)', () => {
  expect(shown(PERSON)).toContain(`data-testid="reply-image" data-path="${SHOT}"`)
  expect(shown(PERSON)).not.toContain(`@${SHOT}`)
  expect(shown(PARSER)).not.toContain('data-testid="reply-image')
})

it('the person’s mail in a conversation shows a secret by its name and when it goes, not its file; an agent’s same words are words (#3014)', () => {
  const path = `/data/secrets/${'0a'.repeat(16)}`
  const body = `This one\n\nSecret "NPM_TOKEN": ${path}`
  expect(shown(PERSON, body)).toMatch(/data-testid="secret-mark"[^]*Secret[^]*NPM_TOKEN[^]*Deleted after 24 hours/)
  expect(shown(PERSON, body)).not.toContain(path)
  expect(shown(PARSER, body)).not.toContain('data-testid="secret-mark"')
})
