import type { MailTexts } from './mail-texts.js'

/**
 * Texts for the mailbox's tests (design §10: the mailbox is tested against the memory store and fake texts): each names its
 * fact and the ids it was given, so a test asserts what the mailbox decided, not how tools/mail-tool.ts words it
 */
export const FAKE_MAIL_TEXTS: MailTexts = {
  chainClosed: (root, outcome, ids) => `chain-closed ${root} ${outcome}: ${ids.join(', ')}`,
  handledWithoutReply: (m, by) => `handled-without-reply ${m.id} by ${by?.id ?? 'person'}`,
  delivered: (items) => `delivered ${items.map((i) => `${i.message.id}: ${i.message.body}`).join(' | ')}`,
  reminder: (items) => `reminder ${items.map((i) => i.message.id).join(', ')}`,
  unansweredAfterReminders: (m, by) => `unanswered ${m.id} by ${by.id}`,
  stoppedWithout: (m, by, reason) => `stopped ${m.id} by ${by.id}: ${reason.why === 'stoppedBy' ? (reason.you ? 'you' : 'parent') : reason.why}`,
  senderArchived: (m, by) => `sender-archived ${m.id} by ${by.id}`,
  acrossRefused: (said) => `across ${said.fact}`,
  notArrived: (tasks) => `not-arrived ${tasks.map((t) => `${t.id} to ${t.name}`).join(', ')}`,
  unknownMessage: (id) => `unknown ${id}`,
}
