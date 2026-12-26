import { describe, expect, it } from 'vitest'
import { MEASURED_REPORTS_FOLDER, RESIDENT_BUDGET_CHARS, residentCost } from './tool-cost.js'
import { FIRST_LEVEL, ROLE_NAMES, type RoleName, type Standing } from './roles.js'
import { rpcLabel, runTool, servedTools } from './runner.js'
import { usage } from './action-tool.js'
import { APP_TOOL } from './app-tool.js'
import { COMMAND_NAMES, COMMANDS } from './centralu-tool.js'
import { MAIL_TOOL } from './mail-tool.js'
import { SESSIONS_TOOL } from './sessions-tool.js'
import { ASSISTANT, PARENT, contextFor, world, type Calls } from './tools.test-helpers.js'

describe('the tools a role is served', () => {
  it('gives every session mail, sessions and miniapp, and the Assistant the centralu tool too', () => {
    expect(servedTools('session').map((t) => t.name)).toEqual(['mail', 'sessions', 'miniapp'])
    expect(servedTools('assistant').map((t) => t.name)).toEqual(['mail', 'sessions', 'miniapp', 'centralu'])
  })

  it('serves no $schema line and lists help among the actions', () => {
    for (const t of servedTools('assistant')) {
      expect(JSON.stringify(t.inputSchema)).not.toContain('$schema')
      if (t.name !== 'centralu') expect(JSON.stringify(t.inputSchema)).toContain('"help"')
    }
  })

  const STANDINGS: Record<RoleName, readonly Standing[]> = {
    session: [FIRST_LEVEL, { level: 2, levels: 3, byApp: false }, { level: 4, levels: 4, byApp: false }, { level: 4, levels: 4, byApp: true }, { level: null, levels: 4, byApp: true }],
    assistant: [FIRST_LEVEL],
  }
  it.each(ROLE_NAMES.flatMap((role) => STANDINGS[role].map((s) => [role, s] as const)))('keeps the %s’s generated tools and prompt within its budget at %o', (role, standing) => {
    const c = residentCost(role, standing, MEASURED_REPORTS_FOLDER)
    expect(c.definitionChars + c.promptChars).toBeLessThanOrEqual(RESIDENT_BUDGET_CHARS[role])
  })
})

describe('a call', () => {
  const call = (from: string, name: string, input: Record<string, unknown>) => {
    const calls: Calls = []
    return runTool(contextFor(from, world(), { sessions: { compact: () => ({ text: 'Compacting when this turn ends.' }) } }, calls), name, input).then((r) => ({ ...r, calls }))
  }

  it('refuses a tool the role is not served, naming the ones it has: centralu is the Assistant\'s alone, every command of it', async () => {
    for (const action of ['update_centralu', 'create_project', 'set_project_trust']) {
      const r = await call(PARENT, 'centralu', { action, args: { name: 'x', project: 'p' } })
      expect(r, action).toMatchObject({ isError: true, text: 'No tool "centralu" in Centralu. The tools you have: mail, sessions, miniapp.' })
      expect(r.calls, action).toEqual([])
    }
  })

  it('refuses an old tool’s name the same way: old names simply fail', async () => {
    expect((await call(ASSISTANT, 'read_session', {})).isError).toBe(true)
  })

  it.each(['app', 'miniapp'].flatMap((tool) => [{ app: 'notes' }, '{"app":"notes"}', { app: 'notes', miniapp: ' ' }, { app: 'notes', miniapp: null }, { app: 'other', miniapp: 'notes' }].map((args) => ({ tool, args }))))(
    'takes the old argument `app` where `miniapp` names none, under the old and the new tool name, and never lists the old one: $tool $args',
    async ({ tool, args }) => {
      const checked: unknown[] = []
      const ctx = contextFor(PARENT, world(), { apps: { check: async (...a: unknown[]) => (checked.push(a), { ok: false as const, text: 'gone' }) } })
      expect(await runTool(ctx, tool, { action: 'check', args })).toEqual(await runTool(ctx, 'miniapp', { action: 'check', args: { miniapp: 'notes' } }))
      expect(checked).toEqual([[PARENT, 'notes'], [PARENT, 'notes']])
      expect(servedTools('assistant').map((t) => t.name)).not.toContain('app')
    },
  )

  it.each([{ app: 5 }, { app: ['notes'] }, { miniapp: 5 }])('refuses %j, where the name is not text, and checks no other mini app', async (args) => {
    const r = await call(PARENT, 'miniapp', { action: 'check', args })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^Wrong arguments for miniapp check: miniapp: /)
    expect(r.calls).toEqual([])
  })

  it('takes args as JSON text and as an object alike', async () => {
    const asText = await call(PARENT, 'sessions', { action: 'compact', args: '{"focus":"the review"}' })
    const asObject = await call(PARENT, 'sessions', { action: 'compact', args: { focus: 'the review' } })
    expect(asText.calls).toEqual(asObject.calls)
    expect(asText.calls).toHaveLength(1)
  })

  it('answers an unknown action with the actions there are and the tool\'s hint', async () => {
    const r = await call(PARENT, 'sessions', { action: 'list', args: {} })
    expect(r).toMatchObject({ isError: true })
    expect(r.text).toBe('No action "list" in sessions. The actions you have: find, read, create_sub, create, model, stop, archive, compact, help. find with no args lists projects and their sessions.')
    expect(r.calls).toEqual([])
  })

  it('answers wrong arguments with the action’s usage, and runs nothing', async () => {
    const r = await call(PARENT, 'sessions', { action: 'read', args: { session: 'x' } })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^Wrong arguments for sessions read: sessionId: missing; session: not an argument\. Nothing ran\.\n\n## read\n/)
    expect(r.text).toContain('Example: sessions(action="read", args={sessionId: "9b3e10f2"})')
    expect(r.calls).toEqual([])
  })

  it.each([
    ['mail', 'find', { unread: true }, 'Wrong arguments for mail find: unread: not an argument. Nothing ran.'],
    ['sessions', 'create', { project: 'shop', task: 'x', bogus: 1 }, 'Wrong arguments for sessions create: bogus: not an argument. Nothing ran.'],
    ['sessions', 'create', { project: 3, task: 'x' }, 'Wrong arguments for sessions create: project: expected string, got number. Nothing ran.'],
    ['sessions', 'create', { task: 'x' }, 'Wrong arguments for sessions create: project: missing. Nothing ran.'],
  ])('names each refused argument of %s %s and why, above its usage (#2878)', async (tool, action, args, line) => {
    const r = await call(ASSISTANT, tool, { action, args })
    expect(r.text.split('\n\n')[0]).toBe(line)
    expect(r.text).toContain(`\n\n## ${action}\n`)
    expect(r.calls).toEqual([])
  })

  it('drops an optional field sent as null instead of refusing the call', async () => {
    const r = await call(PARENT, 'sessions', { action: 'compact', args: { focus: 'the review', then: null } })
    expect(r.isError).toBeFalsy()
    expect(r.calls[0]?.args).toEqual([PARENT, 'the review', undefined])
  })
})

describe('every action’s made example', () => {
  const specs = [['mail', MAIL_TOOL.actions], ['sessions', SESSIONS_TOOL.actions], ['miniapp', APP_TOOL.actions], ['centralu', COMMANDS]] as const
  const made = specs.flatMap(([tool, actions]) => actions.filter((a) => !a.example && !a.args.safeParse({}).success).map((a) => [tool, a.name, a] as const))
  it.each(made)('%s %s gives every required argument', (tool, _name, a) => {
    const example = /Example: \w+\(action="[^"]+"(?:, args=\{(.*)\})?\)$/.exec(usage(tool, a))
    expect(example, 'an example line').not.toBeNull()
    expect(example![1] ?? '', `${tool} ${a.name} gives no live value`).not.toMatch(/: (?:-?\d|true\b|false\b)/)
    const required = a.args.safeParse({})
    if (required.success) return
    const given = new Set([...(example![1] ?? '').matchAll(/(?:^|, )(\w+): /g)].map((m) => m[1]))
    for (const issue of required.error.issues) if (issue.path.length) expect(given, `${tool} ${a.name} names ${String(issue.path[0])}`).toContain(String(issue.path[0]))
  })
})

describe('how a call from the bridge is named in the log', () => {
  const asked = (name: unknown, action?: unknown) => rpcLabel('assistant.tool', { name, args: { action, args: { words: 'private words' } } })

  it('by the tool and the entry of its own list', () => {
    expect(asked('sessions', 'find')).toBe('assistant.tool sessions find')
    expect(asked('mail', 'help')).toBe('assistant.tool mail help')
    expect(asked('miniapp', 'call')).toBe('assistant.tool miniapp call')
    expect(asked('centralu', COMMAND_NAMES[0])).toBe(`assistant.tool centralu ${COMMAND_NAMES[0]}`)
    expect(asked('centralu', 'find')).toBe('assistant.tool centralu find')
  })

  it('without a word that is not in those lists', () => {
    expect(asked('sessions', 'private words')).toBe('assistant.tool sessions')
    expect(asked('sessions')).toBe('assistant.tool sessions')
    expect(asked('private words', 'find')).toBe('assistant.tool')
    expect(rpcLabel('assistant.tool', null)).toBe('assistant.tool')
    expect(rpcLabel('messages.search', { name: 'sessions', args: { action: 'find' } })).toBe('messages.search')
  })
})
