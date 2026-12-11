/** What the limited credential may call (#1405, docs/security-boundaries/credentials.md "Who holds full power") */
import { describe, expect, it } from 'vitest'
import { RpcMethods } from '@cc/protocol'
import { conditionalRight, limitedRefusal, limitedRight, type RightsHost } from './method-rights.js'
import { DECLARATIONS, METHOD_RIGHTS } from '../rpc.js'

describe('the method classification (#1405)', () => {
  it('has a declaration for every RPC method the protocol has, exactly one, and nothing else', () => {
    expect(DECLARATIONS.map((d) => d.method).sort()).toEqual(Object.keys(RpcMethods).sort())
  })

  it('judges from the table it is given, and nothing else', () => {
    const table = new Map([['sessions.list', 'window' as const]])
    expect(limitedRight(table, 'sessions.list', {})).toBe('window')
    expect(limitedRight(new Map(), 'sessions.list', {})).toBe('unknown')
    expect(limitedRefusal(new Map(), 'sessions.list', {})?.rights).toBe('unknown')
    expect(conditionalRight(METHOD_RIGHTS, 'prefs.set')).toBe(true)
    expect(conditionalRight(new Map(), 'prefs.set')).toBe(false)
    expect(conditionalRight(METHOD_RIGHTS, 'sessions.list')).toBe(false)
  })

  it('keeps every permanent deletion, trust change and install behind the person', () => {
    const asks = [
      'trash.purge',
      'trash.purgeRuns',
      'trash.purgeSubagentSteps',
      'trash.empty',
      'agents.deleteSession',
      'agents.deleteAssistantSkill',
      'projects.delete',
      'projects.add',
      'projects.create',
      'projects.setTrusted',
      'projects.setCommands',
      'projects.setWorktreeSetup',
      'apps.remove',
      'machines.add',
      'machines.remove',
      'machines.install',
      'machines.update',
      'machines.rollback',
      'machines.uninstall',
      'machines.autostart',
      'machines.acceptVersions',
      // Asks with no host state to read; runs only while Automatic updates are on and the host is idle (below)
      'updates.apply',
    ]
    for (const m of asks) expect(limitedRight(METHOD_RIGHTS, m, {}), m).toBe('asks')
  })

  /*
   * The window's handoff (R4, Fable r9 H1) may archive the original, and the successor takes a preset its params do not carry,
   * so it asks without reading them: everyday, or a rule on its params, would let a limited caller hand off a session under the
   * default preset and keep the original with no card
   */
  it('asks for every handoff, whatever its params say', () => {
    expect(DECLARATIONS.find((d) => d.method === 'agents.handoff')?.rights).toBe('asks')
    expect(conditionalRight(METHOD_RIGHTS, 'agents.handoff')).toBe(false)
    expect(limitedRight(METHOD_RIGHTS, 'agents.handoff', { sessionId: 's1', tool: 'claude', deleteOld: false })).toBe('asks')
  })

  it("keeps the owner's orchestration calls everyday (owner, 2026-10-21)", () => {
    for (const m of ['agents.createSession', 'agents.send', 'sessions.rename', 'sessions.list', 'agents.listExternalSessions', 'agents.setSleepPolicy', 'trash.list'])
      expect(limitedRight(METHOD_RIGHTS, m, { projectId: 'p1', tool: 'claude' }), m).toBe('everyday')
  })

  it("never lets the limited credential answer the person's cards or speak as a hub or a bridge", () => {
    for (const m of ['agents.respondApproval', 'agents.answerQuestion', 'updates.answerApply', 'updates.reportApply', 'agents.resolveMcpProposal', 'agents.resolveSkillProposal'])
      expect(limitedRight(METHOD_RIGHTS, m, {}), m).toBe('window')
    // #1970: a program of this user must not be able to plant a system end
    expect(limitedRight(METHOD_RIGHTS, 'host.systemEnding', {})).toBe('window')
    for (const m of ['host.hubOffer', 'host.setHubAuto', 'host.readSession', 'host.apps', 'host.appCall', 'host.appCancel', 'host.appNotice', 'host.mail', 'host.mailRows', 'host.mailMove']) expect(limitedRight(METHOD_RIGHTS, m, {}), m).toBe('link')
    for (const m of ['assistant.tool', 'assistant.tools']) expect(limitedRight(METHOD_RIGHTS, m, {}), m).toBe('bridge')
  })

  it("never lets the limited credential read or write the person's mail: every mail.* call is the window's (#1347)", () => {
    const mail = Object.keys(RpcMethods).filter((m) => m.startsWith('mail.'))
    expect(mail.length).toBeGreaterThan(0)
    for (const m of mail) expect(limitedRight(METHOD_RIGHTS, m, {}), m).toBe('window')
  })

  it('asks when the parameters widen, runs when they narrow, and asks for parameters it cannot read', () => {
    const cases: [string, unknown, 'asks' | 'everyday'][] = [
      ['agents.createSession', { permissionPreset: 'auto' }, 'asks'],
      ['agents.createSession', { permissionPreset: 'ask' }, 'everyday'],
      ['agents.createSession', {}, 'everyday'],
      ['agents.createSession', { permissionPreset: 7 }, 'asks'],
      // A value this build does not know (an older build's `safe` or `normal`, or a newer one's) asks: fail closed
      ['agents.createSession', { permissionPreset: 'normal' }, 'asks'],
      ['agents.createSession', { permissionPreset: 'safe' }, 'asks'],
      ['agents.createSession', { projectId: 'p1', fromHub: { callerPreset: 'auto' } }, 'asks'],
      ['agents.createSession', { projectId: 'p1', fromHub: { callerPreset: 'ask' } }, 'asks'],
      ['agents.updateSettings', { sessionId: 's1', permissionPreset: 'auto' }, 'asks'],
      ['agents.updateSettings', { sessionId: 's1', permissionPreset: 'safe' }, 'asks'],
      ['agents.updateSettings', { sessionId: 's1', permissionPreset: 'ask' }, 'everyday'],
      ['agents.updateSettings', { sessionId: 's1', model: 'm' }, 'everyday'],
      // A hand is a hub's to name (#2749)
      ['agents.updateSettings', { sessionId: 's1', model: 'm', by: 'assistant' }, 'asks'],
      ['agents.updateSettings', { sessionId: 's1', model: 'm', bySession: 's2' }, 'asks'],
      ['apps.setOff', { off: true }, 'everyday'],
      ['apps.setOff', { off: false }, 'asks'],
      ['apps.setOff', {}, 'asks'],
      ['updates.setAuto', { enabled: true }, 'asks'],
      ['updates.setAuto', { enabled: false }, 'everyday'],
      ['updates.setAutoApply', { enabled: true }, 'asks'],
      ['machines.hubAuto', { machineId: 'm1' }, 'everyday'],
      // Turning a machine's hub-auto switch on or off asks nothing (owner decision 2026-11-05)
      ['machines.hubAuto', { machineId: 'm1', allowed: true }, 'everyday'],
      ['machines.hubAuto', { machineId: 'm1', allowed: false }, 'everyday'],
      ['prefs.set', { patch: { textSize: 14 } }, 'everyday'],
      ['prefs.set', { patch: { agentDepth: 3 } }, 'asks'],
      ['prefs.set', { patch: { agentDepth: 2, hubAuto: true } }, 'asks'],
      ['prefs.set', { patch: { hubAuto: true } }, 'everyday'],
      ['prefs.set', { patch: { hubAuto: false } }, 'everyday'],
      ['prefs.set', { patch: { notifyPolicy: { approval: false } } }, 'asks'],
      ['prefs.set', { patch: { notifyPolicy: { sound: false } } }, 'asks'],
      ['prefs.set', { patch: { notifyPolicy: { done: false } } }, 'everyday'],
      ['prefs.set', null, 'everyday'],
    ]
    for (const [m, p, want] of cases) expect(limitedRight(METHOD_RIGHTS, m, p), `${m} ${JSON.stringify(p)}`).toBe(want)
  })

  // #1508 (owner, 2026-10-24): the hub's automatic updates cover a linked machine's catch-up to the hub's version, and nothing more
  it("runs an idle update of a machine that follows the hub's version, and asks for every other update or machine change", () => {
    const follows = { followsHub: (id: string) => id === 'm1', updateAtRest: () => false, changeRefused: () => true }
    const cases: [string, unknown, RightsHost | null, 'asks' | 'everyday'][] = [
      ['machines.update', { machineId: 'm1', when: 'idle' }, follows, 'everyday'],
      // No `when` is `idle`, the default
      ['machines.update', { machineId: 'm1' }, follows, 'everyday'],
      // `now` stops what runs there
      ['machines.update', { machineId: 'm1', when: 'now' }, follows, 'asks'],
      ['machines.update', { machineId: 'm1', when: 'later' }, follows, 'asks'],
      // Automatic updates off, the machine on the hub's version or newer, or not linked: followsHub says no
      ['machines.update', { machineId: 'm2' }, follows, 'asks'],
      ['machines.update', { machineId: 7 }, follows, 'asks'],
      ['machines.update', {}, follows, 'asks'],
      // A host that gives no state asks
      ['machines.update', { machineId: 'm1' }, null, 'asks'],
      ['machines.rollback', { machineId: 'm1' }, follows, 'asks'],
      ['machines.uninstall', { machineId: 'm1' }, follows, 'asks'],
      ['machines.install', { machineId: 'm1' }, follows, 'asks'],
      ['machines.acceptVersions', { machineId: 'm1' }, follows, 'asks'],
    ]
    for (const [m, p, host, want] of cases) expect(limitedRight(METHOD_RIGHTS, m, p, host), `${m} ${JSON.stringify(p)} ${host ? 'follows' : 'no host'}`).toBe(want)
    expect(limitedRefusal(METHOD_RIGHTS, 'machines.update', { machineId: 'm1' }, follows)).toBeNull()
    expect(limitedRefusal(METHOD_RIGHTS, 'machines.update', { machineId: 'm1' })?.rights).toBe('asks')
  })

  // #1509 (owner, 2026-10-24): applying asks unless the person's Automatic updates are on and the host is idle; the host would do it itself then
  it('runs updates.apply while Automatic updates are on and the host is idle, and asks otherwise', () => {
    const rest = (atRest: boolean): RightsHost => ({ followsHub: () => false, updateAtRest: () => atRest, changeRefused: () => true })
    expect(limitedRight(METHOD_RIGHTS, 'updates.apply', {}, rest(true))).toBe('everyday')
    expect(limitedRight(METHOD_RIGHTS, 'updates.apply', {}, rest(false))).toBe('asks')
    // A host that gives no state asks
    expect(limitedRight(METHOD_RIGHTS, 'updates.apply', {}, null)).toBe('asks')
    expect(limitedRight(METHOD_RIGHTS, 'updates.apply', {})).toBe('asks')
    expect(limitedRefusal(METHOD_RIGHTS, 'updates.apply', {}, rest(true))).toBeNull()
    expect(limitedRefusal(METHOD_RIGHTS, 'updates.apply', {}, rest(false))?.rights).toBe('asks')
    // Turning the switch on stays the person's: this is the apply, not the setting
    expect(limitedRight(METHOD_RIGHTS, 'updates.setAutoApply', { enabled: true }, rest(true))).toBe('asks')
    expect(limitedRight(METHOD_RIGHTS, 'updates.setAuto', { enabled: true }, rest(true))).toBe('asks')
  })

  // Owner 2026-12-11 and 2026-12-12 (#2749): how a session runs is changed only from above it, never by itself; the role table decides
  it("refuses a session's credential a change of how a session runs unless the role table puts it above, and nothing else", () => {
    // s1 started s2; nothing started s3
    const above = new Set(['s1>s2'])
    const host: RightsHost = { followsHub: () => false, updateAtRest: () => false, changeRefused: (caller, target) => !above.has(`${caller}>${target}`) }
    const right = (m: string, params: unknown, session?: string, h: RightsHost | null = host) => limitedRight(METHOD_RIGHTS, m, params, h, session)
    const set = (params: unknown, session?: string, h?: RightsHost | null) => right('agents.updateSettings', params, session, h)
    for (const field of [{ model: 'm' }, { effort: 'high' }, { serviceTier: 'fast' }, { verbosity: 'low' }, { model: null }]) {
      expect(set({ sessionId: 's1', ...field }, 's1'), `own ${JSON.stringify(field)}`).toBe('own')
      expect(set({ sessionId: 's3', ...field }, 's1'), `not below ${JSON.stringify(field)}`).toBe('own')
      expect(set({ sessionId: 's2', ...field }, 's1'), `below ${JSON.stringify(field)}`).toBe('everyday')
    }
    expect(right('agents.switchTool', { sessionId: 's1', tool: 'codex' }, 's1')).toBe('own')
    expect(right('agents.switchTool', { sessionId: 's3', tool: 'codex' }, 's1')).toBe('own')
    expect(right('agents.switchTool', { sessionId: 's2', tool: 'codex' }, 's1')).toBe('everyday')
    expect(limitedRefusal(METHOD_RIGHTS, 'agents.updateSettings', { sessionId: 's3', model: 'm' }, host, 's1')?.message).toBe(
      "agents.updateSettings is refused to a session's credential when it sets the model, effort, service tier or verbosity of its own session or one not below it: only a session above it changes those",
    )
    // With no host to read the table, every such change is refused; what is not how it runs is not this rule's
    expect(set({ sessionId: 's2', model: 'm' }, 's1', null)).toBe('own')
    expect(set({ sessionId: 's1', verbosity: 'low' }, 's1')).toBe('everyday')
    expect(set({ sessionId: 's1', permissionPreset: 'auto' }, 's1')).toBe('asks')
    // Not a session's credential (a script's, or a window's): the rule does not apply
    expect(set({ sessionId: 's3', model: 'm' })).toBe('everyday')
    expect(right('agents.switchTool', { sessionId: 's3', tool: 'codex' })).toBe('everyday')
    expect(limitedRight(METHOD_RIGHTS, 'agents.send', { sessionId: 's1', model: 'm' }, host, 's1')).toBe('everyday')
  })

  it('refuses a name that is not a method, including one from the object prototype', () => {
    for (const m of ['nope', 'constructor', '__proto__', 'toString']) {
      expect(limitedRight(METHOD_RIGHTS, m, {}), m).toBe('unknown')
      expect(limitedRefusal(METHOD_RIGHTS, m, {})?.rights).toBe('unknown')
    }
    expect(limitedRefusal(METHOD_RIGHTS, 'sessions.list', {})).toBeNull()
  })
})
