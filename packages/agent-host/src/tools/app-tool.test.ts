import { describe, expect, it } from 'vitest'
import { appToolsText } from './app-tool.js'
import { runTool } from './runner.js'
import { PARENT, contextFor, world } from './tools.test-helpers.js'
import type { AppsPort } from '../sessions/port.js'
import type { NotAttachable } from '../miniapps/port.js'
import type { Schedule } from '@cc/protocol'
import type { PlannedCall } from '../adapters/contract.js'
import type { MailPort, ScheduleWanted } from '../mail/port.js'

const check = (answer: Awaited<ReturnType<AppsPort['check']>>) =>
  runTool(contextFor(PARENT, world(), { apps: { check: async () => answer } }), 'miniapp', { action: 'check', args: { miniapp: 'notes' } })

describe('miniapp check', () => {
  it('points an app the caller cannot edit to a session of its project', async () => {
    const r = await check({ ok: false, text: '"notes" is not in your folder and you did not make it. You can check only Centralu mini apps you can edit.', notEditable: true })
    expect(r).toEqual({ isError: true, text: 'Not restarted: "notes" is not in your folder and you did not make it. You can check only Centralu mini apps you can edit.\nInstead: ask a session in its project.' })
  })

  it('reports the problems of a restarted app and the step after them', async () => {
    const findings = [
      { level: 'problem' as const, where: 'tool add__note', message: '"__" is not allowed in a tool name' },
      { level: 'problem' as const, where: 'screen ui://home', message: 'did not load: timed out' },
    ]
    expect(await check({ ok: true, checked: { app: 'notes', restarted: true, findings, notes: [] } })).toEqual({
      text:
        'Restarted "notes" from the current files. 2 problems:\n- tool add__note: "__" is not allowed in a tool name\n- screen ui://home: did not load: timed out\n' +
        'Next: fix them (miniapp(action="guide") has the rules a Centralu mini app follows) and call miniapp(action="check") again; when it reports none, tell the person in one line what changed.',
    })
  })

  it('says only why for any other failure', async () => {
    expect(await check({ ok: false, text: 'no mini app is in your folder and you are building none.' })).toEqual({ isError: true, text: 'Not restarted: no mini app is in your folder and you are building none.' })
  })
})

describe('an app named by a name no app has', () => {
  it('runs nothing and lists the apps named like it', async () => {
    const apps = {
      live: () => ({ ready: async () => {}, current: () => [{ name: 'project-board', server: 's1' }], tools: async () => [], call: async () => ({ content: [] }) }),
      find: async () => ({ ok: true, apps: [{ ref: 'board-notes', name: 'Board notes', project: null, description: '', tools: null }] }),
      reach: async () => ({ ok: false as const, unknown: true as const }),
    }
    const r = await runTool(contextFor(PARENT, world(), { apps }), 'miniapp', { action: 'call', args: { miniapp: 'board', tool: 'help' } })
    expect(r).toEqual({ isError: true, text: 'Not called: no Centralu mini app is named "board". Centralu mini apps with similar names:\n- project-board\n- board-notes\nInstead: miniapp(action="find") lists them.' })
  })
})

describe('a call still running past its bound', () => {
  it('gives the run id and the run_status call, in the one call shape', async () => {
    const apps = {
      live: () => ({
        ready: async () => {},
        current: () => [{ name: 'notes', server: 'app-notes' }],
        tools: async () => [],
        call: async () => ({ content: [], isError: false, structuredContent: { runId: 'run_1', status: 'running' } }),
      }),
    }
    const r = await runTool({ ...contextFor(PARENT, world(), { apps }), waitMs: 240_000 }, 'miniapp', { action: 'call', args: { miniapp: 'notes', tool: 'hold' } })
    expect(r.text).toContain('This call is still running (past 240 s). Run id: run_1\n')
    expect(r.text).toContain('Do not call it again: miniapp(action="call", args={miniapp: "notes", tool: "run_status", input: {"run_id":"run_1"}}) gives its result.')
    expect(r.structuredContent).toEqual({ runId: 'run_1', status: 'running' })
  })
})

describe('a call at a set time', () => {
  const scheduled = async (planned: PlannedCall, args: Record<string, unknown> = { every: '*/10 * * * *' }) => {
    const wanted: unknown[] = []
    const add = (caller: string, w: ScheduleWanted): Schedule => {
      wanted.push([caller, w])
      const party = { sessionId: null, projectId: 'p1' }
      return { id: 's_1', text: w.text, to: { ...party, kind: 'miniapp', name: 'Board', appId: 'board', tool: 'look' }, by: { ...party, kind: 'session', sessionId: caller, name: 'parent' }, every: w.every, words: 'Every 10 minutes', zone: 'UTC', next: 0, paused: false, runs: [], can: [], machine: null }
    }
    const mail = { view: () => ({}), schedules: { add, list: () => [], remove: () => undefined } } as unknown as MailPort
    const live = { current: () => [{ name: 'board', server: 'app-board', title: 'Board' }], tools: async () => [], planned: async () => planned, call: async () => Promise.reject(new Error('called now')) }
    const r = await runTool(contextFor(PARENT, world(), { mail, apps: { live: () => live } }), 'miniapp', { action: 'call', args: { miniapp: 'board', tool: 'look', input: { tellMe: true }, ...args } })
    return { r, wanted }
  }
  const ref = { projectId: 'p1', appId: 'board' }

  it('calls nothing now, keeps the tool and what it is given, and says how to end it', async () => {
    const { r, wanted } = await scheduled({ ref, title: 'Look\nround', elsewhere: false })
    expect(wanted).toEqual([[PARENT, { to: { miniapp: ref, name: 'Board', tool: 'look', input: { tellMe: true } }, text: 'Board: Look round', needsReply: false, at: undefined, every: '*/10 * * * *' }]])
    expect(r.text).toMatch(/^Scheduled s_1 to the tool "look" of "Board": Every 10 minutes, next .* \(UTC\)\. It ends when this session is archived\. To end it: mail\(action="handled", args=\{mailId: "s_1"\}\)\.$/)
  })

  it.each<[string, PlannedCall, string]>([
    ['a tool or arguments the mini app does not take', { refused: 'board has no tool "look".' }, 'Not scheduled: board has no tool "look".'],
    ['a mini app on another computer', { ref, title: 'Look', elsewhere: true }, 'Not scheduled: board is on another computer, and a schedule runs on the computer of its project.\nInstead: ask a session there to schedule it.'],
  ])('refuses %s', async (_, planned, text) => {
    expect(await scheduled(planned)).toEqual({ r: { isError: true, text }, wanted: [] })
  })
})

it('says why a mini app that lists no tools lists none (#3630)', async () => {
  const live = { current: () => [{ name: 'board', server: 'app-board' }], tools: () => Promise.reject(new Error('board did not list its tools: it is broken.')) }
  const r = await runTool(contextFor(PARENT, world(), { apps: { live: () => live } }), 'miniapp', { action: 'find', args: { miniapp: 'board' } })
  expect(r).toEqual({ isError: true, text: 'Not found: board did not list its tools: it is broken.' })
})

describe('an app the caller cannot attach', () => {
  const callWith = (notAttachable: NotAttachable) => {
    const apps = {
      live: () => ({ ready: async () => {}, current: () => [], tools: async () => [], call: async () => ({ content: [] }) }),
      reach: async () => ({ ok: false as const, notAttachable }),
    }
    return runTool(contextFor(PARENT, world(), { apps }), 'miniapp', { action: 'call', args: { miniapp: notAttachable.ref, tool: 'help' } })
  }

  it("points an Assistant at mail for a project's inner app", async () => {
    expect(await callWith({ ref: 'Beta/board', why: 'insideProject' })).toEqual({
      isError: true,
      text: 'Not called: Beta/board is a mini app inside its project, which only that project\'s sessions use: mail the work to one of them, mail(action="send", args={to: "…", kind: "ask", text: "…"}).',
    })
  })

  it('names the status and the first line of the error of an app that cannot run', async () => {
    expect((await callWith({ ref: 'Beta/board', why: 'cannotRun', status: 'error', error: 'boom' })).text).toBe('Not called: Beta/board cannot run now (error: "boom").')
  })
})

describe("an app's tools as app find lists them", () => {
  it('writes each tool with its arguments, the optional ones marked, and the first line of its description', () => {
    const tools = [
      { name: 'help', description: 'which tool for which task', inputSchema: { type: 'object' as const } },
      { name: 'ci_status', description: 'checks of a pull request or main\nMore lines.', inputSchema: { type: 'object' as const, properties: { pr: { type: 'number' } } } },
      { name: 'queue_merge', description: 'queue a pull request to merge', inputSchema: { type: 'object' as const, properties: { pr: { type: 'number' } }, required: ['pr'] } },
    ]
    expect(appToolsText('project-board', tools)).toBe(
      ['- help: which tool for which task', '- ci_status {pr?}: checks of a pull request or main', '- queue_merge {pr}: queue a pull request to merge'].join('\n'),
    )
  })
})
