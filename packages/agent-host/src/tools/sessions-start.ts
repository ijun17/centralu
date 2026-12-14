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
import { withOps } from './mail-tool.js'

async function startAnswer(r: StartOutcome, project: string | undefined, ctx: ToolContext): Promise<ToolOutput> {
  if (r.state === 'refused') {
    if (!r.like) return toolRefusal('started', r.text)
    const [like] = r.like
    const why = noProjectNamed(project ?? '', likeHeadings((await ctx.sessions.directory.sidebar()).projects, r.like))
    return toolRefusal('started', why, like ? `create again with project: ${JSON.stringify(like)}.` : `${call('sessions', 'find')} lists the projects.`)
  }
  return toolDone(startedText(r))
}

async function startSession(args: StartOpts, ctx: ToolContext): Promise<ToolOutput> {
  const tooLong = ctx.bodyRefusal(args.task)
  if (tooLong) return mailTooLong('started', tooLong.limit)
  return startAnswer(await ctx.sessions.start(ctx.sessionId, args), args.project?.trim(), ctx)
}

async function askAssistant(a: z.infer<typeof CREATE_ARGS>, ctx: ToolContext): Promise<ToolOutput> {
  const held = ctx.sessions.callerRefusal(ctx.sessionId)
  if (held) return toolRefusal('started', held)
  const text = createRequestText({ project: a.project, task: a.task, ...(a.tool !== undefined ? { tool: a.tool } : {}), ...(a.model !== undefined ? { model: a.model } : {}), ...(a.effort !== undefined ? { effort: a.effort } : {}) })
  return withOps(ctx, 'create', async (ops) => askedAssistantText((await ops.send({ to: 'assistant', text, needsReply: true })).id))
}

const TASK = z.string().describe('the whole task, as the new session will read it: its goal, the result you want back, its limits, and where the evidence is')
const TOOL = z.string().optional().describe('the agent CLI (claude, codex, …); the project default if left out')
const MODEL = z.string().optional().describe('a model id or alias as the tool lists it; wins over difficulty')
const EFFORT = z.string().optional().describe("reasoning effort as the model lists it; without it, the person's choice for that model, else its default")
const CREATE_ARGS = z.object({
  project: z.string().describe('a project, by its name or id as find lists it'),
  task: TASK,
  tool: TOOL,
  model: MODEL,
  effort: EFFORT,
})

export const START_ACTIONS: readonly ActionSpec<ToolContext>[] = [
  action({
    name: 'create_sub',
    summary: 'a new session that works for you, in your project and under you in the sidebar; this is the subagent to start when asked for one.',
    args: z.object({
      task: TASK,
      machine: z.string().optional().describe('a linked machine, by name: the session works there in a new worktree of your project'),
      worktree: z.boolean().optional().describe('in a new worktree of your project (always, with machine)'),
      tool: TOOL,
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
    args: CREATE_ARGS,
    example: { project: 'shop', task: 'Summarize README.md in three lines.' },
    run: (a, ctx) => (ctx.role === 'assistant' ? startSession(a, ctx) : askAssistant(a, ctx)),
  }),
]
