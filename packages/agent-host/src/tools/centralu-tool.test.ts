import { describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '@cc/protocol'
import { COMMANDS, runCentralu } from './centralu-tool.js'
import { AREAS } from './centralu/command.js'
import { ASSISTANT, contextFor, world, type GivenPorts } from './tools.test-helpers.js'
import type { HistoryRequest } from '../usage/index.js'
import type { ToolContext } from './context.js'
import { DAY_MS, HOUR_MS } from '../kernel/time-constants.js'

/*
 * The Assistant's commands (the `centralu` tool, docs/agent-host/tool-profiles.md "The centralu tool"): how they are
 * found and helped with, a wrong call answered with its usage, and the answers of the commands whose text is pinned here.
 * Which role is shown the tool is the role table's (roles.ts); the commands that raise cards have their own
 * `*-commands.test.ts` through a whole host (`testHost`).
 */

function fakeProposals() {
  return { proposals: { proposeMcpServer: vi.fn(() => ({ ok: true as const })), proposeSkill: vi.fn(() => ({ ok: true as const })) } }
}

const run = (given: GivenPorts, name: string, args: unknown = {}) => runCentralu(contextFor(ASSISTANT, world(), given, [], null), name, args)
/** usage_history over a fake usage history, and the days and grouping each call asked it for */
function usageHistory() {
  const asked: { days: number; by: string }[] = []
  const historyFor = vi.fn((p: HistoryRequest) => (asked.push({ days: (Date.parse(p.to) - Date.parse(p.from) - HOUR_MS) / DAY_MS, by: p.by }), { by: 'session' as const, readings: [], rows: [] }))
  return { asked, run: (args: unknown = {}) => runCentralu(contextFor(ASSISTANT, world(), { usage: { historyFor } }, [], null), 'usage_history', args) }
}

describe('find and help', () => {
  it('finds commands by any of a list of words, best first, with the call that runs the first', async () => {
    const r = await run({}, 'find', { words: ['link', 'home', 'computer', 'pc', 'machine', 'remote', 'ssh'] })
    expect(r.text).toMatch(/^\d+ commands match:\n- add_machine \{sshTarget, name\?, wslDistro\?\}: Links another computer/)
    expect(r.text).toContain('Next: centralu(action="add_machine", args={sshTarget: "…"}); its arguments: centralu(action="help", args={action: "add_machine"}).')
  })

  // #2791: what the sessions or mail tool does is pointed to first, by its action's name or tag, the commands still listed
  it.each([
    [['create_sub', 'session', 'subagent'], 'Another tool does this: sessions(action="create_sub", args={task: "…"}): a new session that works for you, in your project and under you in the sidebar; this is the subagent to start when asked for one.'],
    [['create', 'session'], 'Another tool does this: sessions(action="create", args={project: "…", task: "…"}): a new session at the top level of a project, on the machine that holds it.'],
    [['archive', 'session'], 'Another tool does this: sessions(action="archive", args={sessionId: "…"}): move a finished session to the archive'],
    [['Message'], 'Another tool does this: mail(action="send", args={to: "…", kind: "ask", text: "…"}): a new ask or note'],
    // Its required argument alone is refused ("give model, effort or both"), so the call shows effort too
    [['model'], 'Another tool does this: sessions(action="model", args={sessionId: "…", effort: "…"}): change a session\'s model or effort'],
  ])('points %j to the tool that does it, before the commands', async (words, line) => {
    const text = (await run({}, 'find', { words })).text
    expect(text.startsWith(line)).toBe(true)
  })

  it('keeps the areas when no command matches, after the other tool, and adds nothing for a word no action is named by', async () => {
    expect((await run({}, 'find', { words: 'spawn' })).text).toMatch(/^Another tool does this: sessions\(action="create_sub", args=\{task: "…"\}\): [^\n]+\nNo command matches "spawn"\. The areas: /)
    expect((await run({}, 'find', { words: ['link', 'machine'] })).text).not.toContain('Another tool')
    // "agent" names the agent_* commands; subagent and spawn lead to sessions create_sub
    expect((await run({}, 'find', { words: 'agent' })).text).not.toContain('Another tool')
  })

  it('answers a find that matches nothing with the areas', async () => {
    expect((await run({}, 'find', { words: 'zzz' })).text).toContain(`The areas: ${AREAS.join(', ')}.`)
  })

  it('answers a find with wrong arguments with its usage, as every action is answered (W1)', async () => {
    const r = await run({}, 'find', { words: 5 })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^Wrong arguments for centralu find\.\n\n## find\n/)
    expect(r.text).toContain('  - words (string | string[], required): text matched exactly as written; in a list, any item may match')
  })

  // owner 12-05 Q5: a string is matched whole, and all of them together hold at most 200 characters
  it('lists every command a find matches, however many (owner 12-05 Q5: no count cap)', async () => {
    const all = (await run({}, 'find', { words: '_' })).text
    const named = COMMANDS.filter((c) => c.name.includes('_'))
    expect(named.length).toBeGreaterThan(20)
    for (const c of named) expect(all).toContain(c.name)
  })

  it('matches a string whole, and refuses words longer than 200 characters in all with nothing searched', async () => {
    expect((await run({}, 'find', { words: 'link machine' })).text).toMatch(/^No command matches "link machine"\./)
    const long = await run({}, 'find', { words: ['x'.repeat(150), 'y'.repeat(51)] })
    expect(long).toMatchObject({ isError: true, text: 'Not found: words holds at most 200 characters in all.\nInstead: a shorter string.' })
  })

  it('lists every command under its area, one area with each line, and one command with its arguments and their types', async () => {
    const all = (await run({}, 'help')).text
    for (const c of COMMANDS) expect(all).toContain(c.name)
    const area = (await run({}, 'help', { area: 'machines' })).text
    expect(area).toContain('- remove_machine {machine}: Unlinks a machine')
    const one = (await run({}, 'help', { action: 'remove_machine' })).text
    expect(one).toMatch(/^## remove_machine\nUnlinks a machine/)
    expect(one).toContain('  - machine (string, required): The machine')
    expect(one).not.toContain('$schema')
  })

  // Design §4 ⑥: a call inside a text is written by call(); handoff_session takes no handle (sessions find shows the new session)
  it('writes the calls it names in help as calls, and has no handle to wait on', async () => {
    const one = (await run({}, 'help', { action: 'rename_session' })).text
    expect(one).toContain('as sessions(action="find") gives it')
    const handoff = (await run({}, 'help', { action: 'handoff_session' })).text
    expect(handoff).toContain('  - sessionId (string, required)')
    expect(handoff).not.toContain('waitFor')
  })

  it('answers a name that is no command with the commands like it, as an error, and runs nothing', async () => {
    const tools = fakeProposals()
    // The one closeness rule (design §3): the name as written, never split into parts
    const r = await run(tools, 'remove_mach')
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^No command "remove_mach"\. \d commands? match/)
    expect(r.text).toContain('- remove_machine {machine}')
  })
})

describe('a run', () => {
  it("answers wrong arguments with the command's schema and runs nothing", async () => {
    const tools = fakeProposals()
    const missing = await run(tools, 'propose_mcp_server', { name: 'pw' })
    expect(missing.isError).toBe(true)
    expect(missing.text).toMatch(/^Wrong arguments for centralu propose_mcp_server\.\n\n## propose_mcp_server\n/)
    expect(missing.text).toContain('  - command (string, required)')
    // A key the command does not take is wrong, not dropped: propose_mcp_server would otherwise propose a server with no arguments
    const extra = await run(tools, 'propose_mcp_server', { name: 'pw', command: 'npx', arguments: ['-y', '@playwright/mcp'] })
    expect(extra.isError).toBe(true)
    expect(extra.text).toMatch(/^Wrong arguments for centralu propose_mcp_server\.\n\n## propose_mcp_server\n/)
    expect(tools.proposals.proposeMcpServer).not.toHaveBeenCalled()
  })

  it('runs arguments sent as JSON text exactly as an object', async () => {
    const asText = fakeProposals()
    const asObject = fakeProposals()
    const args = { name: 'pw', command: 'npx', args: ['-y', '@playwright/mcp@latest'], why: 'browser' }
    const a = await run(asText, 'propose_mcp_server', JSON.stringify(args))
    const b = await run(asObject, 'propose_mcp_server', args)
    expect(a.isError).toBeFalsy()
    expect(a).toEqual(b)
    expect(asText.proposals.proposeMcpServer.mock.calls).toEqual([[{ name: 'pw', command: 'npx', args: ['-y', '@playwright/mcp@latest'], why: 'browser' }]])
    expect(asText.proposals.proposeMcpServer.mock.calls).toEqual(asObject.proposals.proposeMcpServer.mock.calls)
  })

  it('takes null and a blank for an optional field as left out, as a Codex model means it', async () => {
    const history = usageHistory()
    const r = await history.run({ days: null, by: '' })
    expect(r.isError).toBeFalsy()
    expect(history.asked).toEqual([{ days: 7, by: 'session' }])
  })
})

describe('update_centralu', () => {
  const settled = (status: Partial<UpdateStatus>) => async () => ({
    ok: true,
    status: { current: '0.1.0', latest: '0.1.0', newer: false, auto: true, autoApply: false, phase: 'idle' as const, error: null, checkedAt: null, ...status },
  })
  const update = (u: (action: 'check' | 'install' | 'apply') => Promise<Awaited<ReturnType<ToolContext['updates']['updateCentraluAsked']>>>, action: string) =>
    runCentralu(contextFor(ASSISTANT, world(), { updates: { updateCentraluAsked: (_caller, a) => u(a) } }, [], null), 'update_centralu', { action })
  const applies = 'The person applies the installed build from Centralu, or centralu(action="update_centralu", args={action: "apply"}) does; their automatic-update setting was not changed.'

  it('checks and installs through the shared update method, and has no action that changes a setting', async () => {
    const asked: string[] = []
    const u = async (action: 'check' | 'install' | 'apply') => (asked.push(action), { ok: true, status: { current: '0.1.0', latest: '0.1.1', newer: true, auto: true, autoApply: false, phase: action === 'check' ? ('idle' as const) : ('updating' as const), error: null, checkedAt: null } })
    expect((await update(u, 'check')).text).toBe('Centralu 0.1.1 is available.')
    expect((await update(u, 'install')).text).toBe(`Installing Centralu 0.1.1. ${applies}`)
    expect((await update(u, 'auto')).isError).toBe(true)
    expect(asked).toEqual(['check', 'install'])
  })

  it('answers a settled install as a result, not a failure (#645), and a failed one with how to try again (#2279, #2282)', async () => {
    expect(await update(settled({}), 'install')).toEqual({ text: 'Centralu is up to date.' })
    expect(await update(settled({ latest: null, error: 'Could not reach the registry' }), 'install')).toEqual({ text: 'Could not reach the registry' })
    expect((await update(settled({ latest: '0.1.1', newer: true, phase: 'restart_required' }), 'install')).text).toBe(`Centralu 0.1.1 is installed. ${applies}`)
    const failed = settled({ latest: '0.1.1', newer: true, phase: 'failed', error: 'npm did not serve 0.1.1 within 10 minutes.' })
    for (const action of ['check', 'install']) {
      expect((await update(failed, action)).text, action).toBe('Centralu update failed: npm did not serve 0.1.1 within 10 minutes. centralu(action="update_centralu", args={action: "install"}) tries again.')
    }
  })

  it('says a check during the install is installing, and one waiting for a restart does not offer it again (#2279, #2130)', async () => {
    for (const phase of ['updating', 'waiting_for_npm'] as const) {
      expect((await update(settled({ latest: '0.1.1', newer: true, phase }), 'check')).text, phase).toBe(`Installing Centralu 0.1.1. ${applies}`)
    }
    expect((await update(settled({ latest: '0.1.1', newer: true, phase: 'restart_required' }), 'check')).text).toBe(`Centralu 0.1.1 is installed and waits for a restart. ${applies}`)
  })

  it('apply (#665): says a relaunch started and that agents keep going, or passes on why not', async () => {
    const asked: string[] = []
    const started = async (action: 'check' | 'install' | 'apply') => (asked.push(action), { ok: true, relaunched: { version: '0.1.1' } })
    const out = await update(started, 'apply')
    expect(asked).toEqual(['apply'])
    expect(out.isError).toBeUndefined()
    expect(out.text).toContain('relaunching into 0.1.1')
    expect(out.text).toContain('keep going')
    const no = await update(async () => ({ ok: false, error: 'No update is installed to apply.' }), 'apply')
    expect(no).toEqual({ isError: true, text: 'Centralu update was not applied: No update is installed to apply.' })
  })
})

describe('usage_history (docs/agent-host/usage.md "Usage over time")', () => {
  it('asks the host for the last days by what was asked, within 1 to 90 days, and answers in words', async () => {
    const history = usageHistory()
    expect((await history.run({})).text).toContain('Usage over the last 7 days on this computer, by session')
    await history.run({ days: 30, by: 'model' })
    await history.run({ days: 500 })
    // An unknown grouping does not match the command's schema and never reaches the host
    expect((await history.run({ by: 'nonsense' })).isError).toBe(true)
    await history.run({ days: -3 })
    expect(history.asked).toEqual([
      { days: 7, by: 'session' },
      { days: 30, by: 'model' },
      { days: 90, by: 'session' },
      { days: 1, by: 'session' },
    ])
  })
})
