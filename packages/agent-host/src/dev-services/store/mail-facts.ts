import { MailLater } from '@cc/protocol'
import { z } from 'zod'

export const RELEASE_WHY = ['reminders', 'waited', 'working', 'waiting', 'stopped', 'error', 'gone', 'lost', 'limit', 'network', 'interrupted', 'quit', 'shutdown', 'uncontinued'] as const
export type ReleaseWhy = (typeof RELEASE_WHY)[number]

export const HandledWhy = z.object({ why: z.string(), error: z.string().optional(), by: z.string().optional() })
export type HandledWhy = z.infer<typeof HandledWhy>

export const MailFacts = z.looseObject({
  outcome: z.enum(['finished', 'failed', 'stopped', 'paused', 'waiting']).optional(),
  about: z.object({ session: z.string() }).optional(),
  error: z.string().optional(),
  reason: z.string().optional(),
  paused: z.number().optional(),
  waitingOn: z.number().optional(),
  update: z.number().optional(),
  personNote: z.boolean().optional(),
  personSince: z.boolean().optional(),
  after: z.boolean().optional(),
  answer: z.string().optional(),
  quiet: z.boolean().optional(),
  needsOwner: z.boolean().optional(),
  covers: z.array(z.string()).optional(),
  clarifies: z.string().optional(),
  hostCap: z.boolean().optional(),
  folderMove: z.boolean().optional(),
  pairTurns: z.object({ sessions: z.array(z.string()), turns: z.number() }).optional(),
  compactCycles: z.object({ session: z.string(), count: z.number() }).optional(),
  guardRefused: z.object({ sender: z.string(), reason: z.string() }).optional(),
  storeCopySkipped: z.object({ step: z.number(), reason: z.string() }).optional(),
  answerHeld: z.object({ question: z.string(), answer: z.string() }).optional(),
  refused: z.object({ tool: z.string(), target: z.string(), firstLine: z.string(), projectId: z.string() }).optional(),
  trusted: z.object({ project: z.string(), refused: z.array(z.string()) }).optional(),
  reminder: z.union([z.literal(1), z.literal(2)]).optional(),
  of: z.array(z.string()).max(10).optional(),
  unanswered: z.array(z.object({ id: z.string(), recipient: z.string(), why: z.enum(RELEASE_WHY).nullable().catch(null) })).optional(),
  asker: z.string().optional(),
  card: z.object({ session: z.string(), requestId: z.string(), handle: z.string(), kind: z.enum(['question', 'approval']) }).optional(),
  handedOver: z.boolean().optional(),
  opening: z.literal(true).optional(),
  releasedTo: z.array(z.string()).optional(),
  closed: z.object({ outcome: z.enum(['finished', 'failed', 'stopped', 'dropped']), at: z.number() }).optional(),
  chain: z.array(z.object({ host: z.string(), address: z.string() })).optional(),
  cites: z.object({ seq: z.number(), at: z.number() }).optional(),
  fromScript: z.object({ credential: z.string() }).optional(),
  hubAssistant: z.literal(true).optional(),
  agentDepth: z.number().int().min(1).max(64).optional(),
  question: z.literal(true).optional(),
  picked: z.boolean().optional(),
  choice: z.object({ n: z.number().int().min(0), text: z.string() }).optional(),
  handled: HandledWhy.optional(),
  later: MailLater.optional(),
})
export type MailFacts = z.infer<typeof MailFacts>
