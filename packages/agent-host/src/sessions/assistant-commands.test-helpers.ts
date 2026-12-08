import { beforeEach, expect, it, vi } from 'vitest'
import { realOs } from '../os/real.js'
import { eventually } from '../../../../tooling/test-timing.js'
import type { SessionManager } from './manager.js'
import { COMMAND_NAMES } from '../tools/centralu-tool.js'
import { ROLES } from '../tools/roles.js'

/**
 * The calls the `*-commands.test.ts` files share: the Assistant runs a command through its `centralu` tool, the card it
 * raises (the one whose `about` is given) stands in its session until the person answers
 */
export function commandRig<C extends string>(mgr: () => SessionManager, about: string) {
  /** The card standing in a session, if one is */
  function card(sessionId: string) {
    const pending = mgr().table.listSessions().find((s) => s.id === sessionId)?.pendingApproval
    const d = pending?.detail
    return d?.kind === 'other' && d.about === about ? { requestId: pending!.requestId, text: d.raw } : undefined
  }

  function run(orcId: string, command: C, args: Record<string, unknown> = {}) {
    return mgr().assistantSlot.runCentraluTool(orcId, 'centralu', { action: command, args })
  }

  /** Runs a command whose card the person answers with `decision`; the card's question, and the outcome as the notice says it */
  async function answered(orcId: string, command: C, args: Record<string, unknown>, decision: 'allow' | 'deny' | 'always', whileStanding?: () => Promise<void>) {
    const call = centraluOutcome(mgr(), orcId, { action: command, args })
    await eventually(() => !!card(orcId))
    const question = card(orcId)!.text
    noted?.(`? card: ${question}`)
    await whileStanding?.()
    mgr().inputs.respondApproval(orcId, card(orcId)!.requestId, decision)
    return { question, r: await call }
  }

  return { card, run, answered }
}

/**
 * A centralu command as its caller ends up hearing it: its answer, or, when it raised a card, the outcome Centralu's
 * notice tells once the person answers (the call itself answers at once that it asked)
 */
export async function centraluOutcome(mgr: SessionManager, sessionId: string, input: { action: string; args?: Record<string, unknown> }) {
  const notice = vi.spyOn(mgr.mail.view, 'notice')
  try {
    const first = await mgr.assistantSlot.runCentraluTool(sessionId, 'centralu', input)
    if (!first.text.startsWith('Asked the person ')) return first
    // Every command that raises a card says in its own words what the card asks (design §13 W24), never the command's name
    expect(first.text).toMatch(/^Asked the person to .+ \(a card in their window\)\. You are told when they answer; end your turn\.$/)
    expect(first.text).not.toContain(`to allow ${input.action}`)
    const told = () => {
      for (const [id, t] of notice.mock.calls) {
        const end = id === sessionId && /^centralu\(action="([^"]+)"\) (ended|failed) after the person's card: /.exec(t)
        if (end && end[1] === input.action) return { text: t.slice(end[0].length), isError: end[2] === 'failed' }
      }
      return undefined
    }
    await eventually(() => told() !== undefined)
    return told()!
  } finally {
    notice.mockRestore()
  }
}

/** These are commands of the `centralu` tool, which only the Assistant's role is shown */
export function expectOnlyAssistantRuns(commands: readonly string[]) {
  for (const name of commands) expect(COMMAND_NAMES).toContain(name)
  expect(ROLES.assistant.tools.centralu).toBe('all')
  expect(ROLES.session.tools.centralu).toBeUndefined()
}

/** The line the running test's answers go to, while `answersGolden` records them */
let noted: ((line: string) => void) | null = null

/**
 * B16: what the Assistant's centralu commands answer, recorded test by test and held to a golden file beside the test file,
 * so a change in how a command reaches its module shows every word it changes. Each call through the bridge with its
 * answer, each outcome Centralu's notice tells after a card, and each card's question the rig answers. Call it last in
 * the file, with the manager its root `beforeEach` builds: its check is the file's last test. A second manager a test
 * builds itself is not recorded. Ids by first appearance in their test, the temp and home folders as placeholders,
 * every `\\` as `/`, so the file reads the same on every OS.
 */
export function answersGolden(mgr: () => SessionManager, golden: string): void {
  const tests = new Map<string, string[]>()
  beforeEach(() => {
    const lines: string[] = []
    tests.set(expect.getState().currentTestName ?? '', lines)
    const show = shower()
    noted = (line) => lines.push(show(line))
    const m = mgr()
    const run = m.assistantSlot.runCentraluTool.bind(m.assistantSlot)
    m.assistantSlot.runCentraluTool = async (sessionId, name, args) => {
      const r = await run(sessionId, name, args)
      noted?.(`> ${name} ${JSON.stringify(args)}`)
      noted?.(`${r.isError ? '<!' : '<'} ${r.text}`)
      return r
    }
    const notice = m.mail.view.notice.bind(m.mail.view)
    m.mail.view.notice = (sessionId, text) => {
      if (text.startsWith('centralu(')) noted?.(`! notice: ${text}`)
      notice(sessionId, text)
    }
  })
  it('answers as the golden file holds them (B16)', async () => {
    noted = null
    const all = [...tests].filter(([name]) => !name.endsWith('(B16)')).flatMap(([name, lines]) => [`## ${name}`, ...lines, ''])
    await expect(all.join('\n')).toMatchFileSnapshot(golden)
  })
}

/**
 * A text as the golden file holds it: per test, ids by first appearance (a short id as its full one, a mail's ULID too; any run
 * of eight or more hex digits is an id), and folders, dates, ports, pids and sizes as placeholders
 */
function shower(): (text: string) => string {
  const ids = new Map<string, string>()
  const idOf = (id: string) => {
    const key = id.toLowerCase()
    if (!ids.has(key)) {
      const label = id.length === 8 ? `s${ids.size + 1}` : `id${ids.size + 1}`
      ids.set(key, label)
      if (id.length > 8 && !ids.has(key.slice(0, 8))) ids.set(key.slice(0, 8), label)
    }
    return ids.get(key)!
  }
  const { env, files, paths } = realOs()
  const repo = paths.path.resolve(import.meta.dirname, '../../../..')
  const folders = [...[...new Set([files.realpathSync(env.temp), env.temp])].map((f) => [f, '<tmp>'] as const), [repo, '<repo>'] as const, [env.home, '<home>'] as const]
  return (text) => {
    let t = text
    for (const [f, label] of folders) t = t.split(JSON.stringify(f).slice(1, -1)).join(label).split(f).join(label)
    // A temporary folder's random end, in every folder of a path under it
    t = t.replace(/<tmp>[^\s"'`]*/g, (path) => path.replace(/-[A-Za-z0-9]{6}(?=[\\/.]|$)/g, '-XXXXXX'))
    // A temporary folder named as a project: the test's own (`cc-…`) or the run's (tooling/vitest-tmp-root.ts, vitest-data-dir.ts)
    t = t.replace(/\b((?:cc|cr|ct)-(?:[a-z]+-)?)[A-Za-z0-9]{6}\b/g, '$1XXXXXX')
    // What git says of a clone it could not make: its own words, timed, and worded by the git of each OS
    t = t.replace(/(git clone failed: )[^\n]*/g, '$1<git>')
    // What differs by machine: git's default branch, and a file's size where Windows checks out CRLF
    t = t.replace(/the branch "(?:main|master)"/g, 'the branch "<default>"').replace(/\b\d+ bytes\b/g, '<n> bytes')
    t = t.replace(/\b\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z?)?/g, '<date>')
    t = t.replace(/\b(127\.0\.0\.1|localhost):\d+/g, '$1:<port>').replace(/\bpid \d+/g, 'pid <pid>')
    t = t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, idOf)
    t = t.replace(/(?<![0-9A-Za-z])[0-9A-HJKMNP-TV-Z]{26}(?![0-9A-Za-z])/g, idOf)
    t = t.replace(/(?<![0-9a-z])[0-9a-f]{8,}(?![0-9a-z])/gi, idOf)
    return t.replaceAll('\\\\', '/').replaceAll('\\', '/')
  }
}
