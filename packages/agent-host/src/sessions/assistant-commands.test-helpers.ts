import { beforeEach, expect, it, vi, type RunnerTestFile, type RunnerTestSuite } from 'vitest'
import { realOs } from '../os/real.js'
import { eventually } from '../../../../tooling/test-timing.js'
import type { TestHost } from '../test-host.js'
import { COMMAND_NAMES } from '../tools/centralu-tool.js'
import { ROLES } from '../tools/roles.js'

export function commandRig<C extends string>(mgr: () => TestHost, about: string) {
  function card(sessionId: string) {
    const pending = mgr().table.listSessions().find((s) => s.id === sessionId)?.pendingApproval
    const d = pending?.detail
    return d?.kind === 'other' && d.about === about ? { requestId: pending!.requestId, text: d.raw } : undefined
  }

  function run(orcId: string, command: C, args: Record<string, unknown> = {}) {
    return mgr().assistantSlot.runCentraluTool(orcId, 'centralu', { action: command, args })
  }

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

export async function centraluOutcome(mgr: TestHost, sessionId: string, input: { action: string; args?: Record<string, unknown> }) {
  const notice = vi.spyOn(mgr.mail.view, 'notice')
  try {
    const first = await mgr.assistantSlot.runCentraluTool(sessionId, 'centralu', input)
    if (!first.text.startsWith('Asked the person ')) return first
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

export function expectOnlyAssistantRuns(commands: readonly string[]) {
  for (const name of commands) expect(COMMAND_NAMES).toContain(name)
  expect(ROLES.assistant.tools.centralu).toBe('all')
  expect(ROLES.session.tools.centralu).toBeUndefined()
}

let noted: ((line: string) => void) | null = null

export function answersGolden(mgr: () => TestHost, golden: string): void {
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
    m.mail.view.notice = (sessionId, text, dedupeKey) => {
      if (text.startsWith('centralu(')) noted?.(`! notice: ${text}`)
      return notice(sessionId, text, dedupeKey)
    }
  })
  it('answers as the golden file holds them (B16)', async ({ task }) => {
    noted = null
    const left = testsLeftOut(task.file)
    if (left.length > 0) throw new Error(`${golden} holds every test of this file, and this run left out ${left.join(', ')}: run the whole file, with -u to rewrite it`)
    const all = [...tests].filter(([name]) => !name.endsWith('(B16)')).flatMap(([name, lines]) => [`## ${name}`, ...lines, ''])
    await expect(all.join('\n')).toMatchFileSnapshot(golden)
  })
}

function testsLeftOut(suite: RunnerTestFile | RunnerTestSuite): string[] {
  return suite.tasks.flatMap((t) => (t.type === 'suite' ? testsLeftOut(t) : t.mode === 'run' ? [] : [`"${t.name}"`]))
}

export function shower(): (text: string) => string {
  const ids = new Map<string, string>()
  let named = 0
  const idOf = (id: string) => {
    const key = id.toLowerCase()
    if (!ids.has(key)) {
      const label = `${id.length === 8 ? 's' : 'id'}${++named}`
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
    t = t.replace(/<tmp>[^\s"'`]*/g, (path) => path.replace(/-[A-Za-z0-9]{6}(?=[\\/.]|$)/g, '-XXXXXX'))
    t = t.replace(/\b((?:cc|cr|ct)-(?:[a-z]+-)?)[A-Za-z0-9]{6}\b/g, '$1XXXXXX')
    t = t.replace(/the branch "(?:main|master)"/g, 'the branch "<default>"').replace(/\b\d+ bytes\b/g, '<n> bytes')
    t = t.replace(/\b\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z?)?/g, '<date>')
    t = t.replace(/\b(127\.0\.0\.1|localhost):\d+/g, '$1:<port>').replace(/\bpid \d+/g, 'pid <pid>')
    t = t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, idOf)
    t = t.replace(/(?<![0-9A-Za-z])[0-9A-HJKMNP-TV-Z]{26}(?![0-9A-Za-z])/g, idOf)
    t = t.replace(/(?<![0-9a-z])[0-9a-f]{8,}(?![0-9a-z])/gi, idOf)
    return t.replaceAll('\\\\', '/').replaceAll('\\', '/')
  }
}
