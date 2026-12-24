import { z } from 'zod'
import { tryParseJson } from '../tolerant.js'
import type { Attachment } from './sessions.js'

export const MailParty = z.object({
  address: z.string(),
  kind: z.string(),
  sessionId: z.string().nullable().default(null),
  name: z.string().nullable().default(null),
  state: z.string().nullable().default(null),
})
export type MailParty = z.infer<typeof MailParty>

export const MailChoices = z.array(z.string()).min(1)
export type MailChoices = z.infer<typeof MailChoices>

export const offersChoices = (mailId: string): string => `${mailId} offers choices, so give choice as one of their numbers`
export const offersNoChoices = (mailId: string): string => `${mailId} offers no choices; answer in text.`

export const MailItem = z.object({
  id: z.string(),
  sender: MailParty,
  to: MailParty,
  body: z.string(),
  choices: MailChoices.optional().catch(undefined),
  replyTo: z.string().nullable().default(null),
  choice: z.object({ n: z.number(), text: z.string() }).nullable().catch(null).default(null),
  createdAt: z.number(),
  unread: z.boolean().default(false),
  needsReply: z.boolean().default(false),
  answered: z.boolean().default(false),
  rootId: z.string().optional(),
  chainSize: z.number().default(1),
  chainFirst: z.string().optional(),
  kind: z.enum(['ask', 'answer', 'note']).optional().catch(undefined),
})
export type MailItem = z.infer<typeof MailItem>

export const MailOpened = z.object({
  mail: MailItem,
  answers: MailItem.nullable().default(null),
  replies: z.array(MailItem).default([]),
  chain: z.array(MailItem).default([]),
})
export type MailOpened = z.infer<typeof MailOpened>

export const chainRoot = (m: Pick<MailItem, 'id' | 'rootId'>): string => m.rootId ?? m.id

export type MailSecret = { name: string; path: string }
export type MailFiles = { attachments: Pick<Attachment, 'path'>[]; secrets: MailSecret[] }

const SAVED_FILE_LINE = /^@(?:[A-Za-z]:)?(?=[/\\]).*[/\\]attachments[/\\][^/\\]+[/\\][^/\\]+$/
const SECRET_LINE = /^Secret ("(?:[^"\\]|\\.)+"): ((?:[A-Za-z]:)?(?=[/\\]).*[/\\]secrets[/\\][0-9a-f]{32})$/

const withLinesBelow = (text: string, lines: readonly string[]): string => (lines.length > 0 ? `${text}\n\n${lines.join('\n')}` : text)

const attachmentLines = (attachments: readonly Pick<Attachment, 'path'>[]): string[] => attachments.map((a) => `@${a.path}`)

export function withAttachmentPaths(text: string, attachments: readonly Pick<Attachment, 'path'>[] | undefined): string {
  return withLinesBelow(text, attachmentLines(attachments ?? []))
}

export function withMailFiles(text: string, { attachments, secrets }: MailFiles): string {
  return withLinesBelow(text, [...secrets.map((s) => `Secret ${JSON.stringify(s.name)}: ${s.path}`), ...attachmentLines(attachments)])
}

function secretIn(line: string): MailSecret | null {
  const [, quoted, path] = SECRET_LINE.exec(line) ?? []
  const name = quoted === undefined ? undefined : tryParseJson(quoted)
  return typeof name === 'string' && path !== undefined ? { name, path } : null
}

export function closingFiles({ body, choice }: { body: string; choice?: MailItem['choice'] | undefined }): MailFiles & { text: string } {
  if (choice?.n) return { text: body, attachments: [], secrets: [] }
  const lines = body.split('\n')
  const from = lines.findLastIndex((l) => !SAVED_FILE_LINE.test(l) && !secretIn(l)) + 1
  const closing = lines.slice(from)
  return {
    text: lines.slice(0, from).join('\n').trimEnd(),
    attachments: closing.filter((l) => l.startsWith('@')).map((l) => ({ path: l.slice(1) })),
    secrets: closing.flatMap((l) => secretIn(l) ?? []),
  }
}
