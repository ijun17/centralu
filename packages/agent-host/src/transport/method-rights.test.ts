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
      'trash.deleteWorktree',
      'agents.deleteSession',
      'agents.deleteAssistantSkill',
      'projects.delete',
      'projects.add',
      'projects.create',
      'projects.setTrusted',
      'projects.setCommands',
      'projects.setWorktreeSetup',
      'machines.add',
      'machines.remove',
      'machines.install',
      'machines.update',
      'machines.rollback',
      'machines.uninstall',
      'machines.autostart',
      'updates.apply',
    ]
    for (const m of asks) expect(limitedRight(METHOD_RIGHTS, m, {}), m).toBe('asks')
  })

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
    expect(limitedRight(METHOD_RIGHTS, 'host.systemEnding', {})).toBe('window')
    for (const m of ['host.hubOffer', 'host.readSession', 'host.apps', 'host.appCall', 'host.appCancel', 'host.appNotice', 'host.mail', 'host.mailRows', 'host.mailMove']) expect(limitedRight(METHOD_RIGHTS, m, {}), m).toBe('link')
    for (const m of ['assistant.tool', 'assistant.tools']) expect(limitedRight(METHOD_RIGHTS, m, {}), m).toBe('bridge')
  })

  it('asks the same right for marking a stop as seen as for Done', () => {
    for (const m of ['sessions.markRead', 'sessions.clearError']) expect(limitedRight(METHOD_RIGHTS, m, {}), m).toBe('window')
  })

  it("asks the same right for agents.switchTool on the Assistant's session as for assistant.configure", () => {
    const host: RightsHost = { followsHub: () => false, updateAtRest: () => false, changeRefused: () => false, ordinarySession: (id) => id === 's1' }
    const right = (sessionId: string, h: RightsHost | null = host) => limitedRight(METHOD_RIGHTS, 'agents.switchTool', { sessionId, tool: 'codex' }, h)
    expect(right('a1')).toBe(limitedRight(METHOD_RIGHTS, 'assistant.configure', { tool: 'codex' }))
    expect(right('a1', null)).toBe('window')
    expect(right('s1')).toBe('everyday')
    expect(right('gone')).toBe('window')
    expect(limitedRefusal(METHOD_RIGHTS, 'agents.switchTool', { sessionId: 'a1', tool: 'codex' }, host)?.message).toContain("when it names an Assistant's session, or one that is not listed")
  })

  it("never lets the limited credential choose a project's folder, which keeps the project's trust (#3331)", () => {
    expect(limitedRight(METHOD_RIGHTS, 'projects.setFolder', { projectId: 'p1', path: '/tmp/other' })).toBe('window')
  })

  it("never lets the limited credential choose the tool of the person's Assistant or read what a session gave a tool (#2807, #1129)", () => {
    for (const m of ['assistant.configure', 'messages.toolInput']) expect(limitedRight(METHOD_RIGHTS, m, {}), m).toBe('window')
  })

  it('never lets the limited credential allow, list or revoke the programs of the person (#3385)', () => {
    for (const m of ['programs.list', 'programs.allow', 'programs.revoke']) expect(limitedRight(METHOD_RIGHTS, m, {}), m).toBe('window')
  })

  it("never lets the limited credential read or write the person's mail: every mail.* call is the window's (#1347)", () => {
    const mail = Object.keys(RpcMethods).filter((m) => m.startsWith('mail.'))
    expect(mail.length).toBeGreaterThan(0)
    for (const m of mail) expect(limitedRight(METHOD_RIGHTS, m, {}), m).toBe('window')
  })

  it('never lets the limited credential make, change or run a schedule (#3607)', () => {
    for (const m of ['schedules.save', 'schedules.act']) expect(limitedRight(METHOD_RIGHTS, m, {}), m).toBe('window')
  })

  it('asks when the parameters widen, runs when they narrow, and asks for parameters it cannot read', () => {
    const cases: [string, unknown, 'asks' | 'everyday'][] = [
      ['agents.createSession', {}, 'everyday'],
      ['agents.createSession', { projectId: 'p1', fromHub: { callerPreset: 'auto' } }, 'asks'],
      ['agents.createSession', { projectId: 'p1', fromHub: {} }, 'asks'],
      ['agents.createSession', { projectId: 'p1', handoff: { from: 'n', note: 'n', fromSessionId: 's1' } }, 'asks'],
      ['agents.createSession', { projectId: 'p1', handoff: { from: 'n', note: 'n' } }, 'everyday'],
      ['agents.updateSettings', { sessionId: 's1', model: 'm' }, 'everyday'],
      ['agents.updateSettings', { sessionId: 's1', model: 'm', by: 'assistant' }, 'asks'],
      ['agents.updateSettings', { sessionId: 's1', model: 'm', bySession: 's2' }, 'asks'],
      ['miniapps.setOff', { off: true }, 'everyday'],
      ['miniapps.setOff', { off: false }, 'asks'],
      ['miniapps.setOff', {}, 'asks'],
      ['miniapps.setUsedIn', { projects: ['p1'] }, 'asks'],
      ['miniapps.setUsedIn', { projects: [] }, 'everyday'],
      ['miniapps.setUsedIn', {}, 'asks'],
      ['updates.setAuto', { enabled: true }, 'asks'],
      ['updates.setAuto', { enabled: false }, 'everyday'],
      ['updates.setAutoApply', { enabled: true }, 'asks'],
      ['agents.setAutoApplyVersions', { enabled: true }, 'asks'],
      ['agents.setAutoApplyVersions', { enabled: false }, 'everyday'],
      ['prefs.set', { patch: { textSize: 14 } }, 'everyday'],
      ['prefs.set', { patch: { updateAgentClis: true } }, 'asks'],
      ['prefs.set', { patch: { updateAgentClis: false } }, 'everyday'],
      ['prefs.set', { patch: { textSize: 14, sleepAfterMinutes: 30, updateAgentClis: true } }, 'asks'],
      ['prefs.set', { patch: { textSize: 14, sleepAfterMinutes: 30, updateAgentClis: false } }, 'everyday'],
      ['prefs.set', { patch: { agentDepth: 3 } }, 'asks'],
      ['prefs.set', { patch: { notifyPolicy: { approval: false } } }, 'asks'],
      ['prefs.set', { patch: { notifyPolicy: { sound: false } } }, 'asks'],
      ['prefs.set', { patch: { notifyPolicy: { done: false } } }, 'everyday'],
      ['prefs.set', null, 'everyday'],
    ]
    for (const [m, p, want] of cases) expect(limitedRight(METHOD_RIGHTS, m, p), `${m} ${JSON.stringify(p)}`).toBe(want)
  })

  it("runs an idle update of a machine that follows the hub's version, and asks for every other update or machine change", () => {
    const follows = { followsHub: (id: string) => id === 'm1', updateAtRest: () => false, changeRefused: () => true, ordinarySession: () => true }
    const cases: [string, unknown, RightsHost | null, 'asks' | 'everyday'][] = [
      ['machines.update', { machineId: 'm1', when: 'idle' }, follows, 'everyday'],
      ['machines.update', { machineId: 'm1' }, follows, 'everyday'],
      ['machines.update', { machineId: 'm1', when: 'now' }, follows, 'asks'],
      ['machines.update', { machineId: 'm1', when: 'later' }, follows, 'asks'],
      ['machines.update', { machineId: 'm2' }, follows, 'asks'],
      ['machines.update', { machineId: 7 }, follows, 'asks'],
      ['machines.update', {}, follows, 'asks'],
      ['machines.update', { machineId: 'm1' }, null, 'asks'],
      ['machines.rollback', { machineId: 'm1' }, follows, 'asks'],
      ['machines.uninstall', { machineId: 'm1' }, follows, 'asks'],
      ['machines.install', { machineId: 'm1' }, follows, 'asks'],
    ]
    for (const [m, p, host, want] of cases) expect(limitedRight(METHOD_RIGHTS, m, p, host), `${m} ${JSON.stringify(p)} ${host ? 'follows' : 'no host'}`).toBe(want)
    expect(limitedRefusal(METHOD_RIGHTS, 'machines.update', { machineId: 'm1' }, follows)).toBeNull()
    expect(limitedRefusal(METHOD_RIGHTS, 'machines.update', { machineId: 'm1' })?.rights).toBe('asks')
  })

  it('runs updates.apply while Automatic updates are on and the host is idle, and asks otherwise', () => {
    const rest = (atRest: boolean): RightsHost => ({ followsHub: () => false, updateAtRest: () => atRest, changeRefused: () => true, ordinarySession: () => true })
    expect(limitedRight(METHOD_RIGHTS, 'updates.apply', {}, rest(true))).toBe('everyday')
    expect(limitedRight(METHOD_RIGHTS, 'updates.apply', {}, rest(false))).toBe('asks')
    expect(limitedRight(METHOD_RIGHTS, 'updates.apply', {}, null)).toBe('asks')
    expect(limitedRight(METHOD_RIGHTS, 'updates.apply', {})).toBe('asks')
    expect(limitedRefusal(METHOD_RIGHTS, 'updates.apply', {}, rest(true))).toBeNull()
    expect(limitedRefusal(METHOD_RIGHTS, 'updates.apply', {}, rest(false))?.rights).toBe('asks')
    expect(limitedRight(METHOD_RIGHTS, 'updates.setAutoApply', { enabled: true }, rest(true))).toBe('asks')
    expect(limitedRight(METHOD_RIGHTS, 'updates.setAuto', { enabled: true }, rest(true))).toBe('asks')
  })

  it("refuses a session's credential a change of how a session runs unless the role table puts it above, and nothing else", () => {
    const above = new Set(['s1>s2'])
    const host: RightsHost = { followsHub: () => false, updateAtRest: () => false, changeRefused: (caller, target) => !above.has(`${caller}>${target}`), ordinarySession: () => true }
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
    expect(set({ sessionId: 's2', model: 'm' }, 's1', null)).toBe('own')
    expect(set({ sessionId: 's1', by: 'assistant' }, 's1')).toBe('asks')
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
