import { z } from 'zod'
import { AgentDifficulty } from '@cc/protocol'
import type { StartOpts, StartOutcome } from '../sessions/port.js'
import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { mailTooLong } from './mail-texts.js'
import { action, type ActionSpec } from './action-tool.js'
import { toolDone, toolRefusal } from './answer.js'
import { call } from '../kernel/call-shape.js'
import type { ToolContext } from './context.js'
import { likeHeadings } from './sidebar-list.js'
import { noProjectNamed } from './project-texts.js'
import { askedAssistantText, createRequestText, startedText } from './start-texts.js'
import { sendAs } from './mail-tool.js'

/** What a start answers: at once (design §3); the reply comes by mail. Only create names a project, so only its refusal offers a like one */
async function startAnswer(r: StartOutcome, project: string | undefined, ctx: ToolContext): Promise<ToolOutput> {
  if (r.state === 'refused') {
    if (!r.like) return toolRefusal('started', r.text)
    const [like] = r.like
    const why = noProjectNamed(project ?? '', likeHeadings((await ctx.sessions.directory.sidebar()).projects, r.like))
    return toolRefusal('started', why, like ? `create again with project: ${JSON.stringify(like)}.` : `${call('sessions', 'find')} lists the projects.`)
  }
  return toolDone(startedText(r))
}

/** create_sub and create: a session on a task, which never waits (#2677: create_sub in the caller's project, create in the one named) */
async function startSession(args: StartOpts, ctx: ToolContext): Promise<ToolOutput> {
  // The task goes as mail: one the mailbox would refuse is refused before anything is made (owner 12-05 Q2)
  const tooLong = ctx.bodyRefusal(args.task)
  if (tooLong) return mailTooLong('started', tooLong.limit)
  return startAnswer(await ctx.sessions.start(ctx.sessionId, args), args.project?.trim(), ctx)
}

type CreateArgs = { project: string; task: string; model?: string | undefined; effort?: string | undefined }

/** create from any session but the Assistant (owner 2026-12-13, #2829): its ask to the Assistant, which starts the session; nothing starts here */
async function askAssistant(a: CreateArgs, ctx: ToolContext): Promise<ToolOutput> {
  // A caller that could start no session of its own (project-trust.md "One gate") asks for none either
  const held = ctx.sessions.callerRefusal(ctx.sessionId)
  if (held) return toolRefusal('started', held)
  // The mailbox holds the whole request, call and words, to its body limit, and refuses it in mailTooLong's words
  const text = createRequestText({ project: a.project, task: a.task, ...(a.model !== undefined ? { model: a.model } : {}), ...(a.effort !== undefined ? { effort: a.effort } : {}) })
  const r = await sendAs(ctx, 'started', { to: 'assistant', text, needsReply: true })
  return 'refused' in r ? r.refused : toolDone(askedAssistantText(r.sent.id))
}

const TASK = z.string().describe('the whole task, as the new session will read it: its goal, the result you want back, its limits, and where the evidence is')
const MODEL = z.string().optional().describe('a model id or alias as the tool lists it; wins over difficulty')
const EFFORT = z.string().optional().describe("reasoning effort as the model lists it; without it, the person's choice for that model, else its default")

/** The sessions tool's two starts (owner 2026-12-11, #2677), both every session's: create_sub, and create, which only the Assistant's call starts */
export const START_ACTIONS: readonly ActionSpec<ToolContext>[] = [
  action({
    name: 'create_sub',
    summary: 'a new session that works for you, in your project and under you in the sidebar; this is the subagent to start when asked for one.',
    args: z.object({
      task: TASK,
      machine: z.string().optional().describe('a linked machine, by name: the session works there in a new worktree of your project'),
      worktree: z.boolean().optional().describe('in a new worktree of your project (always, with machine)'),
      tool: z.string().optional().describe('the agent CLI (claude, codex, …); the project default if left out'),
      difficulty: AgentDifficulty.optional().describe("light, standard or heavy: picks the model the person set for it"),
      model: MODEL,
      effort: EFFORT,
      name: z.string().optional().describe('a short name for it'),
      lsp: z.boolean().optional().describe('give it code intelligence (language servers); off for a child by default'),
    }),
    example: { task: 'Summarize README.md in three lines.', difficulty: 'light' },
    tags: ['subagent', 'spawn'],
    run: (a, ctx) => startSession(a, ctx),
  }),
  action({
    name: 'create',
    summary: 'a new session in any project.',
    detail:
      'It starts at the top level of the project, on the machine that holds it. From any session but the Assistant, it asks the Assistant to start it: ' +
      "the request goes as your ask, you are woken when it answers with the new session's id, and the new session reports to the Assistant.",
    args: z.object({
      project: z.string().describe('a project, by its name or id as find lists it'),
      task: TASK,
      model: MODEL,
      effort: EFFORT,
    }),
    example: { project: 'shop', task: 'Summarize README.md in three lines.' },
    run: (a, ctx) => (ctx.role === 'assistant' ? startSession(a, ctx) : askAssistant(a, ctx)),
  }),
]
