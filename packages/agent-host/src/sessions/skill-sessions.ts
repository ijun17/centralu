import { z } from 'zod'
import type { ToolProfile, ToolOutput } from '../apps/contract.js'
import { issuesText } from './tool-answers.js'
import { AGENT_TOOLS, CENTRALU_TOOLS } from './tool-definitions.js'

/*
 * The skill-like `sessions` tool (exp/skill-sessions, an experiment for #2633/#2479): one tool whose usage is served by
 * its `help` action at call time, instead of five tools whose usage rides in every request. Off unless the env names a seat.
 */

/** The tools `sessions` stands for: not served to a seat that has it */
export const REPLACED_BY_SESSIONS = ['read_session', 'list_sessions', 'recall', 'start_agent', 'agent_session'] as const

/** Whether this seat is served `sessions` instead of the five (CENTRALU_SKILL_SESSIONS=reader,assistant), read at each call */
export function skillSeat(profile: ToolProfile | 'human' | null): boolean {
  if (profile === null || profile === 'human') return false
  return (process.env.CENTRALU_SKILL_SESSIONS ?? '').split(',').map((s) => s.trim()).includes(profile)
}

const defOf = (name: string) => [...CENTRALU_TOOLS, ...AGENT_TOOLS].find((t) => t.name === name)!.schema
const SESSION_ID = z.string().describe('The session id or name, as list, search or start gave it.')
const CHILD_ID = z.string().describe('The id start returned.')

type Action = {
  /** What it does, one line */
  does: string
  /** When to use it rather than another action */
  when: string
  schema: z.ZodObject<z.ZodRawShape>
  example: Record<string, unknown>
  /** The old tool and its arguments this action runs */
  run: (args: Record<string, unknown>, profile: ToolProfile) => { tool: string; args: Record<string, unknown> }
  /** The next step, when the answer names none */
  next: (args: Record<string, unknown>, text: string) => string
}

const call = (action: string, args: Record<string, unknown> = {}) =>
  `sessions(action="${action}"${Object.keys(args).length ? `, args={${Object.entries(args).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ')}}` : ''})`

const ACTIONS: Record<string, Action> = {
  list: {
    does: 'Lists the sessions you can read: name, id, project, state and last line.',
    when: 'To find a session by its name or project before reading it.',
    schema: z.object({ project: z.string().optional().describe("Only this project's sessions.") }).strict(),
    example: {},
    run: (args, profile) => (profile === 'assistant' ? { tool: 'list_sessions', args: {} } : { tool: 'read_session', args }),
    next: () => `Next: ${call('read', { sessionId: '…' })} reads one.`,
  },
  read: {
    does: "Reads a session's conversation, the most recent lines by default.",
    when: 'To see what a session said or did; with around, the spot a search hit points at.',
    schema: defOf('read_session').extend({ sessionId: SESSION_ID }).strict(),
    example: { sessionId: 'backup-notes' },
    run: (args) => ({ tool: 'read_session', args }),
    next: (args) => `Next: answer from this, or read earlier lines with ${call('read', { sessionId: args.sessionId, before: '<seq>' })}.`,
  },
  search: {
    does: 'Searches every past conversation (across projects) for a word: what people and agents said, not tool calls.',
    when: 'To find when or where something was discussed. One word works best.',
    schema: defOf('recall').strict(),
    example: { query: 'migration' },
    run: (args) => ({ tool: 'recall', args }),
    next: () => `Next: ${call('read', { sessionId: '…', around: '<seq>' })} opens a hit where it was said.`,
  },
  start: {
    does: 'Starts a new agent session in this project on a task, and waits a while for its answer.',
    when: 'For long work, another CLI or a worktree, or work the person will follow; not for a quick lookup you can do yourself.',
    schema: defOf('start_agent').extend({ task: z.string().describe('What the new session should do, in full.') }).strict(),
    example: { task: 'Summarize README.md in three lines.', difficulty: 'light' },
    run: (args) => ({ tool: 'start_agent', args }),
    next: (_args, text) => {
      const id = /sessionId(?:=|: )"([^"]+)"/.exec(text)?.[1] ?? '…'
      return `Its report comes to you by mail; meanwhile do other work or end your turn. Stop it with ${call('stop', { sessionId: id })}.`
    },
  },
  wait: {
    does: 'Waits for a session you started to finish, and returns its answer.',
    when: 'When you need its answer now; otherwise its report comes to you by mail.',
    schema: z.object({ sessionId: CHILD_ID }).strict(),
    example: { sessionId: '…' },
    run: (args) => ({ tool: 'agent_session', args: { action: 'wait', sessionId: args.sessionId } }),
    next: (args) => `Next: once its answer is used, ${call('delete', { sessionId: args.sessionId })} archives it.`,
  },
  stop: {
    does: 'Stops a session you started; it keeps its conversation.',
    when: 'When its work is no longer wanted or it went wrong.',
    schema: z.object({ sessionId: CHILD_ID }).strict(),
    example: { sessionId: '…' },
    run: (args) => ({ tool: 'agent_session', args: { action: 'stop', sessionId: args.sessionId } }),
    next: (args) => `Next: ${call('delete', { sessionId: args.sessionId })} archives it.`,
  },
  delete: {
    does: 'Archives a session you started (work not on the trunk is kept in the archive).',
    when: 'Once its answer is used, or after stopping it.',
    schema: z.object({ sessionId: CHILD_ID }).strict(),
    example: { sessionId: '…' },
    run: (args) => ({ tool: 'agent_session', args: { action: 'delete', sessionId: args.sessionId } }),
    next: () => 'Next: tell the person in one line.',
  },
}

const HELP_SCHEMA = z.object({ action: z.string().optional().describe('One action to explain; all of them if left out.') }).strict()

/** One action's usage, from its schema as it is now: what the help action and a wrong call answer with */
function usage(name: string, a: Action): string {
  const json = z.toJSONSchema(a.schema) as { properties?: Record<string, { type?: unknown; enum?: unknown[]; description?: string }>; required?: string[] }
  const required = new Set(json.required ?? [])
  const fields = Object.entries(json.properties ?? {}).map(([k, p]) => {
    const type = p.enum ? p.enum.map((v) => JSON.stringify(v)).join('|') : Array.isArray(p.type) ? p.type.join('|') : String(p.type ?? 'any')
    return `  - ${k} (${type}${required.has(k) ? ', required' : ''})${p.description ? `: ${p.description}` : ''}`
  })
  return [`## ${name}`, a.does, `When: ${a.when}`, fields.length ? `Arguments:\n${fields.join('\n')}` : 'Arguments: none.', `Example: ${call(name, a.example)}`].join('\n')
}

function helpText(only?: string): string {
  const head = 'sessions: see and run sessions. Call it as sessions(action="<action>", args={…}); args is an object with the fields below.'
  if (only !== undefined && ACTIONS[only]) return `${head}\n\n${usage(only, ACTIONS[only])}`
  return `${head}\n\n${Object.entries(ACTIONS).map(([n, a]) => usage(n, a)).join('\n\n')}`
}

/** Runs one old tool as the seat's own handler would, past the seat check (the caller already holds `sessions`) */
export type RunReplaced = (tool: string, args: Record<string, unknown>) => Promise<ToolOutput>

/** The `sessions` tool: checks the action's arguments strictly, runs the old tool behind it, and names the next step */
export async function runSessions(input: { action: string; args?: Record<string, unknown> | string }, profile: ToolProfile, run: RunReplaced): Promise<ToolOutput> {
  const action = input.action.trim().toLowerCase()
  // Codex's exec may hand the arguments over as JSON text
  let raw: unknown = input.args ?? {}
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      /* answered below, with the action's usage */
    }
  }
  if (raw === null) raw = {}
  if (action === 'help') {
    const h = HELP_SCHEMA.safeParse(raw)
    return { text: helpText(h.success ? h.data.action : undefined) }
  }
  const a = ACTIONS[action]
  if (!a) return { text: `No action ${JSON.stringify(input.action)}. Actions: ${Object.keys(ACTIONS).join(', ')}, help. ${call('help')} explains each.`, isError: true }
  const parsed = a.schema.safeParse(raw)
  if (!parsed.success) return { text: `Wrong arguments for sessions action "${action}": ${issuesText(parsed.error)}.\n\n${usage(action, a)}`, isError: true }
  const target = a.run(parsed.data, profile)
  const out = await run(target.tool, target.args)
  const text = sessionsCalls(out.text)
  if (out.isError) return { ...out, text }
  return { ...out, text: /sessions\(action=/.test(text) ? text : `${text}\n${a.next(parsed.data, text)}` }
}

/** Each old tool's action in `sessions` */
const ACTION_OF: Record<(typeof REPLACED_BY_SESSIONS)[number], string> = { read_session: 'read', list_sessions: 'list', recall: 'search', start_agent: 'start', agent_session: 'wait' }
const OLD_NAME = /\b(read_session|list_sessions|recall|start_agent|agent_session)\b/g
const actionNamed = (t: string) => `sessions action "${ACTION_OF[t as keyof typeof ACTION_OF]}"`

/** agent_session's actions as `sessions` names them; one it has no action for is read with `read` */
const AGENT_ACTION: Record<string, string> = { wait: 'wait', stop: 'stop', delete: 'delete', list: 'list', status: 'read', answer: 'read' }

/**
 * Centralu's answers name the old tools' calls (`read_session(sessionId="x", around=3)`); for a seat served `sessions` they
 * name its form. JSON-quoted text is someone else's words and is passed over whole, as `agentCallsFor` does.
 */
export function sessionsCalls(text: string): string {
  return text.replace(
    /"(?:[^"\\\n]|\\.)*"|\b(read_session|list_sessions|recall|start_agent|agent_session)(?:\(([^)]*)\))?/g,
    (whole: string, tool?: string, inner?: string) => {
      if (!tool) return whole
      if (inner === undefined) return actionNamed(tool)
      const pairs = [...(inner ?? '').matchAll(/(\w+)=("(?:[^"\\]|\\.)*"|[^,]+)/g)].map((m) => [m[1]!, m[2]!.trim()] as const)
      let action = ACTION_OF[tool as keyof typeof ACTION_OF]
      if (tool === 'agent_session') {
        const named = pairs.find(([k]) => k === 'action')?.[1].replace(/"/g, '')
        action = AGENT_ACTION[named ?? 'wait'] ?? 'read'
      }
      const kept = pairs.filter(([k]) => !(tool === 'agent_session' && (k === 'action' || k === 'card' || k === 'text')))
      return `sessions(action="${action}"${kept.length ? `, args={${kept.map(([k, v]) => `${k}: ${v}`).join(', ')}}` : ''})`
    },
  )
}

/** A seat's instructions with the five names given as `sessions`' actions; the rest of the words unchanged */
export function sessionsInstructions(text: string): string {
  return text
    .replace(/the start_agent command/g, 'sessions action "start"')
    .replace(OLD_NAME, actionNamed)
}
