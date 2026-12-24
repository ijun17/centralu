import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { MailItem, MailParty } from '@cc/protocol/client'
import { ConversationMail } from './ConversationMail.js'

const PERSON: MailParty = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
const PARSER: MailParty = { address: 'session:h/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }
const SHOT = '/data/attachments/s1/1-a.png'
const shown = (sender: MailParty) => {
  const mail: MailItem = { id: 'm1', sender, to: PARSER, body: `This one\n\n@${SHOT}`, replyTo: null, choice: null, createdAt: 0, unread: false, needsReply: false, answered: false, chainSize: 1 }
  return renderToStaticMarkup(<ConversationMail mail={mail} sessionId="s1" sent={false} arriving={false} />)
}

it('the person’s mail in a conversation shows the picture its closing line names; an agent’s keeps the line (#3006)', () => {
  expect(shown(PERSON)).toContain(`data-testid="reply-image-waiting" data-path="${SHOT}"`)
  expect(shown(PERSON)).not.toContain(`@${SHOT}`)
  expect(shown(PARSER)).not.toContain('data-testid="reply-image')
})
