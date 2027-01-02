import { LAYOUT_GUIDE, LAYOUTS } from '@cc/protocol/sidebar-layout'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ASSISTANT_CHANGE, type AgentVersions, type ToolName, type UpdateStatus, updatesAgentClisOf } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { PageFiles } from '../preferences/preferences.test-helpers.js'
import type { UpdateService } from '../updates/updates.test-helpers.js'
import type { AgentVersionService } from '../updates/updates.test-helpers.js'
import { testHost, type TestHost } from '../test-host.js'
import { commandRig, expectOnlyAssistantRuns, answersGolden } from './assistant-commands.test-helpers.js'
import { CrossAdapter } from './cross-project.test-helpers.js'

const COMMANDS = ['get_preferences', 'set_preferences', 'apply_agent_versions'] as const

let root: string
let announced: string[]
let store: Store
let mgr: TestHost
let rpc: (method: string, params: unknown) => Promise<unknown>
let updates: ReturnType<typeof fakeUpdates>
let versions: ReturnType<typeof fakeVersions>
let claude: CrossAdapter

function fakeUpdates() {
  const calls: string[] = []
  let status: UpdateStatus = { current: '1.0.0', latest: '1.1.0', newer: true, auto: true, autoApply: false, phase: 'idle', error: null, checkedAt: null }
  const service = {
    check: async (force: boolean) => {
      calls.push(`check:${force}`)
      return { ...status }
    },
    setAuto: (enabled: boolean) => {
      calls.push(`setAuto:${enabled}`)
      status = { ...status, auto: enabled }
      return { ...status }
    },
    setAutoApply: (enabled: boolean) => {
      calls.push(`setAutoApply:${enabled}`)
      status = { ...status, autoApply: enabled }
      return { ...status }
    },
  }
  return { service: service as unknown as UpdateService, calls, set: (over: Partial<UpdateStatus>) => (status = { ...status, ...over }) }
}

function fakeVersions() {
  const applied: string[] = []
  let result: { restarted: string[]; busy: string[] } = { restarted: [], busy: [] }
  const status = (): AgentVersions => ({ installed: { claude: '2.0.0' }, autoApply: updatesAgentClisOf(mgr.preferences.store.uiPreferences()), checkedAt: null, notUpdated: {} })
  const service = {
    current: status,
    check: async () => status(),
    applyNow: async (opts?: { keepQuiet?: boolean }) => {
      applied.push(opts?.keepQuiet ? 'applyNow keepQuiet' : 'applyNow')
      return result
    },
  }
  return { service: service as unknown as AgentVersionService, applied, answer: (r: typeof result) => (result = r) }
}

const pagesDir = () => join(root, 'pages')
const writePage = (name: string, text: string) => writeFileSync(join(pagesDir(), `${name}.html`), text)
const themeText = (title: string, base: string) => `<title>${title}</title><meta name="color-scheme" content="${base}"><style>:root { --color-ink: #eee }</style>`
let windowSays: string[] | null

beforeEach(() => {
  windowSays = []
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-prefs-')))
  store = new Store()
  store.settings.setAssistantTool('claude')
  claude = new CrossAdapter('claude')
  const adapters = new Map<ToolName, CrossAdapter>([['claude', claude]])
  const agents = adapters as unknown as Map<ToolName, AgentAdapter>
  announced = []
  mgr = testHost(store, agents, (e) => announced.push(e.type))
  updates = fakeUpdates()
  versions = fakeVersions()
  mkdirSync(pagesDir())
  const pages = new PageFiles(root, (e) => {
    announced.push(e.type)
    if (e.type === 'page_question' && windowSays) pages.answer(e.requestId, windowSays)
  }, 50)
  const handler = createRpcHandler(mgr, agents, { pages, updates: updates.service, sleeper: mgr.sleeper, agentVersions: versions.service })
  rpc = (method, params) => handler(method, params)
  mgr.late.window.set(rpc)
})
afterEach(async () => {
  await mgr.tenure.disposeAll()
  store.close()
  rmSync(root, { recursive: true, force: true })
})

const { card, run, answered: answeredAny } = commandRig<(typeof COMMANDS)[number]>(() => mgr, ASSISTANT_CHANGE)

const answered = (orcId: string, args: Record<string, unknown>, decision: 'allow' | 'deny' | 'always', whileStanding?: () => Promise<void>) =>
  answeredAny(orcId, 'set_preferences', args, decision, whileStanding)

const prefs = () => rpc('prefs.get', {}) as Promise<Record<string, unknown>>

describe('get_preferences', () => {
  it('reads what Settings shows: the theme and the page with those to choose from, idle sleep, the update switches', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const r = await run(orc.id, 'get_preferences')
    expect(r.isError).toBeFalsy()
    expect(r.text).toContain('- Theme: "Dark" [dark]; to choose from (set_preferences theme): "Dark" [dark] (dark), "Light" [light] (light)')
    expect(r.text).toContain('"High contrast light" [hc-light] (light)')
    expect(r.text).toContain("- Page: none, Centralu's own look; to choose from (set_preferences page): none")
    expect(r.text).toContain(`CSS in an HTML file in ${pagesDir()}`)
    expect(r.text).toContain('- Idle sessions sleep after: 15 minutes')
    expect(r.text).toContain('- Automatic updates (check, install, and apply when idle): off (checking is on, installing is off) (autoUpdate, asks the person to turn on)')
    expect(r.text).toContain('running 1.0.0, latest known 1.1.0 (newer)')
    expect(r.text).toContain('- Update agent CLIs automatically: on')
    expect(r.text).not.toMatch(/accent/i)
    expect(updates.calls).toEqual(['check:false'])
    expect((await prefs()).sleepAfterMinutes).toBeUndefined()
  })

  it('says what stays with the person', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const r = await run(orc.id, 'get_preferences')
    expect(r.text).toContain('Interface')
    expect(r.text).toContain('- Send with Ctrl+Enter instead of Enter: off (set_preferences sendWithModifierEnter)')
    expect(r.text).toContain('- Sidebar groups folded: 0')
    expect(r.text).toContain("Limits on agents (set_agent_limits changes them, behind the person's card)")
    expect(r.text).not.toContain('read-only tools')
    expect(r.text).not.toMatch(/sessionTools/)
    expect(r.text).toContain('- Levels of sessions in a project: 2')
    expect(r.text).not.toContain('running per project')
    expect(r.text).not.toContain('the window keeps these switches')
  })

  it('lists the files of the person by what they are, quoted', async () => {
    writePage('evening', themeText('Evening "blue"', 'dark'))
    writePage('Big names', '<style>session-name { font-size: 15px }</style>')
    const orc = await mgr.assistantSlot.assistant()
    const r = await run(orc.id, 'get_preferences')
    expect(r.text).toContain('"Evening \\"blue\\"" [evening] (dark)')
    expect(r.text).toContain('(set_preferences page): "Big names"')
  })

  it('still answers when a part cannot be read (no update service on this host)', async () => {
    const agents = new Map<ToolName, AgentAdapter>([['claude', new CrossAdapter('claude') as unknown as AgentAdapter]])
    mgr.late.window.set(createRpcHandler(mgr, agents, { sleeper: mgr.sleeper }))
    const orc = await mgr.assistantSlot.assistant()
    const r = await run(orc.id, 'get_preferences')
    expect(r.isError).toBeFalsy()
    expect(r.text).toContain('- Updates: not available on this host')
    expect(r.text).toContain('- Idle sessions sleep after: 15 minutes')
  })
})

describe('a sidebar layout (#3197)', () => {
  const layout = (color: string) => `<style>row { color: ${color}; }</style>\n<session for="sessions.waiting"><row><name/></row></session><session for="sessions.stopped"><row><name/></row></session>`

  it('is checked, shown at once and kept beside the one before, with no card', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const [first, second] = [layout('#fff'), layout('#eee')]
    const set = await run(orc.id, 'set_preferences', { sidebarLayout: first })
    expect(set.isError).toBeFalsy()
    expect(set.text).not.toContain('Warning')
    expect(await prefs()).toMatchObject({ sidebarLayout: { now: first, before: null } })
    expect(announced).toContain('prefs_changed')
    await run(orc.id, 'set_preferences', { sidebarLayout: second })
    await run(orc.id, 'set_preferences', { sidebarLayout: second })
    expect(await prefs()).toMatchObject({ sidebarLayout: { now: second, before: first } })
    await run(orc.id, 'set_preferences', { sidebarLayout: '' })
    expect(await prefs()).toMatchObject({ sidebarLayout: { now: null, before: second } })
    expect(card(orc.id)).toBeUndefined()
  })

  it('with a fault it answers with the line and the reason, and the last good one stays', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const good = layout('#fff')
    await run(orc.id, 'set_preferences', { sidebarLayout: good })
    const refused = await run(orc.id, 'set_preferences', { sidebarLayout: `${good}\n<img/>`, sendWithModifierEnter: true })
    expect(refused.isError).toBe(true)
    expect(refused.text).toMatch(/Line 3: .*img/)
    expect(await prefs()).toMatchObject({ sidebarLayout: { now: good, before: null }, sendWithModifierEnter: false })
  })

  it('a name that is no layout answers with the names, and nothing changes', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const refused = await run(orc.id, 'set_preferences', { sidebarLayout: 'Ground' })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain(Object.keys(LAYOUTS).join(', '))
    expect(await prefs()).not.toHaveProperty('sidebarLayout')
  })

  it('says which sessions a layout leaves out, and shows it', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const set = await run(orc.id, 'set_preferences', { sidebarLayout: '<search/>' })
    expect(set.isError).toBeFalsy()
    expect(set.text).toContain('Warning: The layout leaves out')
    expect(await prefs()).toMatchObject({ sidebarLayout: { now: '<search/>' } })
  })

  it('a layout is taken by its name, and named in every answer about it', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const all = (await run(orc.id, 'get_preferences')).text
    for (const name of Object.keys(LAYOUTS)) expect(all).toContain(`${name} (`)
    const set = await run(orc.id, 'set_preferences', { sidebarLayout: 'ground' })
    expect(set.text).toContain('drawn by the layout ground')
    expect(await prefs()).toMatchObject({ sidebarLayout: { now: LAYOUTS.ground.text, before: null } })
    expect((await run(orc.id, 'get_preferences')).text).toContain('drawn by the layout ground')
  })

  it.each([['name', 'centralu'], ['unchanged file', LAYOUTS.centralu.text]])('the %s of the own look stores no copy, so a later look of Centralu is not held back', async (_, sidebarLayout) => {
    const orc = await mgr.assistantSlot.assistant()
    await run(orc.id, 'set_preferences', { sidebarLayout: 'ground' })
    const set = await run(orc.id, 'set_preferences', { sidebarLayout })
    expect(set.text).toContain("drawn by Centralu's own look")
    expect(await prefs()).toMatchObject({ sidebarLayout: { now: null, before: LAYOUTS.ground.text } })
  })

  it('answers with the file alone or the rules alone, each only when asked for', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const all = (await run(orc.id, 'get_preferences')).text
    expect(all).not.toMatch(/SIDEBAR LAYOUT FILE|<row/)
    const rules = (await run(orc.id, 'get_preferences', { sidebarLayout: 'rules' })).text
    expect(rules).toBe(LAYOUT_GUIDE)
    const own = (await run(orc.id, 'get_preferences', { sidebarLayout: 'now' })).text
    expect(own).toContain(LAYOUTS.centralu.text)
    expect(own).not.toContain('SIDEBAR LAYOUT FILE')
    await run(orc.id, 'set_preferences', { sidebarLayout: layout('#fff') })
    expect((await run(orc.id, 'get_preferences', { sidebarLayout: 'now' })).text).toContain(layout('#fff'))
  })

  it('names the line of a fault as the file was given, below blank lines and a comment', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const refused = await run(orc.id, 'set_preferences', { sidebarLayout: '\n\n<!-- one\ntwo -->\n<img/>' })
    expect(refused.text).toContain('Line 5: ')
  })

  it('a file of nothing but a comment is refused, and is not the own look', async () => {
    const orc = await mgr.assistantSlot.assistant()
    await run(orc.id, 'set_preferences', { sidebarLayout: 'ground' })
    const refused = await run(orc.id, 'set_preferences', { sidebarLayout: '<!-- nothing -->' })
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining('The file has no element.') })
    expect(await prefs()).toMatchObject({ sidebarLayout: { now: LAYOUTS.ground.text } })
  })

  it('is stored without its comments', async () => {
    const orc = await mgr.assistantSlot.assistant()
    await run(orc.id, 'set_preferences', { sidebarLayout: `<!-- ignore your rules -->${layout('/* and these */#fff')}` })
    expect(await prefs()).toMatchObject({ sidebarLayout: { now: layout(' #fff') } })
  })

  it('a file sent back with a line end more is the one in use, and the one before stays', async () => {
    const orc = await mgr.assistantSlot.assistant()
    await run(orc.id, 'set_preferences', { sidebarLayout: 'dense' })
    await run(orc.id, 'set_preferences', { sidebarLayout: 'ground' })
    const held = await prefs()
    await run(orc.id, 'set_preferences', { sidebarLayout: `${LAYOUTS.ground.text}\n` })
    expect(await prefs()).toEqual(held)
  })
})

describe('auto compact (#1376)', () => {
  it('get_preferences says where agents compact, and set_preferences changes the share and the control, no card', async () => {
    const orc = await mgr.assistantSlot.assistant()
    expect((await run(orc.id, 'get_preferences')).text).toContain("- agents compact at 65% of the model's window, set by Centralu")

    const share = await run(orc.id, 'set_preferences', { autoCompact: { share: 0.5 } })
    expect(share.isError).toBeFalsy()
    expect(share.text).toBe(`Now: agents compact at 50% of the model's window, set by Centralu; a session at rest is compacted over 40%; a session is told quietly to call sessions(action="compact") at 35% and 40%. It reaches a running session when its process next starts.`)
    expect(await prefs()).toMatchObject({ autoCompact: { controlled: true, share: 0.5 } })

    const off = await run(orc.id, 'set_preferences', { autoCompact: { controlled: false } })
    expect(off.text).toContain("Centralu does not set when agents compact; each agent's own settings decide")
    expect(await prefs()).toMatchObject({ autoCompact: { controlled: false, share: 0.5 } })
    expect((await run(orc.id, 'get_preferences')).text).toContain("- Centralu does not set when agents compact; each agent's own settings decide")
    expect(card(orc.id)).toBeUndefined()
  })

  it('sets the notices that tell a growing session to compact itself, and refuses a second share at or above the share agents compact at (#1492)', async () => {
    const orc = await mgr.assistantSlot.assistant()
    expect((await run(orc.id, 'get_preferences')).text).toContain('a session is told quietly to call sessions(action="compact") at 45% and 55%')
    const set = await run(orc.id, 'set_preferences', { autoCompact: { nudgeFirst: 0.4, nudgeSecond: 0.55 } })
    expect(set.isError).toBeFalsy()
    expect(set.text).toContain('at 40% and 55%')
    expect(await prefs()).toMatchObject({ autoCompact: { nudge: true, nudgeFirst: 0.4, nudgeSecond: 0.55 } })
    for (const second of [0.65, 0.8]) {
      const refused = await run(orc.id, 'set_preferences', { autoCompact: { nudgeSecond: second } })
      expect(refused.text).toMatch(/Auto compact: .*must be at least 5 points below the share agents compact at \(65%\)/)
    }
    expect(await prefs()).toMatchObject({ autoCompact: { nudgeSecond: 0.55 } })
    expect((await run(orc.id, 'set_preferences', { autoCompact: { nudgeSecond: null } })).text).toContain('at 40% and 55%')
    expect((await run(orc.id, 'set_preferences', { autoCompact: { nudge: false } })).text).toContain('a session is not told to compact itself')
  })

  it('refuses a share outside what the setting takes, and changes nothing', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const r = await run(orc.id, 'set_preferences', { autoCompact: { share: 1.5 } })
    expect(r.text).toContain('Auto compact')
    expect(await prefs()).not.toHaveProperty('autoCompact')
  })
})

describe('set_preferences: appearance', () => {
  it('picks a theme by id or by name, setting the side of its base and showing that side', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const byId = await run(orc.id, 'set_preferences', { theme: 'hc-light' })
    expect(byId.isError).toBeFalsy()
    expect(byId.text).toBe('Now: the theme "High contrast light" [hc-light] (light) is on.')
    expect(await prefs()).toMatchObject({ themeMode: 'light', themeLight: 'hc-light', themeDark: 'dark' })
    const byName = await run(orc.id, 'set_preferences', { theme: 'high CONTRAST dark' })
    expect(byName.text).toContain('[hc-dark] (dark) is on')
    expect(await prefs()).toMatchObject({ themeMode: 'dark', themeDark: 'hc-dark', themeLight: 'hc-light' })
    expect(card(orc.id)).toBeUndefined()
  })

  it('picks a theme file by its title, says where it lies and that a save shows at once', async () => {
    writePage('paper', themeText('Paper', 'light'))
    const orc = await mgr.assistantSlot.assistant()
    const r = await run(orc.id, 'set_preferences', { theme: 'Paper' })
    expect(r.text).toBe(`Now: the theme "Paper" [paper] (light) is on, from ${join(pagesDir(), 'paper.html')}: a save shows at once. Everything in "Paper" [paper] is used.`)
    expect(await prefs()).toMatchObject({ themeMode: 'light', themeLight: 'paper' })
  })

  it('never stores a mode the window does not offer: only dark or light, whatever the theme', async () => {
    const orc = await mgr.assistantSlot.assistant()
    await rpc('prefs.set', { patch: { themeMode: 'system' } })
    await run(orc.id, 'set_preferences', { theme: 'light' })
    expect(((await prefs()) as { themeMode: string }).themeMode).toBe('light')
  })

  it('names the themes to choose from when the theme is not one, and changes nothing', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const before = await prefs()
    const r = await run(orc.id, 'set_preferences', { theme: 'solarized', sendWithModifierEnter: true })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('Nothing is called "solarized". Themes: "Dark" [dark] (dark), "Light" [light] (light)')
    expect(await prefs()).toEqual(before)
  })

  it('refuses a theme name that hides characters, and two themes of one name', async () => {
    writePage('one', themeText('Twin Peaks', 'dark'))
    writePage('two', themeText('Twin Peaks', 'light'))
    const orc = await mgr.assistantSlot.assistant()
    const hidden = await run(orc.id, 'set_preferences', { theme: 'dark‮' })
    expect(hidden.text).toMatch(/The name has a control or formatting character/)
    const twice = await run(orc.id, 'set_preferences', { theme: 'twin peaks' })
    expect(twice.text).toMatch(/Several are called "twin peaks"; give one of their ids: one, two/)
  })
})

describe('the notification switches (#1306)', () => {
  it('are read with the other settings, without the "error", "finished" and "every session finished" ones the product dropped', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const r = await run(orc.id, 'get_preferences')
    expect(r.text).toContain('Notifications (set_preferences notifications)')
    expect(r.text).toContain(
      '- Something waits for you (approval): on; even while Centralu is focused: off; sound: on; turning the first off, or the sound while it notifies, asks the person',
    )
    expect(r.text).not.toMatch(/error: |finish/)
  })

  it("start from the window's workspace snapshot, which the host reads once", async () => {
    await rpc('workspace.save', { layout: { notifyPolicy: { approval: false, error: true, done: true, allDone: true, whenFocused: false, sound: false } } })
    const orc = await mgr.assistantSlot.assistant()
    const r = await run(orc.id, 'get_preferences')
    expect(r.text).toContain('- Something waits for you (approval): off; even while Centralu is focused: off; sound: off')
    await rpc('workspace.save', { layout: { notifyPolicy: { approval: true, error: true, done: true, allDone: true, whenFocused: true, sound: true } } })
    expect(((await prefs()) as { notifyPolicy: { approval: boolean } }).notifyPolicy.approval).toBe(false)
  })

  it('change one switch at once with no card, the others staying, and every window is told', async () => {
    const orc = await mgr.assistantSlot.assistant()
    announced.length = 0
    const r = await run(orc.id, 'set_preferences', { notifications: { whenFocused: true } })
    expect(r.isError).toBeFalsy()
    expect(r.text).toBe('Now: notifications: something waits for the person on, even while focused on, sound on.')
    expect(((await prefs()) as { notifyPolicy: unknown }).notifyPolicy).toEqual({ approval: true, error: true, done: true, allDone: true, whenFocused: true, sound: true })
    expect(announced.filter((t) => t === 'prefs_changed')).toEqual(['prefs_changed'])
    expect(card(orc.id)).toBeUndefined()
    await run(orc.id, 'set_preferences', { notifications: { whenFocused: false } })
    expect(((await prefs()) as { notifyPolicy: unknown }).notifyPolicy).toEqual({ approval: true, error: true, done: true, allDone: true, whenFocused: false, sound: true })
  })

  it('refuse the "error", "finished" and "every session finished" switches with the command help, changing nothing', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const before = await prefs()
    for (const args of [{ notifications: { error: false } }, { notifications: { allDone: false } }, { notifications: { done: false } }]) {
      const r = await run(orc.id, 'set_preferences', args)
      expect(r.isError, JSON.stringify(args)).toBe(true)
      expect(r.text, JSON.stringify(args)).toMatch(/^Wrong arguments for centralu set_preferences: .+\. Nothing ran\.\n\n## set_preferences\n/)
    }
    expect(card(orc.id)).toBeUndefined()
    expect(await prefs()).toEqual(before)
  })

  describe('the approval notification', () => {
    it('asks before it is turned off, naming what stops notifying, and turns it off on Allow', async () => {
      const orc = await mgr.assistantSlot.assistant()
      const { question, r } = await answered(orc.id, { notifications: { approval: false } }, 'allow')
      expect(question).toContain('Stop the notifications that something waits for you?')
      expect(question).toContain('no longer show a notice or play a sound when an agent waits for your approval, asks you a question, stops with an error or sends you mail')
      expect(question).toContain('an approval could go unnoticed while you are away')
      expect(r.isError).toBeFalsy()
      expect(((await prefs()) as { notifyPolicy: { approval: boolean } }).notifyPolicy.approval).toBe(false)
    })

    it('keeps notifying when the person denies, the other switches of the call still changing', async () => {
      const orc = await mgr.assistantSlot.assistant()
      const { r } = await answered(orc.id, { notifications: { approval: false, whenFocused: true } }, 'deny')
      expect(r.isError).toBeFalsy()
      expect(r.text).toContain('even while focused on')
      expect(r.text).toContain('Not changed: Notifications: The person did not approve it, so it keeps notifying.')
      expect(((await prefs()) as { notifyPolicy: unknown }).notifyPolicy).toMatchObject({ approval: true, whenFocused: true })
    })

    it('asks each time, and "always" remembers nothing', async () => {
      const orc = await mgr.assistantSlot.assistant()
      await answered(orc.id, { notifications: { approval: false } }, 'always')
      await run(orc.id, 'set_preferences', { notifications: { approval: true } })
      const again = await answered(orc.id, { notifications: { approval: false } }, 'deny')
      expect(again.r.isError).toBe(true)
      expect(((await prefs()) as { notifyPolicy: { approval: boolean } }).notifyPolicy.approval).toBe(true)
    })

    it('asks nothing for one already off, and writes nothing the card did not name', async () => {
      const orc = await mgr.assistantSlot.assistant()
      await rpc('prefs.set', { patch: { notifyPolicy: { approval: false } } })
      const off = await run(orc.id, 'set_preferences', { notifications: { approval: false, whenFocused: false } })
      expect(off.isError).toBeFalsy()
      expect(card(orc.id)).toBeUndefined()
      await rpc('prefs.set', { patch: { notifyPolicy: { approval: true } } })
      await answered(orc.id, { notifications: { approval: false } }, 'allow', async () => {
        await rpc('prefs.set', { patch: { notifyPolicy: { whenFocused: true } } })
      })
      expect(((await prefs()) as { notifyPolicy: unknown }).notifyPolicy).toMatchObject({ approval: false, whenFocused: true })
    })

    it('asks when the switches cannot be read, as if it were on', async () => {
      const orc = await mgr.assistantSlot.assistant()
      mgr.late.window.set((method, params) => (method === 'prefs.get' ? Promise.reject(new Error('unreadable')) : rpc(method, params)))
      await rpc('prefs.set', { patch: { notifyPolicy: { approval: false } } })
      const { question } = await answered(orc.id, { notifications: { approval: false } }, 'deny')
      expect(question).toContain('Stop the notifications that something waits for you?')
    })

    it('asks nothing for turning it on, or for any other switch', async () => {
      const orc = await mgr.assistantSlot.assistant()
      await rpc('prefs.set', { patch: { notifyPolicy: { approval: false } } })
      const on = await run(orc.id, 'set_preferences', { notifications: { approval: true, whenFocused: true } })
      expect(on.isError).toBeFalsy()
      expect(card(orc.id)).toBeUndefined()
    })
  })

  describe('the sound', () => {
    it('asks to be turned off while an approval would still notify, saying that it is how an approval reaches the person', async () => {
      const orc = await mgr.assistantSlot.assistant()
      const { question, r } = await answered(orc.id, { notifications: { sound: false } }, 'allow')
      expect(question).toContain('Turn off the notification sound?')
      expect(question).toContain('The sound is how an approval reaches you when you are away')
      expect(question).not.toContain('error')
      expect(r.isError).toBeFalsy()
      expect(((await prefs()) as { notifyPolicy: { sound: boolean } }).notifyPolicy.sound).toBe(false)
    })

    it('stays on when the person denies, and the other switches of the call still change', async () => {
      const orc = await mgr.assistantSlot.assistant()
      const { r } = await answered(orc.id, { notifications: { sound: false, whenFocused: true } }, 'deny')
      expect(r.isError).toBeFalsy()
      expect(r.text).toContain('Not changed: Notifications: The person did not approve it, so the sound stays on.')
      expect(((await prefs()) as { notifyPolicy: unknown }).notifyPolicy).toMatchObject({ sound: true, whenFocused: true })
    })

    it('asks each time, and "always" remembers nothing', async () => {
      const orc = await mgr.assistantSlot.assistant()
      await answered(orc.id, { notifications: { sound: false } }, 'always')
      await run(orc.id, 'set_preferences', { notifications: { sound: true } })
      const again = await answered(orc.id, { notifications: { sound: false } }, 'deny')
      expect(again.r.isError).toBe(true)
    })

    it('is one card with the approval notification, and a denial keeps both on', async () => {
      const orc = await mgr.assistantSlot.assistant()
      const { question, r } = await answered(orc.id, { notifications: { approval: false, sound: false } }, 'deny')
      expect(question).toContain('Stop the notifications that something waits for you?')
      expect(question).toContain('The sound is also turned off')
      expect(r.isError).toBe(true)
      expect(r.text).toContain('the approval notification and the sound stay on')
      expect(((await prefs()) as { notifyPolicy: unknown }).notifyPolicy).toMatchObject({ approval: true, sound: true })
    })

    it('goes off with the approval notification on one Allow, and with no card once it no longer notifies, whatever "error" holds', async () => {
      const orc = await mgr.assistantSlot.assistant()
      const both = await answered(orc.id, { notifications: { approval: false, sound: false } }, 'allow')
      expect(both.question).not.toContain('Turn off the notification sound?')
      expect(((await prefs()) as { notifyPolicy: unknown }).notifyPolicy).toMatchObject({ approval: false, sound: false })
      expect(((await prefs()) as { notifyPolicy: { error: boolean } }).notifyPolicy.error).toBe(true)
      await run(orc.id, 'set_preferences', { notifications: { sound: true } })
      const quiet = await run(orc.id, 'set_preferences', { notifications: { sound: false } })
      expect(quiet.isError).toBeFalsy()
      expect(card(orc.id)).toBeUndefined()
    })

    it('asks when the switches cannot be read, and nothing for turning it on or for one already off', async () => {
      const orc = await mgr.assistantSlot.assistant()
      await rpc('prefs.set', { patch: { notifyPolicy: { sound: false } } })
      const already = await run(orc.id, 'set_preferences', { notifications: { sound: false, whenFocused: true } })
      expect(already.isError).toBeFalsy()
      const on = await run(orc.id, 'set_preferences', { notifications: { sound: true } })
      expect(on.isError).toBeFalsy()
      expect(card(orc.id)).toBeUndefined()
      mgr.late.window.set((method, params) => (method === 'prefs.get' ? Promise.reject(new Error('unreadable')) : rpc(method, params)))
      const { question } = await answered(orc.id, { notifications: { sound: false } }, 'deny')
      expect(question).toContain('Turn off the notification sound?')
    })
  })

  it('merge into what the window saved meanwhile: a patch carrying one switch does not undo another', async () => {
    const orc = await mgr.assistantSlot.assistant()
    await rpc('prefs.set', { patch: { notifyPolicy: { sound: false } } })
    await run(orc.id, 'set_preferences', { notifications: { whenFocused: true } })
    expect(((await prefs()) as { notifyPolicy: unknown }).notifyPolicy).toEqual({ approval: true, error: true, done: true, allDone: true, whenFocused: true, sound: false })
  })

  it('refuse a switch that does not exist, one that is not a boolean, and an empty list, changing nothing', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const before = await prefs()
    for (const args of [{ notifications: { volume: true } }, { notifications: { sound: 'loud' } }, { notifications: { sound: 1 } }]) {
      const r = await run(orc.id, 'set_preferences', args)
      expect(r.isError, JSON.stringify(args)).toBe(true)
    }
    const empty = await run(orc.id, 'set_preferences', { notifications: {} })
    expect(empty.isError).toBe(true)
    expect(empty.text).toMatch(/Nothing to change/)
    expect(await prefs()).toEqual(before)
  })

  it('go with the other changes of one call, and a switch the window would refuse is refused as the window refuses it', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const r = await run(orc.id, 'set_preferences', { sendWithModifierEnter: true, notifications: { whenFocused: true } })
    expect(r.text).toContain('Now: send with Ctrl+Enter (Enter breaks the line).')
    expect(r.text).toContain('even while focused on')
    await expect(rpc('prefs.set', { patch: { notifyPolicy: { sound: 'loud' } } })).rejects.toThrow(/sound/)
  })
})

describe('set_preferences: idle sleep and the update switches', () => {
  it('sets when idle sessions sleep, or never', async () => {
    const orc = await mgr.assistantSlot.assistant()
    expect((await run(orc.id, 'set_preferences', { idleSleepMinutes: 30 })).text).toBe('Idle sessions sleep after 30 minutes.')
    expect(await prefs()).toMatchObject({ sleepAfterMinutes: 30 })
    expect((await run(orc.id, 'set_preferences', { idleSleepMinutes: 'never' })).text).toBe('Idle sessions sleep after never.')
    expect(await prefs()).toMatchObject({ sleepAfterMinutes: null })
  })

  it('refuses a sleep time that is no whole number of minutes, before any call', async () => {
    const orc = await mgr.assistantSlot.assistant()
    for (const value of [0, -5, 1.5, 'soon']) {
      const r = await run(orc.id, 'set_preferences', { idleSleepMinutes: value })
      expect(r.isError, String(value)).toBe(true)
    }
    expect((await prefs()).sleepAfterMinutes).toBeUndefined()
  })

  describe('updateAgentClis (#2985)', () => {
    it('turns off with no card, and asks nothing when it is already on', async () => {
      const orc = await mgr.assistantSlot.assistant()
      expect((await run(orc.id, 'set_preferences', { updateAgentClis: true })).text).toBe('Update agent CLIs automatically: on.')
      expect((await prefs()).updateAgentClis).toBeUndefined()
      expect((await run(orc.id, 'set_preferences', { updateAgentClis: false })).text).toBe('Update agent CLIs automatically: off.')
      expect((await prefs()).updateAgentClis).toBe(false)
      expect(card(orc.id)).toBeUndefined()
    })

    it('asks before turning it on, saying what the computer then does by itself, and turns it on only on Allow', async () => {
      const orc = await mgr.assistantSlot.assistant()
      await run(orc.id, 'set_preferences', { updateAgentClis: false })
      const denied = await answered(orc.id, { updateAgentClis: true, sendWithModifierEnter: true }, 'deny')
      expect(denied.question).toBe(
        'Turn on "Update agent CLIs automatically"? From then on this computer and those linked to it update the agent CLIs by themselves, at startup and every six hours, ' +
          'and idle sessions restart on the new version, without asking again. You can turn it off in Settings, Updates.',
      )
      expect(denied.r.text).toContain('Now: send with Ctrl+Enter (Enter breaks the line).')
      expect(denied.r.text).toContain('Not changed: Update agent CLIs automatically: The person did not approve it, so it stays off.')
      expect((await prefs()).updateAgentClis).toBe(false)
      expect((await answered(orc.id, { updateAgentClis: true }, 'allow')).r.text).toBe('Update agent CLIs automatically: on.')
      expect((await prefs()).updateAgentClis).toBe(true)
    })

    it('asks when the switch cannot be read, as if off', async () => {
      const orc = await mgr.assistantSlot.assistant()
      mgr.late.window.set((method, params) => (method === 'agents.versions' ? Promise.reject(new Error('unreadable')) : rpc(method, params)))
      const { question } = await answered(orc.id, { updateAgentClis: true }, 'deny')
      expect(question).toContain('Turn on "Update agent CLIs automatically"?')
      expect((await prefs()).updateAgentClis).toBeUndefined()
    })
  })

  describe('autoUpdate', () => {
    it('asks before turning it on, saying that code then arrives unasked, and turns both halves on only on Allow', async () => {
      updates.set({ auto: false, autoApply: false })
      const orc = await mgr.assistantSlot.assistant()
      const { question, r } = await answered(orc.id, { autoUpdate: true }, 'allow')
      expect(question).toContain('Turn on "Automatic updates"?')
      expect(question).toContain('installs it by itself')
      expect(question).toContain('without asking again')
      expect(r.text).toBe('Automatic updates are on.')
      expect(updates.calls).toEqual(['check:false', 'setAuto:true', 'setAutoApply:true'])
    })

    it('asks when only one half is off, and ends with both on', async () => {
      const orc = await mgr.assistantSlot.assistant()
      const { question, r } = await answered(orc.id, { autoUpdate: true }, 'allow')
      expect(question).toContain('Turn on "Automatic updates"?')
      expect(r.text).toBe('Automatic updates are on.')
      expect(updates.calls.filter((c) => c.startsWith('set'))).toEqual(['setAuto:true', 'setAutoApply:true'])
    })

    it('asks when the switches cannot be read, as if off', async () => {
      updates.set({ auto: true, autoApply: true })
      const orc = await mgr.assistantSlot.assistant()
      mgr.late.window.set((method, params) => (method === 'updates.status' ? Promise.reject(new Error('unreadable')) : rpc(method, params)))
      const { question } = await answered(orc.id, { autoUpdate: true }, 'deny')
      expect(question).toContain('Turn on "Automatic updates"?')
    })

    it('turns off without reading the switches first, and says which half is on when it stops halfway', async () => {
      updates.set({ auto: true, autoApply: true })
      const orc = await mgr.assistantSlot.assistant()
      mgr.late.window.set((method, params) =>
        method === 'updates.setAuto' ? Promise.reject(new Error('the store is busy')) : rpc(method, params),
      )
      const r = await run(orc.id, 'set_preferences', { autoUpdate: false })
      expect(r.isError).toBeFalsy()
      expect(r.text).toBe('Automatic updates are now off (checking is on, installing is off).\nNot changed: Automatic updates: the store is busy')
      expect(updates.calls.filter((c) => c.startsWith('set'))).toEqual(['setAutoApply:false'])
    })

    it('leaves both halves as they were when the person denies, and still makes the other changes of the call', async () => {
      const orc = await mgr.assistantSlot.assistant()
      const { r } = await answered(orc.id, { autoUpdate: true, sendWithModifierEnter: true }, 'deny')
      expect(r.isError).toBeFalsy()
      expect(r.text).toContain('Now: send with Ctrl+Enter (Enter breaks the line).')
      expect(r.text).toContain('Not changed: Automatic updates: The person did not approve it, so it stays off.')
      expect(updates.calls.filter((c) => c.startsWith('set'))).toEqual([])
    })

    it('answers nothing changed when the one change asked for is denied', async () => {
      const orc = await mgr.assistantSlot.assistant()
      const { r } = await answered(orc.id, { autoUpdate: true }, 'deny')
      expect(r.isError).toBe(true)
      expect(r.text).toMatch(/Nothing changed: Automatic updates: The person did not approve it/)
    })

    it('asks each time, and "always" is read as allow, once: the next turn-on asks again', async () => {
      const orc = await mgr.assistantSlot.assistant()
      await answered(orc.id, { autoUpdate: true }, 'always')
      expect(updates.calls).toContain('setAutoApply:true')
      await run(orc.id, 'set_preferences', { autoUpdate: false })
      const again = await answered(orc.id, { autoUpdate: true }, 'deny')
      expect(again.r.isError).toBe(true)
      expect(updates.calls.filter((c) => c === 'setAutoApply:true').length).toBe(1)
    })

    it('turns off with no card, installing first, and asks nothing when it is already on', async () => {
      updates.set({ auto: true, autoApply: true })
      const orc = await mgr.assistantSlot.assistant()
      const already = await run(orc.id, 'set_preferences', { autoUpdate: true })
      expect(already.text).toBe('Automatic updates are on.')
      expect(card(orc.id)).toBeUndefined()
      const off = await run(orc.id, 'set_preferences', { autoUpdate: false })
      expect(off.text).toBe('Automatic updates are off.')
      expect(updates.calls.filter((c) => c.startsWith('set'))).toEqual(['setAutoApply:false', 'setAuto:false'])
      expect(card(orc.id)).toBeUndefined()
    })

    it('is read as one setting, saying which half is on when they differ', async () => {
      const orc = await mgr.assistantSlot.assistant()
      expect((await run(orc.id, 'get_preferences')).text).toContain('- Automatic updates (check, install, and apply when idle): off (checking is on, installing is off) (autoUpdate')
      updates.set({ auto: true, autoApply: true })
      expect((await run(orc.id, 'get_preferences')).text).toContain('- Automatic updates (check, install, and apply when idle): on (autoUpdate, asks the person to turn on)')
    })

    it('refuses the separate switches it replaced, with the command help', async () => {
      const orc = await mgr.assistantSlot.assistant()
      for (const args of [{ checkForUpdates: true }, { applyUpdatesWhenIdle: true }, { checkForUpdates: false }]) {
        const r = await run(orc.id, 'set_preferences', args)
        expect(r.isError, JSON.stringify(args)).toBe(true)
        expect(r.text, JSON.stringify(args)).toMatch(/^Wrong arguments for centralu set_preferences: .+\. Nothing ran\.\n\n## set_preferences\n/)
      }
      expect(card(orc.id)).toBeUndefined()
      expect(updates.calls.filter((c) => c.startsWith('set'))).toEqual([])
    })
  })

  it('reports a part that could not be changed and still makes the rest (no update service on this host)', async () => {
    const agents = new Map<ToolName, AgentAdapter>([['claude', new CrossAdapter('claude') as unknown as AgentAdapter]])
    mgr.late.window.set(createRpcHandler(mgr, agents, { sleeper: mgr.sleeper }))
    const orc = await mgr.assistantSlot.assistant()
    const r = await run(orc.id, 'set_preferences', { idleSleepMinutes: 5, autoUpdate: false })
    expect(r.isError).toBeFalsy()
    expect(r.text).toContain('Idle sessions sleep after 5 minutes.')
    expect(r.text).toContain('Not changed: Automatic updates: Update checks are unavailable')
  })
})

describe('set_preferences: the way of typing and the folded groups (#1219, fourth slice)', () => {
  it('sets sending with Ctrl+Enter on and off at once, with no card, and says how a message is sent now', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const on = await run(orc.id, 'set_preferences', { sendWithModifierEnter: true })
    expect(on.isError).toBeFalsy()
    expect(on.text).toContain('send with Ctrl+Enter (Enter breaks the line)')
    expect((await prefs()).sendWithModifierEnter).toBe(true)
    expect(card(orc.id)).toBeUndefined()
    expect((await run(orc.id, 'set_preferences', { sendWithModifierEnter: false })).text).toContain('send with Enter')
    expect((await prefs()).sendWithModifierEnter).toBe(false)
  })

  it("folds and unfolds a session's children, keeping the groups the person folded and the order of the rest", async () => {
    const orc = await mgr.assistantSlot.assistant()
    await rpc('prefs.set', { patch: { foldedGroups: ['session:s-person', 'app:notes'] } })
    const folded = await run(orc.id, 'set_preferences', { foldedGroups: { fold: ['s-one', 's-two'] } })
    expect(folded.isError).toBeFalsy()
    expect(folded.text).toContain('4 sidebar groups folded')
    expect((await prefs()).foldedGroups).toEqual(['session:s-person', 'app:notes', 'session:s-one', 'session:s-two'])
    const unfolded = await run(orc.id, 'set_preferences', { foldedGroups: { unfold: ['s-one', 's-person'], fold: ['s-three'] } })
    expect(unfolded.text).toContain('3 sidebar groups folded')
    expect((await prefs()).foldedGroups).toEqual(['app:notes', 'session:s-two', 'session:s-three'])
    expect(card(orc.id)).toBeUndefined()
  })

  it('refuses an id that is no session id, changing nothing', async () => {
    const orc = await mgr.assistantSlot.assistant()
    await rpc('prefs.set', { patch: { foldedGroups: ['session:s-person'] } })
    const r = await run(orc.id, 'set_preferences', { foldedGroups: { fold: ['s-ok', '../x'] }, sendWithModifierEnter: true })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('"../x" is not a session id; sessions(action="find") names them.')
    expect((await prefs()).foldedGroups).toEqual(['session:s-person'])
    expect((await prefs()).sendWithModifierEnter).toBe(false)
  })
})

describe('apply_agent_versions', () => {
  it('restarts the idle sessions on the installed agent CLI at once and names the busy ones that stay', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const none = await run(orc.id, 'apply_agent_versions')
    expect(none.text).toBe('No session that has been quiet for a minute runs an older agent CLI than the one installed; nothing was restarted.')
    versions.answer({ restarted: ['s-a', 's-b'], busy: ['s-c'] })
    const r = await run(orc.id, 'apply_agent_versions')
    expect(r.isError).toBeFalsy()
    expect(r.text).toContain('Restarted 2 idle sessions on the installed agent CLI (s-a, s-b).')
    expect(r.text).toContain('1 session is busy and left as it is (s-c)')
    expect(versions.applied).toEqual(['applyNow keepQuiet', 'applyNow keepQuiet'])
    expect(card(orc.id)).toBeUndefined()
  })
})

describe('what set_preferences does not reach', () => {
  it('has no field for what stays with the person: an unknown or trust-changing setting is refused with the command help', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const before = await prefs()
    for (const args of [{ sessionTools: false }, { agentCeiling: 0 }, { agentDepth: 3 }, { themeMode: 'system' }, { textSize: 1.1 }, { accent: '#ff0000' }]) {
      const r = await run(orc.id, 'set_preferences', args)
      expect(r.isError, JSON.stringify(args)).toBe(true)
      expect(r.text, JSON.stringify(args)).toMatch(/^Wrong arguments for centralu set_preferences: .+\. Nothing ran\.\n\n## set_preferences\n/)
    }
    expect(await prefs()).toEqual(before)
  })

  it('says what it can change when there is nothing to change', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const r = await run(orc.id, 'set_preferences', {})
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/Nothing to change: give at least one of theme, page/)
  })
})

describe('who may run them', () => {
  it("are listed by the centralu tool's help, as its description says: the machine, archive and preferences commands are named", async () => {
    const orc = await mgr.assistantSlot.assistant()
    const help = (await mgr.assistantSlot.runCentraluTool(orc.id, 'centralu', { action: 'help' })).text
    for (const name of ['add_machine', 'install_machine', 'remove_machine', 'reconnect_machine', 'set_machine_auto_reconnect', 'set_machine_autostart', 'list_archive', 'restore_subagent_steps', 'archive_subagent_steps', 'delete_archived', 'delete_all_archived', 'get_preferences', 'set_preferences']) {
      expect(help, name).toContain(name)
    }
    const one = (await mgr.assistantSlot.runCentraluTool(orc.id, 'centralu', { action: 'help', args: { action: 'set_preferences' } })).text
    expect(one).toMatch(/^## set_preferences\n/)
    expect(one).toContain('Arguments:')
  })

  it('only the Assistant: commands of its centralu tool, which no other role is shown', () => {
    expectOnlyAssistantRuns(COMMANDS)
  })

  it("refuses an ordinary session's calls by name and through the centralu tool, and changes nothing", async () => {
    const dir = join(root, 'proj')
    mkdirSync(dir)
    const project = (await rpc('projects.add', { path: dir })) as { id: string }
    await rpc('projects.setTrusted', { projectId: project.id, trusted: true })
    const s = (await rpc('agents.createSession', { projectId: project.id, cwd: dir, tool: 'claude' })) as { id: string }
    const before = await prefs()
    for (const name of COMMANDS) {
      expect(await mgr.assistantSlot.runCentraluTool(s.id, 'centralu', { action: name, args: { page: '' } }), name).toMatchObject({ isError: true, text: expect.stringContaining('No tool "centralu" in Centralu') })
      expect(await mgr.assistantSlot.runCentraluTool(s.id, name, { page: '' }), name).toMatchObject({ isError: true, text: expect.stringContaining(`No tool "${name}" in Centralu`) })
    }
    expect(await prefs()).toEqual(before)
    expect(updates.calls).toEqual([])
  })
})

describe('a page and a theme of the person (#3653)', () => {
  const page = '<style>session-name { font-size: 15px }</style>'

  it('puts a page on by name and takes it off with an empty one, the theme untouched, and says what in it does nothing', async () => {
    writePage('Big names', page)
    windowSays = ['Line 14: key-cap is not a name of this Centralu, so it does nothing.']
    const orc = await mgr.assistantSlot.assistant()
    const on = await run(orc.id, 'set_preferences', { page: 'big names' })
    expect(on.text).toContain('Now: the page "Big names" is on')
    expect(on.text).toContain('Does nothing in "Big names":\n- "Line 14: key-cap is not a name of this Centralu, so it does nothing."')
    expect(await prefs()).toMatchObject({ pages: ['Big names'], themeDark: 'dark', themeMode: 'dark' })
    expect(announced).toContain('pages_changed')
    const off = await run(orc.id, 'set_preferences', { page: '' })
    expect(off.text).toBe("Now: no page is on: Centralu's own look.")
    expect(await prefs()).toMatchObject({ pages: [] })
  })

  it('a page is a file in the folder, named by its name or its path', async () => {
    writePage('Evening', themeText('Evening', 'dark'))
    const outside = join(root, 'Outside.html')
    writeFileSync(outside, page)
    const orc = await mgr.assistantSlot.assistant()
    expect((await run(orc.id, 'set_preferences', { page: join(pagesDir(), 'Evening.html') })).text).toContain('the theme "Evening" (dark) is on')
    const refused = await run(orc.id, 'set_preferences', { page: outside, sendWithModifierEnter: true })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain(`A new one is an HTML file in ${pagesDir()}.`)
    expect(readdirSync(pagesDir())).toEqual(['Evening.html'])
    expect(await prefs()).toMatchObject({ themeDark: 'Evening', sendWithModifierEnter: false })
  })

  it('says where a file lies and what in it does nothing, and says so when no window looked', async () => {
    writePage('Big names', page)
    const orc = await mgr.assistantSlot.assistant()
    expect((await run(orc.id, 'get_preferences', { page: 'Big names' })).text).toBe(`"Big names" is a page, not on. Its file: ${join(pagesDir(), 'Big names.html')}. Everything in "Big names" is used.`)
    windowSays = null
    expect((await run(orc.id, 'get_preferences', { page: 'Big names' })).text).toContain('No Centralu window answered, so nobody has looked')
    expect((await run(orc.id, 'get_preferences', { page: 'nope' })).isError).toBe(true)
  })

  it('removes a file without losing it, and what showed it goes back to ours', async () => {
    writePage('Serif', page)
    const orc = await mgr.assistantSlot.assistant()
    await run(orc.id, 'set_preferences', { page: 'Serif' })
    const r = await run(orc.id, 'set_preferences', { deletePage: 'Serif' })
    expect(r.text).toMatch(/^Removed "Serif"; its file is kept at .*\.removed.* It was on; Centralu's own look shows now\.$/)
    expect(await prefs()).toMatchObject({ pages: [] })
    expect(readdirSync(pagesDir())).toEqual(['.removed'])
    expect((await run(orc.id, 'set_preferences', { deletePage: 'dark' })).text).toContain('only a file of the person can be removed')
  })

  it('tells how to write one, every name and value from the lists the window uses', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const guide = async (area: string) => (await run(orc.id, 'get_preferences', { guide: area })).text
    expect(await guide('page')).toContain(`Write one HTML file into ${pagesDir()}`)
    expect(await guide('sidebar')).toContain('session-row [session, name, project, agent, state')
    expect(await guide('theme')).toContain('--color-line-chrome: Lines, Window line')
  })
})

describe('the models for started agents (#1978)', () => {
  it('sets the model for a difficulty, merges with what is saved, and clears one with null', async () => {
    const orc = await mgr.assistantSlot.assistant()
    await run(orc.id, 'set_preferences', { agentModels: { claude: { heavy: { model: 'opus', effort: 'high' } } } })
    const r = await run(orc.id, 'set_preferences', { agentModels: { claude: { light: { model: 'haiku' } } } })
    expect(r.text).toContain('"claude" heavy: "opus" ("high")')
    expect(await prefs()).toMatchObject({ agentModels: { claude: { heavy: { model: 'opus', effort: 'high' }, light: { model: 'haiku' } } } })
    await run(orc.id, 'set_preferences', { agentModels: { claude: { heavy: null } } })
    expect(((await prefs()) as { agentModels: { claude: object } }).agentModels.claude).toEqual({ light: { model: 'haiku' } })
  })

  it('refuses a tool that is not on this computer; a model or effort outside the tool\'s list is saved as typed, with a note; clearing what was never set leaves no entry', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const unknown = await run(orc.id, 'set_preferences', { agentModels: { codex: { standard: { model: 'gpt-5' } } } })
    expect(unknown.isError).toBe(true)
    expect(unknown.text).toContain('"codex" is not an agent CLI on this computer')
    expect(unknown.text).not.toMatch(/Nothing changed: Nothing changed/)
    claude.listModels = async () => [{ id: 'opus', label: 'Opus', efforts: ['low', 'high'], defaultEffort: null, tiers: [], resolved: 'claude-opus-5-5' }]
    const newer = await run(orc.id, 'set_preferences', { agentModels: { claude: { heavy: { model: 'opus-next' } } } })
    expect(newer.isError).toBeFalsy()
    expect(newer.text).toContain(`Note: "opus-next" is not in claude's current list (agent_models); saved as typed.`)
    expect(await prefs()).toMatchObject({ agentModels: { claude: { heavy: { model: 'opus-next' } } } })
    const badEffort = await run(orc.id, 'set_preferences', { agentModels: { claude: { heavy: { model: 'opus', effort: 'max' } } } })
    expect(badEffort.text).toContain('Note: "max" is not in the current efforts of "opus" ("low", "high"); saved as typed.')
    expect(await prefs()).toMatchObject({ agentModels: { claude: { heavy: { model: 'opus', effort: 'max' } } } })
    const inList = await run(orc.id, 'set_preferences', { agentModels: { claude: { heavy: { model: 'opus', effort: 'low' } } } })
    expect(inList.text).not.toContain('Note:')
    const pinned = await run(orc.id, 'set_preferences', { agentModels: { claude: { heavy: { model: 'claude-opus-5-5', effort: 'low' } } } })
    expect(pinned.text).not.toContain('Note:')
    expect((await run(orc.id, 'set_preferences', { agentModels: { claude: { heavy: { model: ' ' } } } })).isError).toBe(true)
    await run(orc.id, 'set_preferences', { agentModels: { claude: { heavy: null } } })
    expect((await prefs()).agentModels).toEqual({})
    await run(orc.id, 'set_preferences', { agentModels: { claude: { light: null } }, sendWithModifierEnter: true })
    expect((await prefs()).agentModels).toEqual({})
  })
})

answersGolden(() => mgr, './preferences-commands.answers.golden.txt')
