import { describe, expect, it } from 'vitest'
import { runTool } from './runner.js'
import { PARENT, contextFor, world } from './tools.test-helpers.js'
import type { AppsPort } from '../sessions/port.js'
import type { NotAttachable } from '../apps/port.js'

/** app check's refusals (design §13 W24): only an app the caller cannot edit is pointed to a session of its project */

const check = (answer: Awaited<ReturnType<AppsPort['check']>>) =>
  runTool(contextFor(PARENT, world(), { apps: { check: async () => answer } }), 'app', { action: 'check', args: { app: 'notes' } })

describe('app check', () => {
  it('points an app the caller cannot edit to a session of its project', async () => {
    const r = await check({ ok: false, text: '"notes" is not in your folder and you did not make it. You can check only apps you can edit.', notEditable: true })
    expect(r).toEqual({ isError: true, text: 'Not restarted: "notes" is not in your folder and you did not make it. You can check only apps you can edit.\nInstead: ask a session in its project.' })
  })

  it('reports the problems of a restarted app and the step after them, as W24 writes it', async () => {
    const findings = [
      { level: 'problem' as const, where: 'tool add__note', message: '"__" is not allowed in a tool name' },
      { level: 'problem' as const, where: 'screen ui://home', message: 'did not load: timed out' },
    ]
    expect(await check({ ok: true, checked: { app: 'notes', restarted: true, findings, notes: [] } })).toEqual({
      text:
        'Restarted "notes" from the current files. 2 problems:\n- tool add__note: "__" is not allowed in a tool name\n- screen ui://home: did not load: timed out\n' +
        'Next: fix them (app(action="guide") has the rules an app follows) and call app(action="check") again; when it reports none, tell the person in one line what changed.',
    })
  })

  it('says only why for any other failure', async () => {
    expect(await check({ ok: false, text: 'no app is in your folder and you are building none.' })).toEqual({ isError: true, text: 'Not restarted: no app is in your folder and you are building none.' })
  })
})

/** An unknown name runs nothing and shows the apps named like it, as an unknown project or session does (design §3, W24) */
describe('an app named by a name no app has', () => {
  it('runs nothing and lists the apps named like it', async () => {
    const apps = {
      live: () => ({ ready: async () => {}, current: () => [{ name: 'project-board', server: 's1' }], tools: async () => [], call: async () => ({ content: [] }) }),
      find: async () => ({ ok: true, apps: [{ ref: 'board-notes', name: 'Board notes', project: null, description: '', tools: null }] }),
      reach: async () => ({ ok: false as const, unknown: true as const }),
    }
    const r = await runTool(contextFor(PARENT, world(), { apps }), 'app', { action: 'call', args: { app: 'board', tool: 'help' } })
    expect(r).toEqual({ isError: true, text: 'Not called: no app is named "board". Apps with similar names:\n- project-board\n- board-notes\nInstead: app(action="find") lists them.' })
  })
})

/** A call past its bound (sessions/long-calls.test.ts): the app tool words the run id the hub handed back */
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
    const r = await runTool({ ...contextFor(PARENT, world(), { apps }), waitMs: 240_000 }, 'app', { action: 'call', args: { app: 'notes', tool: 'hold' } })
    expect(r.text).toContain('This call is still running (past 240 s). Run id: run_1\n')
    expect(r.text).toContain('Do not call it again: app(action="call", args={app: "notes", tool: "run_status", input: {"run_id":"run_1"}}) gives its result.')
    expect(r.structuredContent).toEqual({ runId: 'run_1', status: 'running' })
  })
})

/** Why an app cannot be attached, as the app tool words what the sessions module found */
describe('an app the caller cannot attach', () => {
  const callWith = (notAttachable: NotAttachable) => {
    const apps = {
      live: () => ({ ready: async () => {}, current: () => [], tools: async () => [], call: async () => ({ content: [] }) }),
      reach: async () => ({ ok: false as const, notAttachable }),
    }
    return runTool(contextFor(PARENT, world(), { apps }), 'app', { action: 'call', args: { app: notAttachable.ref, tool: 'help' } })
  }

  it("points an Assistant at mail for a project's inner app", async () => {
    expect(await callWith({ ref: 'Beta/board', why: 'insideProject' })).toEqual({
      isError: true,
      text: 'Not called: Beta/board is an app inside its project, which only that project\'s sessions use: mail the work to one of them, mail(action="send", args={to: "…", text: "…"}).',
    })
  })

  it('names the status and the first line of the error of an app that cannot run', async () => {
    expect((await callWith({ ref: 'Beta/board', why: 'cannotRun', status: 'error', error: 'boom' })).text).toBe('Not called: Beta/board cannot run now (error: boom).')
  })
})
