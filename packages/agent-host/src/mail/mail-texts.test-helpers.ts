import type { MailTexts } from './mail-texts.js'

export const FAKE_MAIL_TEXTS: MailTexts = {
  handledWithoutReply: (m, by) => `handled-without-reply ${m.id} by ${by?.id ?? 'person'}`,
  delivered: (items) => `delivered ${items.map((i) => `${i.message.id}: ${i.message.body}`).join(' | ')}`,
  reminder: (items, _view, toPerson) => `reminder ${items.map((i) => i.message.id).join(', ')}${toPerson.length ? `; to the person ${toPerson.map((m) => m.id).join(', ')}` : ''}`,
  unansweredAfterReminders: (m, by) => `unanswered ${m.id} by ${by.id}`,
  stoppedWithout: (m, by, reason) => `stopped ${m.id} by ${by.id}: ${reason.why === 'stoppedBy' ? (reason.you ? 'you' : 'parent') : reason.why}`,
  senderArchived: (m, by) => `sender-archived ${m.id} by ${by.id}`,
  refused: (r) => `refused ${r.why}`,
  notArrived: (tasks) => `not-arrived ${tasks.map((t) => `${t.id} to ${t.name}`).join(', ')}`,
  unknownMessage: (id) => `unknown ${id}`,
}
