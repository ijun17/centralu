import { describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '@cc/protocol'
import { COMMAND_NAMES, COMMANDS, runCentralu } from './centralu-tool.js'
import { AREAS } from './centralu/command.js'
import { ASSISTANT, contextFor, world, type GivenPorts } from './tools.test-helpers.js'
import type { HistoryRequest } from '../usage/index.js'
import type { ToolContext } from './context.js'
import { DAY_MS, HOUR_MS } from '../kernel/time-constants.js'

function fakeProposals() {
  return { proposals: { proposeMcpServer: vi.fn(() => ({ ok: true as const })), proposeSkill: vi.fn(() => ({ ok: true as const })) } }
}

const run = (given: GivenPorts, name: string, args: unknown = {}) => runCentralu(contextFor(ASSISTANT, world(), given, [], null), name, args)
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

  it.each([
    ['list_app_versions', 'list_miniapp_versions'],
    ['restart_app', 'restart_miniapp'],
    ['app_usage', 'miniapp_usage'],
  ])('takes the old name %s with its argument `app` as %s, and lists only the new one', async (old, now) => {
    const asked: unknown[][] = []
    const answer = async (...a: unknown[]) => (asked.push(a), { ok: true, text: 'done' })
    const given = { appUpkeep: { versions: answer, restart: answer, usage: answer } }
    const byOldName = await run(given, old, { app: 'notes' })
    expect(byOldName).toEqual({ text: 'done' })
    expect(byOldName).toEqual(await run(given, now, { miniapp: 'notes' }))
    expect(byOldName).toEqual(await run(given, now, { app: 'notes' }))
    expect(asked[0]).toContain('notes')
    expect(asked).toEqual([asked[0], asked[0], asked[0]])
    expect((await run({}, 'help', { action: old })).text).toBe((await run({}, 'help', { action: now })).text)
    expect(COMMAND_NAMES).toContain(now)
    expect(COMMAND_NAMES).not.toContain(old)
  })

  it.each(['report', 'reports', 'document', 'publish', 'artifact', 'html', 'chart'])('finds list_reports first by %j, which once found only check_miniapp (#2948)', async (word) => {
    expect((await run({}, 'find', { words: [word] })).text).toMatch(/^\d+ commands? match(es)?:\n- list_reports: Lists the HTML reports here and on linked machines: title, file and date\./)
  })

  it.each(['sidebar', 'layout', 'appearance', 'look'])('finds both preferences commands by %j, a word only their arguments have (#3197)', async (word) => {
    const { text } = await run({}, 'find', { words: [word] })
    expect(text).toContain('\n- get_preferences')
    expect(text).toContain('\n- set_preferences')
  })

  it.each([
    [['create_sub', 'session', 'subagent'], 'Another tool does this: sessions(action="create_sub", args={task: "…"}): a new session that works for you, in your project and under you in the sidebar; this is the subagent to start when asked for one.'],
    [['create', 'session'], 'Another tool does this: sessions(action="create", args={project: "…", task: "…"}): a new session in any project.'],
    [['archive', 'session'], 'Another tool does this: sessions(action="archive", args={sessionId: "…"}): archive a finished session.'],
    [['Message'], 'Another tool does this: mail(action="send", args={to: "…", kind: "ask", text: "…"}): an ask or note, now or at a set time'],
    [['model'], 'Another tool does this: sessions(action="model", args={sessionId: "…", effort: "…"}): change a session\'s model or effort'],
  ])('points %j to the tool that does it, before the commands', async (words, line) => {
    const text = (await run({}, 'find', { words })).text
    expect(text.startsWith(line)).toBe(true)
  })

  it('keeps the areas when no command matches, after the other tool, and adds nothing for a word no action is named by', async () => {
    expect((await run({}, 'find', { words: 'spawn' })).text).toMatch(/^Another tool does this: sessions\(action="create_sub", args=\{task: "…"\}\): [^\n]+\nNo command matches "spawn"\. The areas: /)
    expect((await run({}, 'find', { words: ['link', 'machine'] })).text).not.toContain('Another tool')
    expect((await run({}, 'find', { words: 'agent' })).text).not.toContain('Another tool')
  })

  it('answers a find that matches nothing with the areas', async () => {
    expect((await run({}, 'find', { words: 'zzz' })).text).toContain(`The areas: ${AREAS.join(', ')}.`)
  })

  it('answers a find with wrong arguments with its usage, as every action is answered', async () => {
    const r = await run({}, 'find', { words: 5 })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^Wrong arguments for centralu find: words: Invalid input\. Nothing ran\.\n\n## find\n/)
    expect(r.text).toContain('  - words (string | string[], required): text matched exactly as written; in a list, any item may match')
  })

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

  it('writes the calls it names in help as calls, and has no handle to wait on', async () => {
    const one = (await run({}, 'help', { action: 'rename_session' })).text
    expect(one).toContain('as sessions(action="find") gives it')
    const handoff = (await run({}, 'help', { action: 'handoff_session' })).text
    expect(handoff).toContain('  - sessionId (string, required)')
    expect(handoff).not.toContain('waitFor')
  })

  it.each([
    ['remove_app', 'A mini app goes with its project'],
    ['forget_app_answer', 'action="set_project_trust"'],
  ])('answers the retired %s with what to do instead, as an error, also in help', async (name, instead) => {
    for (const r of [await run({}, name), await run({}, 'help', { action: name })]) {
      expect(r.isError).toBe(true)
      expect(r.text).toContain(`No command "${name}". `)
      expect(r.text).toContain(instead)
    }
  })

  it('answers a name that is no command with the commands like it, as an error, and runs nothing', async () => {
    const tools = fakeProposals()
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
    expect(missing.text).toMatch(/^Wrong arguments for centralu propose_mcp_server: command: missing\. Nothing ran\.\n\n## propose_mcp_server\n/)
    expect(missing.text).toContain('  - command (string, required)')
    const extra = await run(tools, 'propose_mcp_server', { name: 'pw', command: 'npx', arguments: ['-y', '@playwright/mcp'] })
    expect(extra.isError).toBe(true)
    expect(extra.text).toMatch(/^Wrong arguments for centralu propose_mcp_server: arguments: not an argument\. Nothing ran\.\n\n## propose_mcp_server\n/)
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

describe('usage_history', () => {
  it('asks the host for the last days by what was asked, within 1 to 90 days, and answers in words', async () => {
    const history = usageHistory()
    expect((await history.run({})).text).toContain('Usage over the last 7 days on this computer, by session')
    await history.run({ days: 30, by: 'model' })
    await history.run({ days: 500 })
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
