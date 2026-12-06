import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import type { NormalizedEvent } from '@cc/protocol'
import type { AgentProcess, AgentSpawnSpec } from '../contract.js'

/**
 * Plays a recording (docs/plans/acp-adapter.md §10.2) into an adapter as its tool: each line the adapter writes is
 * matched against the next recorded outgoing one, then the recorded incoming lines up to the next outgoing one are
 * written back. What "the same frame" means is the protocol's (`FrameCodec`): JSON-RPC (ACP) matches by method and
 * rewrites answer ids; a stream-json CLI's lines match by their `type`. Tool-neutral, like the recorder. A recording holds every process a scenario started, one after another, each ended by its `exit`.
 * Nothing waits on a clock: a frame goes out when the adapter has sent what precedes it.
 */

/** `line`: where the frame is in its file (the header is line 1), so a mismatch can name it */
type Rec = { t: number; dir: 'in' | 'out' | 'exit'; msg?: Record<string, unknown>; code?: number | null; signal?: string | null; line?: number }

/** `name`: the file as `<tool version>/<scenario>.jsonl`, for a failure to name */
export type Recording = { name?: string; header: Record<string, unknown>; frames: Rec[] }

export function loadRecording(path: string): Recording {
  const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
  const [head, ...frames] = lines
  return { name: `${basename(dirname(path))}/${basename(path)}`, header: (head?.header ?? {}) as Record<string, unknown>, frames: frames.map((f, i) => ({ ...f, line: i + 2 }) as Rec) }
}

/** The recording a file URL names (`new URL('./recordings/…', import.meta.url)`), for a test outside the OS layer */
export function recordingAt(url: URL): Recording {
  return loadRecording(fileURLToPath(url))
}

/** Where `sent` first differs from `want`: the JSON path (empty for the whole value) and both values there */
export function firstDifference(sent: unknown, want: unknown, path = ''): { path: string; want: unknown; sent: unknown } | null {
  if (isDeepStrictEqual(want, sent)) return null
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object'
  if (isObject(want) && isObject(sent) && Array.isArray(want) === Array.isArray(sent)) {
    for (const k of new Set([...Object.keys(want), ...Object.keys(sent)])) {
      const found = firstDifference(sent[k], want[k], Array.isArray(want) ? `${path}[${k}]` : path ? `${path}.${k}` : k)
      if (found) return found
    }
  }
  return { path, want, sent }
}

/** Null when `sent` is `want`, else where they differ, in words (`what`: the line being compared; `against`: where `want` comes from) */
export function differs(what: string, sent: unknown, want: unknown, against = 'the recording'): string | null {
  const d = firstDifference(sent, want)
  const show = (v: unknown) => (v === undefined ? 'nothing' : JSON.stringify(v).slice(0, 200))
  return d && `${what}: first difference at ${d.path || 'the line itself'}: ${against} has ${show(d.want)}, the adapter sent ${show(d.sent)}`
}

/** The recordings under `root`: one folder per tool version, with the scenarios recorded in it and each one's file */
export function recordedFolders(root: string): { dir: string; names: string[]; file(name: string): string }[] {
  return readdirSync(root).map((dir) => ({
    dir,
    names: readdirSync(join(root, dir)).map((f) => f.replace(/\.jsonl$/, '')),
    file: (name) => join(root, dir, `${name}.jsonl`),
  }))
}

/** The folder of the newest tool version under `root`, of those that hold `scenario` if one is named: a re-recording on a version bump replaces the old one */
export function newestVersion(root: string, scenario?: string): string {
  const numbers = (dir: string) => dir.replace(/^[a-z-]+-/, '').split('.').map(Number)
  const newer = (a: string, b: string) => numbers(a).reduce((order, n, i) => order || n - (numbers(b)[i] ?? 0), 0)
  return recordedFolders(root)
    .filter((f) => scenario === undefined || f.names.includes(scenario))
    .map((f) => f.dir)
    .sort(newer)
    .at(-1)!
}

/** A new folder for a replay to run in, and the way to take it away */
export function temporaryFolder(prefix: string): { path: string; remove(): void } {
  const path = mkdtempSync(join(tmpdir(), prefix))
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) }
}

/**
 * What went wrong in a replay; a test asserts it stays empty and that every frame was used. `failed` rejects at the first
 * mismatch with where it is (the recording, its line, the JSON path), so a run ends there instead of waiting out a step the
 * adapter will never reach; `waitingFor` says what the replay waits for next, for a run that only stalls
 */
export type ReplayState = { problems: string[]; left(): number; spawned: number; failed: Promise<never>; waitingFor(): string }

const idOf = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')

/** What "the same frame" means for one protocol */
export type FrameCodec = {
  /** Null when `sent` is the recorded outgoing frame, else why not; `ids` maps recorded ids to the adapter's own */
  match(sent: Record<string, unknown>, recorded: Record<string, unknown>, ids: Map<string, string | number>): string | null
  /** A recorded incoming frame as it is written to the adapter */
  rewrite(incoming: Record<string, unknown>, ids: Map<string, string | number>): Record<string, unknown>
  /**
   * Whether the lines the adapter sends with nothing from the tool between them may come in another order than recorded.
   * They are sent from separate asynchronous paths (an answer to the tool's request, a context query, a Stop), so their
   * order differs between runs; what a line is answered with does not depend on it
   */
  readonly unordered?: (sent: Record<string, unknown>) => boolean
  /**
   * A line the adapter sends when it likes, a moment after the tool has finished (Claude: the plan's usage, asked of the CLI once a turn has ended):
   * a recording may end with it, and a replay that finishes before the adapter asks is not short of it. If the adapter does send it, it is compared
   */
  readonly optionalAtEnd?: (recorded: Record<string, unknown>) => boolean
  /**
   * A query the adapter makes when it likes, not because the tool said something (Claude: a context reading, sent when
   * the previous one has been answered, so how many go out and where depends on timing). Neither it nor its answer is
   * played from the recording: the adapter is answered with the recording's first answer to one
   */
  readonly probe?: {
    is(line: Record<string, unknown>): boolean
    /** Whether `line` answers one of the recorded probes `asked` (by their ids) */
    answers(line: Record<string, unknown>, asked: Set<string>): boolean
    requestId(line: Record<string, unknown>): string
    /** The answer to `asked`, made from a recorded one */
    answer(asked: Record<string, unknown>, recorded: Record<string, unknown>): Record<string, unknown>
    /** What stands for the recorded answer where the recording holds none, if the tool would have answered: left unanswered when absent */
    readonly unrecorded?: Record<string, unknown>
  }
}

/** JSON-RPC 2.0 (ACP): a request or notification by its method, an answer to the tool's request by its id and result */
const jsonRpcCodec: FrameCodec = {
  match(sent, want, ids) {
    if (typeof want.method === 'string') {
      if (sent.method !== want.method) return `the adapter sent ${describe(sent)} where the recording sends ${describe(want)}`
      if (want.id !== undefined && (typeof sent.id === 'string' || typeof sent.id === 'number')) ids.set(idOf(want.id), sent.id)
      return null
    }
    if (idOf(sent.id) !== idOf(want.id)) return `the adapter answered ${describe(sent)} where the recording answers ${describe(want)}`
    return differs('the adapter’s answer', sent.result ?? null, want.result ?? null)
  },
  rewrite(incoming, ids) {
    const msg = { ...incoming }
    if (msg.id !== undefined && msg.method === undefined) msg.id = ids.get(idOf(msg.id)) ?? msg.id
    return msg
  },
}

/**
 * Codex's app-server: JSON-RPC as ACP's, with the recorded `<cwd>` read as the folder the replay runs in (a path in an
 * answer, a file change, a command's output). `cwd`: that folder.
 * `ignoreParams`: parameters of a thread's `thread/start` or `thread/resume` not compared, where the recording's are not the
 * replay's (the bridge's address and credential in `config`, the tools' instructions in `developerInstructions`: words that
 * change with the build); a test asserts what it needs of them.
 * `ignoreConfig`: paths (each a list of keys) into a thread's `config` not compared either (the bridge, the trust list, the
 * recording host's compaction limit); the rest of the config is.
 * `skills`: a host's session asks for `skills/list` when it likes, so it is a probe: from the recording, else with this (`recordedSkillsList`).
 * `host`: a recording of the driver alone, played to a host's session; the driver names no message where a host names each, so the
 * host's name is accepted, and the app-server's echo (an item with `clientId: null`) carries it. A recording made through a host is as is.
 */
export const codexCodec = (
  cwd: string,
  opts: {
    ignoreParams?: readonly string[]
    ignoreConfig?: readonly (readonly string[])[]
    /** By method, parameters a recording made before them lacks (`cwd` on `thread/resume`, #2532), compared where it has them */
    since?: Record<string, readonly string[]>
    skills?: Record<string, unknown>
    host?: boolean
  } = {},
): FrameCodec => {
  /** The id a run makes up for an input (`clientUserMessageId`), which the app-server says back on the input's item */
  const ownId = (params: unknown): string | undefined => {
    const id = (params as { clientUserMessageId?: unknown } | undefined)?.clientUserMessageId
    return typeof id === 'string' ? id : undefined
  }
  // The ignored parameters are a thread's own (`thread/start`, `thread/resume`): the same name in another request is compared
  const withoutOwnId = (params: unknown, method: string): unknown => {
    if (!params || typeof params !== 'object') return params
    const own = method === 'thread/start' || method === 'thread/resume'
    const kept = Object.fromEntries(Object.entries(params).filter(([k]) => k !== 'clientUserMessageId' && !(own && opts.ignoreParams?.includes(k))))
    const config = (kept as { config?: unknown }).config
    return own && opts.ignoreConfig && config && typeof config === 'object' ? { ...kept, config: opts.ignoreConfig.reduce<unknown>((c, path) => without(c, path), config) } : kept
  }
  /** The names the host gave messages whose recorded echo has none, in the order they were sent, and the one each echoing item was given */
  const unnamed: string[] = []
  const given = new Map<string, string>()
  return {
    ...(opts.skills
      ? {
          probe: {
            is: (line) => line.method === 'skills/list',
            answers: (line, asked) => line.method === undefined && asked.has(idOf(line.id)),
            requestId: (line) => idOf(line.id),
            answer: (asked, recorded) => ({ ...inFolder(recorded, cwd), id: asked.id }),
            unrecorded: { result: opts.skills },
          },
        }
      : {}),
    match(sent, want, ids) {
      const recorded = inFolder(want, cwd)
      const problem = jsonRpcCodec.match(sent, recorded, ids)
      if (problem || typeof recorded.method !== 'string') return problem
      // A request is also the same by what it asks for (the launch policy, the text, the model), not by its method alone
      const lacks = (opts.since?.[recorded.method] ?? []).filter((k) => !(k in record(recorded.params)))
      const sentParams = lacks.reduce<unknown>((p, k) => without(p, [k]), sent.params ?? null)
      const params = differs(`${recorded.method}’s params`, withoutOwnId(sentParams, recorded.method), withoutOwnId(recorded.params ?? null, recorded.method))
      if (params) return params
      const mine = ownId(sent.params)
      const theirs = ownId(recorded.params)
      if (mine && theirs) ids.set(theirs, mine)
      else if (mine && opts.host) unnamed.push(mine)
      else if (mine || theirs) return `the adapter sent ${recorded.method} ${mine ? 'with' : 'without'} an input id where the recording ${mine ? 'has none' : 'has one'}`
      return null
    },
    rewrite(incoming, ids) {
      const swap = (v: unknown): unknown => {
        if (typeof v === 'string') return ids.get(v) ?? v
        if (Array.isArray(v)) return v.map(swap)
        if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]))
        return v
      }
      const msg = inFolder(swap(jsonRpcCodec.rewrite(incoming, ids)), cwd) as Record<string, unknown>
      const item = (msg.params as { item?: { type?: string; id?: string; clientId?: unknown } } | undefined)?.item
      if (opts.host && item?.type === 'userMessage' && item.clientId === null && item.id) {
        // The app-server says a named message back on its item, the same name on the start and the end of it
        if (!given.has(item.id) && unnamed.length > 0) given.set(item.id, unnamed.shift()!)
        if (given.has(item.id)) item.clientId = given.get(item.id)
      }
      return msg
    },
  }
}

/** `value` without what is at `path` (a list of keys), the objects on the way copied, and left out when nothing else is in them */
const without = (value: unknown, path: readonly string[]): unknown => {
  const [key, ...rest] = path
  if (!value || typeof value !== 'object' || key === undefined || !(key in value)) return value
  const object = value as Record<string, unknown>
  if (rest.length === 0) return Object.fromEntries(Object.entries(object).filter(([k]) => k !== key))
  const inner = without(object[key], rest)
  return inner && typeof inner === 'object' && Object.keys(inner).length === 0 ? without(object, [key]) : { ...object, [key]: inner }
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

/**
 * What Centralu writes into Claude's stream itself, not the CLI: its MCP server's answer to the CLI's `initialize` (the instructions)
 * and `tools/list` (the tools), made from the tool definitions and instructions in this repository. `check` says whether such an
 * answer's words are what that code makes, so the replay compares them with the code, not with the recorded copy, which every
 * change to a tool would outdate. The rest of the answer (protocol version, capabilities, the envelope) and every other line are
 * compared with the recording.
 */
type OwnMethod = 'initialize' | 'tools/list'
export type OwnAnswers = { server: string; check(method: OwnMethod, result: Record<string, unknown>): string | null }

const mcpMessage = (line: Record<string, unknown>) => (line.type === 'control_request' && record(line.request).subtype === 'mcp_message' ? { server: record(line.request).server_name, method: record(record(line.request).message).method } : null)
/** An answer to the CLI's MCP request without the words Centralu wrote itself, for the rest of it to be compared */
const withoutOwnWords = (response: unknown) => {
  const body = record(record(response).response)
  const result = Object.fromEntries(Object.entries(record(record(body.mcp_response).result)).filter(([k]) => k !== 'instructions' && k !== 'tools'))
  return { ...record(response), response: { ...body, mcp_response: { ...record(body.mcp_response), result } } }
}

/** An `initialize` request without the system prompt it gives the CLI */
const withoutPrompt = (request: unknown) => Object.fromEntries(Object.entries(record(request)).filter(([k]) => k !== 'systemPrompt' && k !== 'appendSystemPrompt'))

/**
 * Claude Code's stream-json (what the SDK speaks to the CLI): a line matches by its `type`, and further by what it asks or
 * answers: a control request by its `subtype`, the answer to the CLI's request (an approval, a hook) by its request id and
 * its verdict, a user message by its content. The ids the SDK and the adapter make up for themselves (a request id, an
 * input's uuid) differ per run, so each is mapped to the recorded one and the CLI's later references to it are rewritten.
 * `cwd`: the folder the session runs in, which the recording's `<cwd>` stands for. `own`: see {@link OwnAnswers}. `hostAnswers`: the
 * recording was made through a real host, whose tools answered the CLI's calls to Centralu's server (`mcp_message`); the replay has
 * no host, so what those answers hold (the tools' list and descriptions, their words) is not compared, only that the adapter answers.
 * `noPrompt`: the recording was made before Centralu gave the agent its system prompt (#2633), so the prompt the `initialize`
 * request carries is not compared; the rest of the request is.
 */
export const streamJsonCodec = (cwd: string, opts: { own?: OwnAnswers; hostAnswers?: boolean; noPrompt?: boolean } = {}): FrameCodec => ({
  // Two inputs of the person are in the order they were sent; the lines around them are not
  unordered: (line) => line.type !== 'user',
  optionalAtEnd: (line) => line.type === 'control_request' && record(line.request).subtype === 'get_usage',
  probe: {
    is: (line) => line.type === 'control_request' && record(line.request).subtype === 'get_context_usage',
    answers: (line, asked) => line.type === 'control_response' && asked.has(String(record(line.response).request_id)),
    requestId: (line) => String(line.request_id),
    answer: (asked, recorded) => ({ ...recorded, response: { ...record(recorded.response), request_id: asked.request_id } }),
  },
  match(sent, want, ids) {
    if (sent.type !== want.type) return `the adapter sent ${describeLine(sent)} where the recording sends ${describeLine(want)}`
    if (want.type === 'control_request') {
      const prompted = opts.noPrompt && record(want.request).subtype === 'initialize' ? withoutPrompt : (r: unknown) => r
      const request = differs(`the ${describeLine(want)} request`, prompted(sent.request), prompted(inFolder(want.request, cwd)))
      if (request) return request
      if (typeof want.request_id === 'string' && typeof sent.request_id === 'string') ids.set(want.request_id, sent.request_id)
    } else if (want.type === 'control_response') {
      const asked = ids.get(`own ${String(record(want.response).request_id)}`)
      if (opts.hostAnswers && record(record(want.response).response).mcp_response !== undefined) {
        return record(record(sent.response).response).mcp_response === undefined ? `the adapter answered ${describeLine(sent)} where the recording answers a call to Centralu's server` : null
      }
      if (opts.own && (asked === 'initialize' || asked === 'tools/list')) {
        const problem = opts.own.check(asked, record(record(record(sent.response).response).mcp_response).result as Record<string, unknown>)
        if (problem) return `the adapter’s answer to ${asked}: ${problem}`
        const rest = differs('the adapter’s answer', withoutOwnWords(sent.response), withoutOwnWords(inFolder(want.response, cwd)))
        if (rest) return rest
      } else {
        const answer = differs('the adapter’s answer', sent.response, inFolder(want.response, cwd))
        if (answer) return answer
      }
    } else if (want.type === 'user') {
      const message = differs('the message', sent.message, want.message)
      if (message) return message
      if (typeof want.uuid === 'string' && typeof sent.uuid === 'string') ids.set(want.uuid, sent.uuid)
    }
    return null
  },
  rewrite(incoming, ids) {
    // The CLI asks Centralu's server for what Centralu writes itself: note it, for the answer to be told from the CLI's
    const asks = mcpMessage(incoming)
    if (opts.own && asks?.server === opts.own.server && (asks.method === 'initialize' || asks.method === 'tools/list')) ids.set(`own ${String(incoming.request_id)}`, asks.method)
    const swap = (v: unknown): unknown => {
      if (typeof v === 'string') return ids.get(v) ?? inFolder(v, cwd)
      if (Array.isArray(v)) return v.map(swap)
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]))
      return v
    }
    return swap(incoming) as Record<string, unknown>
  },
})

/** A recorded value as it reads in the folder the replay runs in: its `<cwd>` is that folder */
export function inFolder<T>(v: T, cwd: string): T {
  if (typeof v === 'string') return v.split('<cwd>').join(cwd) as T
  if (Array.isArray(v)) return v.map((x) => inFolder(x, cwd)) as T
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, inFolder(x, cwd)])) as T
  return v
}

/** What is wrong with the calls' order: a result before its call, a call announced twice, a call with no result or two */
export function callOrder(events: readonly NormalizedEvent[]): string[] {
  const wrong: string[] = []
  const called = new Set<string>()
  const results = new Map<string, number>()
  for (const e of events) {
    if (e.type === 'tool_call') {
      if (called.has(e.callId)) wrong.push(`${e.callId}: announced twice`)
      called.add(e.callId)
    }
    if (e.type !== 'tool_result') continue
    if (!called.has(e.callId)) wrong.push(`${e.callId}: a result before its call`)
    results.set(e.callId, (results.get(e.callId) ?? 0) + 1)
  }
  for (const id of called) if (results.get(id) !== 1) wrong.push(`${id}: ${results.get(id) ?? 0} results`)
  return wrong
}

/** The events of one type, typed */
export const of = <T extends NormalizedEvent['type']>(events: readonly NormalizedEvent[], type: T) => events.filter((e): e is Extract<NormalizedEvent, { type: T }> => e.type === type)

const describeLine = (m: Record<string, unknown>): string => {
  const subtype = record(m.request).subtype ?? m.subtype
  return typeof subtype === 'string' ? `${String(m.type)} ${subtype}` : String(m.type)
}

/** `onProblem`: told of each problem as it happens, for a host that no test is waiting on to read `state.problems` after */
export function replaySpawner(recording: Recording, codec: FrameCodec = jsonRpcCodec, onProblem?: (problem: string) => void): { spawn: (spec: AgentSpawnSpec) => AgentProcess; state: ReplayState; peers: ReplayPeer[] } {
  let cursor = 0
  const frames = recording.frames
  const peers: ReplayPeer[] = []
  const state = { problems: [] as string[], spawned: 0 }
  if (onProblem) {
    const push = state.problems.push.bind(state.problems)
    state.problems.push = (...found) => (found.forEach(onProblem), push(...found))
  }
  let fail!: (e: Error) => void
  const failed = new Promise<never>((_, reject) => (fail = reject))
  // A replay that ends well never reads it
  failed.catch(() => {})
  const probe = codec.probe
  const asked = new Set(probe ? frames.flatMap((f) => (f.dir === 'out' && f.msg && probe.is(f.msg) ? [probe.requestId(f.msg)] : [])) : [])
  const answer = probe ? frames.find((f) => f.dir === 'in' && f.msg && probe.answers(f.msg, asked))?.msg : undefined
  const take = (): Rec[] => {
    const end = frames.findIndex((f, i) => i >= cursor && f.dir === 'exit')
    const stop = end < 0 ? frames.length : end + 1
    const segment = frames.slice(cursor, stop)
    cursor = stop
    return probe ? segment.filter((f) => !f.msg || (f.dir === 'out' ? !probe.is(f.msg) : !probe.answers(f.msg, asked))) : segment
  }
  return {
    spawn: () => {
      state.spawned++
      const peer = new ReplayPeer(take(), state.problems, codec, answer, recording.name)
      peer.onProblem = (problem) => fail(new Error(problem))
      peers.push(peer)
      return peer
    },
    state: {
      get problems() {
        return state.problems
      },
      left: () => frames.length - cursor + peers.reduce((n, p) => n + p.left(), 0),
      get spawned() {
        return state.spawned
      },
      failed,
      waitingFor: () => peers.at(-1)?.waitingFor() ?? 'a process to start',
    },
    peers,
  }
}

export class ReplayPeer extends EventEmitter implements AgentProcess {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly pid = 4242
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  private i = 0
  /** The methods of the lines the adapter has sent, in order (an answer to the tool's request is `answer`): what a test asserts the adapter did */
  readonly sent: string[] = []
  /** The lines themselves, as the adapter wrote them */
  readonly lines: Record<string, unknown>[] = []
  /** Told of each mismatch as it happens (`ReplayState.failed`), so a test can fail with it instead of waiting out a stalled step */
  onProblem: ((problem: string) => void) | undefined
  private readonly ids = new Map<string, string | number>()
  private buffer = ''
  private ended = false

  constructor(
    private readonly frames: Rec[],
    private readonly problems: string[],
    private readonly codec: FrameCodec = jsonRpcCodec,
    /** A recorded answer to a probe, for the ones the adapter makes (`FrameCodec.probe`) */
    private readonly probeAnswer?: Record<string, unknown>,
    /** The recording's name, for a mismatch to give */
    private readonly recording = 'the recording',
  ) {
    super()
    this.stdin.on('data', (d: Buffer) => {
      this.buffer += String(d)
      let n
      while ((n = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, n)
        this.buffer = this.buffer.slice(n + 1)
        if (line.trim()) this.received(JSON.parse(line) as Record<string, unknown>)
      }
    })
    this.stdin.on('finish', () => this.finish(0, null))
    setImmediate(() => this.pump())
  }

  left(): number {
    const rest = this.frames.slice(this.i)
    return rest.every((f) => f.dir === 'out' && f.msg && this.codec.optionalAtEnd?.(f.msg)) ? 0 : rest.length
  }

  /** What the replay waits for next, for a failure message */
  waitingFor(): string {
    const next = this.frames[this.i]
    return next ? describeRec(next) : 'nothing more'
  }

  private received(msg: Record<string, unknown>): void {
    if (this.codec.probe?.is(msg)) {
      // A recording that holds no answer to one (the tool ended first) leaves the adapter's query unanswered, as the tool did
      const answer = this.probeAnswer ?? this.codec.probe.unrecorded
      if (answer) this.say(`${JSON.stringify(this.codec.probe.answer(msg, answer))}\n`)
      return
    }
    this.sent.push(typeof msg.method === 'string' ? msg.method : 'answer')
    this.lines.push(msg)
    const expected = this.frames[this.i]
    if (!expected || expected.dir !== 'out' || !expected.msg) {
      this.problem(`the adapter sent ${describe(msg)} where the recording has ${expected ? describeRec(expected) : 'nothing more'}`, expected)
      return
    }
    let problem = this.codec.match(msg, expected.msg, this.ids)
    // The run of lines recorded with nothing from the tool between them: the line may be any of them
    for (let j = this.i + 1; problem && this.codec.unordered?.(msg) && this.frames[j]?.dir === 'out' && this.frames[j]!.msg && this.codec.unordered(this.frames[j]!.msg!); j++) {
      if (this.codec.match(msg, this.frames[j]!.msg!, this.ids)) continue
      this.frames.splice(this.i, 0, ...this.frames.splice(j, 1))
      problem = null
    }
    if (problem) {
      this.problem(problem, expected)
      return
    }
    this.i++
    this.pump()
  }

  /** `at`: the recorded frame the adapter's line was to be */
  private problem(text: string, at?: Rec): void {
    const found = `${this.recording}${at?.line ? ` line ${at.line}` : ''}: ${text}`
    this.problems.push(found)
    this.onProblem?.(found)
  }

  /**
   * A line to the adapter. Never within the call that wrote the line it answers: a pipe delivers after the write returned, and a
   * client registers its wait for an answer after writing the request (Codex's does), so an answer in the same call is lost
   */
  private say(line: string): void {
    // The process may end between the call and the microtask (the host deleting a session): a line to a process that ended is lost, as to a real one
    queueMicrotask(() => {
      if (!this.stdout.writableEnded) this.stdout.write(line)
    })
  }

  private pump(): void {
    while (this.i < this.frames.length && !this.ended) {
      const f = this.frames[this.i]!
      if (f.dir === 'out') return
      this.i++
      if (f.dir === 'exit') {
        this.finish(f.code ?? null, (f.signal as NodeJS.Signals | null) ?? null)
        return
      }
      const msg = this.codec.rewrite(f.msg ?? {}, this.ids)
      this.say(`${JSON.stringify(msg)}\n`)
    }
  }

  private finish(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.ended) return
    this.ended = true
    // The recorded frames of this process that the adapter never reached are dropped with it
    if (this.frames[this.i]?.dir === 'exit') this.i++
    this.exitCode = code
    this.signalCode = signal
    queueMicrotask(() => this.stdout.end())
    setImmediate(() => this.emit('exit', code, signal))
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.killed = true
    this.finish(null, signal)
    return true
  }
}

const describe = (m: Record<string, unknown>) => (typeof m.method === 'string' ? `${m.method}` : typeof m.type === 'string' ? describeLine(m) : `an answer to ${String(m.id)}`)
const describeRec = (r: Rec) => (r.dir === 'exit' ? 'the process ending' : r.msg ? `${r.dir === 'in' ? 'incoming' : 'outgoing'} ${describe(r.msg)}` : r.dir)
