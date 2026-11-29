import type { z } from 'zod'
import { frameField } from '@cc/protocol'
import type { AgentListRow, AppToolResult, AppToolSpec, ChildRunResult, AskProjectResult, CentraluTools, RoutedCard, SessionAppEntry, TurnProgress } from '../adapters/contract.js'
import type { ToolOutput } from '../apps/contract.js'
import { interruptionWords } from './interruptions.js'

/**
 * Someone else's text as one JSON string on one line (#121). JSON.stringify escapes every control character but
 * leaves U+2028 and U+2029, which a reader may take for line breaks; they are escaped too.
 */
export function trustedJsonText(value: string): string {
  return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

/**
 * A name as one quoted line for a card the person reads before deleting or a line the model reads (#1219): JSON-quoted,
 * and every control and format character (bidi overrides, zero-width ones, C1 controls) written as an escape, so the
 * line reads as what it holds. Cut to `max` characters. `trustedJsonText` leaves the format characters alone.
 */
export function plainQuoted(value: string, max = 60): string {
  const cut = value.length > max ? `${value.slice(0, max)}…` : value
  return JSON.stringify(cut).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => {
    const code = c.codePointAt(0)!
    return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
}

/**
 * How many rows a reader's list shows (#984): its view spans every project and linked machine, and the list rides in
 * its context. The rest are counted, with the way to narrow.
 */
export const READER_LIST_CAP = 40

/** `readerSet`: the caller's seat lists with the reader set's read_session (`has(seat, 'reads')`), not the directing seats' list_sessions */
export async function listSessionsText(tools: CentraluTools, readerSet: boolean, project?: string): Promise<ToolOutput> {
  const all = await tools.listSessions(project ? { project } : undefined)
  if (all.length === 0) {
    if (project) return { text: `No session in a project called ${frameField(project)}. Leave project out to list every one.` }
    return { text: readerSet ? 'There are no other sessions.' : 'There are no sessions under management.' }
  }
  const list = readerSet ? all.slice(0, READER_LIST_CAP) : all
  const more = all.length - list.length
  return {
    text: list
      .map(
        (s) =>
          // A linked machine's session says where it runs (#82 phase 4), and why the row is only what was last known
          // Names on one line (#838): a session's name is set by rename or an auto-name, and a line break in it made a row of its own
          `- ${frameField(s.name)} [${s.sessionId}] · project ${frameField(s.project)}${s.machine ? ` on ${frameField(s.machine)}` : ''} · ${s.tool} · ${s.waitingOn === 'question' ? 'waiting on a question' : s.state}` +
          (s.away ? ` · ${s.away}` : '') +
          // A turn cut short by the network or a quit looks like any session at rest (#698)
          (s.interruption ? ` · ${interruptionWords(s.interruption)}` : '') +
          // If merge status is not shown, the manager keeps assigning work to a finished branch (#69, dogfooding)
          (s.merged ? ' · merged' : '') +
          // PR status (#76 stage 3) — assigning new work to a branch awaiting review pollutes the PR
          (s.pr ? ` · PR #${s.pr.number}(${s.pr.state})` : '') +
          (s.lastActive ? ` · last ${s.lastActive}` : '') +
          (s.preview ? `\n    recent (JSON): ${trustedJsonText(s.preview)}` : ''),
      )
      .join('\n') + (more > 0 ? `\n${more} more; pass project to narrow.` : ''),
  }
}

/**
 * The cards of a delegated turn as the caller reads them (#676). The questions, options and approval detail are the
 * target's words: each card is one JSON line, as an answer is, so nothing in it can pose as a line of ours.
 */
export function cardsText(cards: readonly RoutedCard[]): string {
  return cards
    .map((c) =>
      c.kind === 'question'
        ? `card ${c.card} (question${c.answerable ? '' : ', only the person can answer it'}), as JSON: ${trustedJsonText(JSON.stringify(c.questions.map((q) => ({ question: q.question, header: q.header, options: q.options.map((o) => o.label), ...(q.options.some((o) => o.description) ? { descriptions: q.options.map((o) => o.description) } : {}), multiSelect: q.multiSelect }))))}`
        : `card ${c.card} (approval${c.answerable ? ', yours to allow or deny' : ', only the person can answer it'}), as JSON: ${trustedJsonText(JSON.stringify(c.detail))}`,
    )
    .join('\n')
}

/** The cards a session the caller gave work is waiting on, under `head` ("Waiting", or the session named) */
export const waitingCards = (head: string, cards: readonly RoutedCard[]): string => `${head} on you in work you gave it:\n${cardsText(cards)}\n`

/** An answer the caller gave to card `card` of `who`, which goes on */
export const answeredCard = (card: string, who: string): string => `Answered card ${card} in ${who}; it goes on.`

/**
 * Where a running turn is (#1186), said after "still working": how long it has recorded nothing, and its last step,
 * which can be the session's own words (a command it runs), so quoted as JSON
 */
function progressText(p: TurnProgress | undefined): string {
  if (!p) return ''
  return ` It last recorded something ${p.quietFor} ago${p.lastStep ? `; its last step, as JSON: ${JSON.stringify(p.lastStep)}` : ''}.`
}

/**
 * A send that went as mail to a session that could not take it now (docs/plans/mailbox.md §10.6.2): it joins the session's turn when its tool
 * takes it, else waits for the turn's end, and that turn's end is reported by mail, unless it is a note (#2258). `tool`: the call that sent it,
 * which names the fork a caller may want instead
 */
export function mailedText(m: { sessionName: string; sessionId: string; messageId: string; lowMemory?: string; note?: true }, tool: 'mail' | 'ask_project' | 'send_to_session'): string {
  // A fork turned into mail (#686): said first, so the caller does not wait for a fork that never came
  const instead = m.lowMemory ? `Not forked: memory is low (${m.lowMemory}), so it was sent as mail instead, which starts no new process. ` : ''
  const fork = tool === 'ask_project' ? '' : ' ifBusy "fork" starts a copy of it on work that cannot wait.'
  // A sender with no wait call of its own is told how to wait (#2595); one that has agent_session's is told there
  const told = m.note ? '' : `; ${toldAtTurnEnd(tool === 'send_to_session')}`
  return `${instead}"${m.sessionName}" [${m.sessionId}] is busy, so this went to it as mail ${m.messageId}: it reaches the session in its current turn, or as soon as it can take it${told}.${fork}`
}

export const ANSWER_FORM = 'Answer a question with its option label, or your own words; one line per question; several choices of one question separated by ";". The person may answer first; the first answer counts.'

/**
 * What the model reads back from ask_project (#371). The delegated session's answer is someone else's words, so it
 * is fenced the way a worker's preview is (JSON-quoted, one line): a line in it cannot pose as a line of ours. The
 * session is named so the person can be pointed at it; the paths come last, as a list the model can act on.
 */
export function askProjectText(r: AskProjectResult): ToolOutput {
  if (!r.ok) return { text: r.error, isError: true }
  const where = `the session "${r.sessionName}" [${r.sessionId}] in ${r.project}`
  if (r.state === 'mailed') return { text: mailedText(r, 'ask_project') }
  if (r.state === 'asking') {
    return {
      text:
        `${where} is waiting on you in the task you gave it:\n${cardsText(r.cards)}\n` +
        `Answer with agent_session(sessionId="${r.sessionId}", action="answer", card=…, text=…). ${ANSWER_FORM} ` +
        `Then call ask_project with project "${r.project}", session "${r.sessionId}" and no task to wait for the answer.`,
    }
  }
  if (r.state === 'working') {
    return {
      text:
        `${r.project} is still working on it in ${where}${r.notice ? ` — ${r.notice}` : ''}.${progressText(r.progress)} ` +
        `To keep waiting, call ask_project again with project "${r.project}", session "${r.sessionId}" and no task; the work goes on meanwhile.`,
    }
  }
  const lines = [
    r.paused ? `${r.project} has not finished (from ${where}): ${r.paused} What it said so far, as JSON:` : `${r.project} answered (from ${where}), as JSON:`,
    trustedJsonText(r.answer || '(no final text)'),
  ]
  if (r.readable.length) lines.push(`You can read these now: ${r.readable.join(', ')}`)
  if (r.outside.length) lines.push(`Named outside ${r.project}'s folder (not opened for you): ${r.outside.join(', ')}`)
  return { text: lines.join('\n') }
}

/**
 * The promise that a turn's end is reported, in one wording wherever it is made. `poll`: the caller has no wait call of its own, so it is told
 * not to poll too: Codex, told a send is reported, sleeps in its shell and polls (#2595). In the answer rather than a description: it costs
 * nothing until it is shown
 */
export function toldAtTurnEnd(poll: boolean): string {
  return `you are told when its turn ends${poll ? ': do not sleep or poll for it; with nothing else to do, end your turn' : ''}`
}

/** Said with agent_session's promise of the end: a parent polls `status` while its child works (#747); `wait` is named next */
const NO_POLLING = 'Do not check on it with status meanwhile. With nothing else to do, wait is the one call that blocks until the end:'

/**
 * Said wherever an answer names `send` (#747). The same parent gave two children it had started for read-only research
 * the editing work as well: their names, set from the first task, no longer said what they did in the person's list.
 */
const NEW_ROLE_NEW_AGENT =
  "For another kind of work (say, editing files after read-only research), start a new agent instead, with the task written in full: it starts without this one's context, and this one's name and role came from its first task."

/**
 * Said wherever a child's answer reaches its parent (#690). On 2026-10-14 a parent used fourteen children's answers and
 * left every one of them in the person's list until told it could delete them: asked why, it said it forgot the last
 * step, and nothing it read named it. Here rather than in start_agent's description, which rides in every request; the
 * answer is read exactly when the result is used. Never a delete of its own: deleting can drop a branch, so it stays
 * the parent's or the person's call.
 */
export function cleanUpLine(sessionId: string, call = `agent_session(sessionId="${sessionId}", action="delete")`): string {
  return `Archive it once its answer is used: ${call}. Keep it only if more work on the same thing is coming soon, and archive it when that is done. Work not on the trunk is kept in the session archive.`
}

/** agent_session list (#690): the caller's own children, each with what deleting it would cost */
export function agentListText(r: { ok: true; agents: readonly AgentListRow[] } | { ok: false; error: string }): ToolOutput {
  if (!r.ok) return { text: r.error, isError: true }
  const rows = r.agents
  if (rows.length === 0) return { text: 'No session start_agent started from here is left.' }
  const finished = rows.filter((r) => r.state === 'finished').length
  const lines = rows.map(
    (r) =>
      `- ${frameField(r.name)} [${r.sessionId}] · ${r.tool} · ${r.state === 'paused' ? 'paused (background work)' : r.state}${r.asleep ? ' (asleep)' : ''}` +
      (r.machine ? ` · on ${frameField(r.machine)}` : '') +
      (r.worktree ? ` · worktree branch ${frameField(r.worktree.branch)}${r.worktree.unmerged ? ', not merged: a delete keeps its work in the session archive' : ', merged'}` : '') +
      (r.lastActive ? ` · last ${r.lastActive}` : ''),
  )
  return {
    text:
      `Sessions you started (${rows.length}, ${finished} finished):\n${lines.join('\n')}\n` +
      (finished ? 'Delete each finished one whose answer you have used: agent_session(sessionId=…, action="delete").' : 'None is finished yet.'),
  }
}

/**
 * What the model reads back from start_agent and agent_session (#561). The child's answer is fenced like ask_project's
 * (JSON-quoted, one line): it is another session's words. Each state names the next call, which is how a model that
 * has only start_agent loaded finds agent_session.
 */
export function agentRunText(r: ChildRunResult): ToolOutput {
  if (!r.ok) return { text: r.error, isError: true }
  // No session yet (#673): the handle is the request's, and the card stays up for the person
  if (r.state === 'pending' && r.lowMemory) {
    // Allowed, but queued until memory recovers (#686): the caller is told the start is coming, not refused
    return {
      text:
        `queued: low memory. No session yet: starting ${r.tool} is allowed and waits for memory (${r.lowMemory.available} free, ` +
        `${r.lowMemory.floor} needed; request ${r.sessionId}). It starts when memory frees up, and ${toldAtTurnEnd(false)}; ` +
        `if memory stays low for ${r.lowMemory.maxWaitMinutes} minutes it gives up and you will be told. Carry on with other work, and do not ` +
        `do this with your own subagents instead. ${NO_POLLING} ` +
        `agent_session(sessionId="${r.sessionId}", action="wait") waits, action="stop" withdraws it.`,
    }
  }
  if (r.state === 'pending') {
    return {
      text:
        `No session yet: starting ${r.tool} is waiting for the person's answer on the card in your session (request ${r.sessionId}). ` +
        'Carry on with other work, and do not do this with your own subagents instead. If they allow it, the session starts and ' +
        `${toldAtTurnEnd(false)}; if they refuse or it is withdrawn, you will be told. ${NO_POLLING} ` +
        `agent_session(sessionId="${r.sessionId}", action="wait") waits for the answer, action="stop" withdraws the request.`,
    }
  }
  const who = `the ${r.tool ? `${r.tool} ` : ''}session "${r.sessionName}" [${r.sessionId}]` + (r.via === 'fork' ? `, a fork of [${r.forkedFrom}]` : '')
  return agentStateText(r, who)
}

/** How a session the caller gave ask_project work is waited on (`askedOf`): ask_project again with no task, its project named when known */
function askedWait(project: string, sessionId: string): string {
  return `To wait for its answer, call ask_project with ${project ? `project "${project}"` : 'its project'}, session "${sessionId}" and no task.`
}

function agentStateText(r: Exclude<Extract<ChildRunResult, { ok: true }>, { state: 'pending' }>, who: string): ToolOutput {
  switch (r.state) {
    case 'working':
      return {
        text:
          `${who} is working on it${r.notice ? ` — ${r.notice}` : ''}.${progressText(r.progress)} ` +
          (r.reported ? `You will be told when it ends. ${NO_POLLING} ` : '') +
          (r.askedOf !== undefined ? askedWait(r.askedOf, r.sessionId) : `agent_session(sessionId="${r.sessionId}", action="wait") waits for its answer, action="stop" stops it.`),
      }
    case 'asking':
      return {
        text:
          waitingCards(`${who} is waiting`, r.cards) +
          `agent_session(sessionId="${r.sessionId}", action="answer", card=…, text=…) answers it. ${ANSWER_FORM}`,
      }
    case 'mailed':
      return { text: `${mailedText(r, 'mail')} agent_session(sessionId="${r.sessionId}", action="stop") withdraws it until it is delivered.` }
    case 'answered':
      return { text: `${answeredCard(r.card, who)} ${r.askedOf !== undefined ? askedWait(r.askedOf, r.sessionId) : `agent_session(sessionId="${r.sessionId}", action="wait") waits for its answer.`}` }
    case 'stopped':
      // A request withdrawn before the person answered has no session to name (#673)
      if (!r.sessionName) return { text: `Withdrew request ${r.sessionId}: its card is gone and no session was started.` }
      return { text: `Stopped ${who}.${r.notice ? ` ${r.notice}` : ''}` }
    case 'deleted':
      if (r.branch === undefined) return { text: `Moved ${who} to the session archive. Tell the person in one line.` }
      // The worktree folder was already gone (#715): nothing was lost, and the answer says what became of the branch
      if (r.note) return { text: `Moved ${who} to the session archive. ${r.note} Tell the person in one line.` }
      return {
        text:
          (r.warning ? `Moved ${who} to the session archive. Warning: ${r.warning} ` : `Cleaned up ${who}: its worktree and branch "${r.branch}" were removed and the session was archived. `) +
          (r.setAside.changedFiles || r.setAside.commits
            ? `${r.setAside.changedFiles} uncommitted files, ${r.setAside.commits} commits not on the trunk, kept in the session archive. `
            : 'Nothing needed setting aside. ') +
          'Tell the person in one line.',
      }
    case 'at_rest':
      return {
        text:
          `${who} is not working on anything you gave it (${r.sessionState}${r.interruption ? `, ${interruptionWords(r.interruption)}` : ''}). Its last answer, as JSON:\n${trustedJsonText(r.answer || '(no final text)')}\n` +
          (r.notice ? `${r.notice}\n` : '') +
          `mail(action="send", to="${r.sessionId}", text=…) gives it more. ${NEW_ROLE_NEW_AGENT}` +
          (r.cleanUp ? `\n${cleanUpLine(r.sessionId)}` : ''),
      }
    case 'done': {
      const lines = [`${who} answered, as JSON:`, trustedJsonText(r.answer || '(no final text)')]
      if (r.notice) lines.push(r.notice)
      if (r.readable.length) lines.push(`You can read these now: ${r.readable.join(', ')}`)
      if (r.outside.length) lines.push(`Named outside its folder (not opened for you): ${r.outside.join(', ')}`)
      lines.push(`mail(action="send", to="${r.sessionId}", text=…) continues with it. ${NEW_ROLE_NEW_AGENT}`)
      if (r.cleanUp) lines.push(cleanUpLine(r.sessionId))
      return { text: lines.join('\n') }
    }
  }
}

/** A card that closed unanswered (its window went, or it was withdrawn), and what was therefore not done */
export const cardWithdrawn = (notDone: string, card = 'The card'): string => `${card} was withdrawn before the person answered, so ${notDone}.`

/** The same for a question to the person that closed unanswered (a consent to reach, to start, to relaunch) */
export const questionWithdrawn = (notDone: string): string => `The question to the person was withdrawn before they answered, so ${notDone}.`

/** A card allowed after what it would change was removed: nothing done, `notDone` saying what */
export const removedWhileCardStood = (what: string, notDone: string): string => `${what} was removed while the card stood, so nothing was ${notDone}.`

/** A card answered after what it named went away by other means */
export const goneWhileCardStood = (what: string): string => `${what} was already gone while the card stood; nothing more was done.`

/** "1 file", "3 files": a count with its noun, `many` where adding an s is not the plural */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** A schema's complaints, one per argument, the same way for a tool, a command run through centralu_run and an app's tool (#2231) */
export function issuesText(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join('.') || '(args)'}: ${i.message}`).join('; ')
}

/** A tool's name as the `app` listing writes it (#2231): marked when the app says it only reads, so it is never asked about */
const toolName = (t: AppToolSpec): string => (t.annotations?.readOnlyHint === true ? `${t.name} (reads)` : t.name)

/**
 * A tool in the apps overview with its argument names, `read_discussion(item, comments?) (reads)` (#2231): measured on the project
 * board, a model that called after the overview alone guessed the arguments' names (3 of 3 first calls of read_discussion refused),
 * so the overview names them; the types and descriptions stay in one app's list
 */
function toolWithArgs(t: AppToolSpec): string {
  const props = t.inputSchema.properties
  const required = new Set(Array.isArray(t.inputSchema.required) ? t.inputSchema.required.filter((r): r is string => typeof r === 'string') : [])
  const names = props && typeof props === 'object' && !Array.isArray(props) ? Object.keys(props).map((k) => (required.has(k) ? k : `${k}?`)) : []
  return toolName({ ...t, name: `${t.name}(${names.join(', ')})` })
}

/** The first line of an app author's text, JSON-quoted: their words, not ours (#121) */
const authorLine = (text: string | undefined): string => trustedJsonText((text ?? '').split('\n')[0]?.trim() ?? '')

/** The session's apps in one sentence, for an answer that names a wrong one */
export function appListLine(apps: readonly SessionAppEntry[]): string {
  return apps.length ? `Its apps: ${apps.map((a) => a.name).join(', ')}.` : 'It has no apps.'
}

/**
 * `app` `list` with no app (#2231): this session's apps, one per line, with their tool names when the host has read them
 * (listing one app starts it). `find` is how this seat finds apps to attach, where it has that.
 */
export function appsText(apps: readonly SessionAppEntry[], find: string | undefined): string {
  const more = find ? ` ${find} finds apps it can attach.` : ''
  if (!apps.length) return `This session has no apps.${more}`
  const lines = apps.map(
    (a) =>
      `- ${a.name}: ${trustedJsonText(a.title)}${a.description ? ` ${authorLine(a.description)}` : ''}\n` +
      `    tools: ${a.tools ? a.tools.map(toolWithArgs).join(', ') || '(none)' : '(listed with app(action="list", app=…))'}`,
  )
  return `${lines.join('\n')}\napp(action="list", app=…) gives one app's tools and arguments; app(action="call", app=…, tool=…, args={…}) calls one.${more}`
}

/** `app` `list` with an app (#2231): its tools, one line each with the read-only mark, and each one's arguments as JSON Schema */
export function appToolsText(app: string, tools: readonly AppToolSpec[]): string {
  if (!tools.length) return `${app} lists no tools yet.`
  const lines = tools.map((t) => `- ${toolName(t)}: ${authorLine(t.description)}\n    args: ${JSON.stringify(t.inputSchema)}`)
  return `${lines.join('\n')}\nCall one with app(action="call", app=${JSON.stringify(app)}, tool=…, args={…}).`
}

/** An app's own result as a tool's answer (#2231): its content and structured part as the app gave them, its text joined for a path that reads text only */
export function toolOutputOf(r: AppToolResult): ToolOutput {
  const text = r.content
    .map((c) => (typeof c === 'object' && c !== null && 'type' in c && c.type === 'text' && 'text' in c && typeof c.text === 'string' ? c.text : ''))
    .filter(Boolean)
    .join('\n')
  return { text, content: r.content, isError: r.isError === true, ...(r.structuredContent ? { structuredContent: r.structuredContent } : {}) }
}
