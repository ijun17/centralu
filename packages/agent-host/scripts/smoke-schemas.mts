import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execSync } from 'node:child_process'
import { openHost, removeTemp } from './host-client.mjs'
import { RpcMethods, type RpcMethodName } from '@cc/protocol'

const cwd = mkdtempSync(join(tmpdir(), 'cc-schema-'))
execSync('git init -q && git commit -q --allow-empty -m init', { cwd })
writeFileSync(join(cwd, 'a.txt'), 'hello\n')

const data = mkdtempSync(join(tmpdir(), 'cc-schema-data-'))
const client = await openHost({ timeoutMs: 30000, env: { CC_DATA_DIR: data } })
const { call: rpc } = client

const project = (await rpc('projects.add', { path: cwd })) as { id: string }
const session = (await rpc('agents.createSession', {
  projectId: project.id,
  cwd,
  tool: 'claude',
  permissionPreset: 'ask',
})) as { id: string }
const term = (await rpc('terminal.create', { projectId: project.id, cols: 80, rows: 24 })) as { terminalId: string }

const P = project.id
const S = session.id
const T = term.terminalId

const CASES: Partial<Record<RpcMethodName, unknown>> = {
  'projects.list': {},
  'requests.list': {},
  'projects.add': { path: cwd },
  'projects.reorder': { orderedIds: [P] },
  'projects.setCommands': { projectId: P, commands: [{ command: 'echo for the check' }] },
  'projects.gitStatus': { projectId: P },
  'sessions.list': {},
  'sessions.reorder': { projectId: P, orderedIds: [S] },
  'messages.load': { sessionId: S, limit: 10 },
  'agents.detect': {},
  'agents.capabilities': { tool: 'claude' },
  'agents.models': { tool: 'claude' },
  'agents.usage': { tool: 'claude' },
  'agents.account': { tool: 'claude' },
  'agents.commands': { sessionId: S },
  'agents.listExternalSessions': { projectId: P, tool: 'claude', limit: 3 },
  'agents.switchTool': { sessionId: S, tool: 'claude' },
  'agents.updateSettings': { sessionId: S, model: null, effort: null, permissionPreset: 'ask' },
  'sessions.rename': { sessionId: S, name: 'for the check' },
  'sessions.setStarred': { sessionId: S, starred: true },
  'sessions.markRead': { sessionId: S, seq: 0 },
  'agents.interrupt': { sessionId: S },
  'agents.clearBackgroundTasks': { sessionId: S },
  'agents.resumeSession': { sessionId: S },
  'assistant.get': {},
  'assistant.tools': {},
  'grid.get': { tagged: true },
  'grid.set': { panels: [{ kind: 'session', sessionId: S }], sessionIds: [S] },
  'workspace.save': { layout: { focusedSessionId: S } },
  'workspace.load': {},
  'approvals.rules': {},
  'trash.list': {},
  'files.search': { projectId: P, query: 'a' },
  'fs.listDir': { projectId: P, path: '' },
  'fs.readFile': { projectId: P, path: 'a.txt' },
  'fs.exists': { projectId: P, paths: ['a.txt'] },
  'git.status': { projectId: P },
  'git.log': { projectId: P, limit: 5 },
  'git.branches': { projectId: P },
  'git.diff': { projectId: P, path: 'a.txt' },
  'git.stage': { projectId: P, paths: ['a.txt'] },
  'messages.search': { query: 'x', limit: 5 },
  'terminal.list': { projectId: P },
  'terminal.input': { terminalId: T, data: '\n' },
  'terminal.resize': { terminalId: T, cols: 80, rows: 24 },
  'terminal.restart': { terminalId: T, cols: 80, rows: 24 },
  'agents.createSession': { projectId: P, cwd, tool: 'claude', permissionPreset: 'ask' },
  'git.commit': { projectId: P, message: 'commit for the check' },
  'git.checkout': { projectId: P, branch: 'main', dryRun: true },
  'git.push': { projectId: P },
  'attachments.save': { sessionId: S, name: 'a.txt', mime: 'text/plain', dataBase64: 'aGk=' },
  'approvals.deleteRule': { id: 999999 },
  'agents.send': { sessionId: S, text: 'hi' },
  'apps.errors': { appId: 'no-such-app', projectId: P },
  'apps.inlineViews': { sessionId: S },
  'apps.permissions': { appId: 'no-such-app', projectId: P },
  'apps.forgetPermission': { appId: 'no-such-app', projectId: P, capability: 'agent:claude' },
  'apps.usage': { appId: 'no-such-app', projectId: P },
  'agents.mcpProposals': {},
  'agents.skillProposals': {},
  'agents.assistantSkills': {},
  'agents.sleepPolicy': {},
  'agents.versions': {},
  'agents.archiveLosses': { sessionId: S },
  'agents.worktreeStatus': { sessionId: S },
  'usage.history': { from: '2020-01-01T00:00:00Z', to: '2100-01-01T00:00:00Z', groupBy: 'day', by: 'tool' },
  'subagents.usage': {},
  'assistant.peek': {},
  'git.ignoredEntries': { projectId: P },
  'projects.inspect': { path: cwd },
  'projects.origin': { projectId: P },
  'projects.deleteOutlook': { projectId: P },
  'processes.strays': {},
  'commands.state': { projectId: P },
  'apps.list': {},
  'apps.runs': { appId: 'no-such-app', projectId: P },
  'apps.reach': { sessionId: S, appId: 'no-such-app', projectId: P },
  'updates.status': {},
  'machines.list': {},
  'machines.sshHosts': {},
  'host.activity': {},
  'host.sessions': {},
  'host.hubAuto': {},
  'host.readSession': { sessionId: S },
  'host.recall': { query: 'the check' },
  'mail.inbox': {},
  'prefs.get': {},
  'themes.list': {},
  'projects.setWorktreeSetup': { projectId: P, setup: null },
  'assistant.configure': { tool: 'claude' },
  'git.cancel': { projectId: P },
  'fs.resolve': { projectId: P, path: 'a.txt' },
  'agents.exportHandoffRecord': { sessionId: S },
  'themes.resolve': { id: 'no-such-theme' },
  'prefs.set': { patch: {} },
  'agents.setAutoApplyVersions': { enabled: false },
  'agents.setSleepPolicy': { afterMinutes: null },
  'projects.createPreview': { name: 'check' },
  'agents.autoCompact': { sessionId: S },
  'host.setHubAuto': { allowed: false },
  'updates.setAuto': { enabled: false },
  'updates.setAutoApply': { enabled: false },
  'projects.setTrusted': { projectId: P, trusted: true },
}

const skipped = (why: string, methods: string[]) => Object.fromEntries(methods.map((m) => [m, why]))

const SKIP: Record<string, string> = {
  ...skipped('needs a linked machine, which a headless host does not have (machines.test.ts, links-*.test.ts)', [
    ...['add', 'probe', 'remove', 'reconnect', 'disconnect', 'setAutoReconnect', 'setConnect', 'need', 'acceptVersions', 'install', 'update', 'cancelUpdate', 'rollback', 'uninstall', 'autostart', 'activity', 'hubAuto'].map((m) => `machines.${m}`),
    'host.hubOffer',
  ]),
  ...skipped('installs, signs in, updates, or ends the host, an agent tool or a process for real', [
    'agents.installTool', 'agents.cancelInstallTool', 'agents.signIn', 'agents.signInWithKey', 'agents.cancelSignIn', 'agents.applyVersions', 'updates.apply', 'updates.answerApply', 'updates.reportApply', 'host.stop', 'host.handover', 'processes.stop', 'commands.stop',
  ]),
  ...skipped('destructive, or writes outside the temporary store', [
    'agents.archiveIfAtRest', 'agents.deleteAssistantSkill', 'trash.purgeRuns', 'trash.purgeSubagentSteps', 'trash.restoreSubagentSteps', 'fs.move', 'fs.importFile', 'projects.delete', 'projects.create', 'worktrees.createManager', 'worktrees.setTrunk', 'themes.save', 'themes.import',
  ]),
  ...skipped('needs something that does not exist here: a pending proposal, a running task, a failed turn, an image, a subagent run, a running command, an open mini app view, a shared mini app, a consent, a mail thread', [
    'agents.resolveMcpProposal', 'agents.resolveSkillProposal', 'agents.stopBackgroundTask', 'messages.image', 'sessions.clearError', 'messages.subagent', 'messages.subagentTrashed', 'trash.readRun', 'subagents.trash', 'commands.log', 'commands.resize', 'apps.viewFrame', 'apps.recoverView', 'apps.readResource', 'apps.invoke', 'apps.restart', 'host.send',
    ...['thread', 'reply', 'close', 'reassign', 'unblock', 'held', 'resume', 'wake'].map((m) => `mail.${m}`),
  ]),
  'fs.watch': 'a stream of changes, not a call with an answer',
  'host.credentials': 'hands out a credential, which only a limited call asks for (links-credentials.test.ts)',
  'agents.respondApproval': 'needs a pending approval request (covered by smoke.mjs)',
  'machines.revokeCredential': 'needs a linked machine with another full credential (links-credentials.test.ts)',
  'requests.answer': 'needs a host request, which only a limited call raises while a window shows them (host-requests.test.ts)',
  'agents.answerQuestion': 'needs a pending question request (same reason as the approval one)',
  'agents.restartSession': 'actually swaps out the process — would shake up the checks that follow',
  'agents.deleteSession': 'destructive — called separately at the very end',
  'trash.read': 'needs a session in the trash — called at the end',
  'trash.purge': 'needs a session in the trash — called at the end',
  'trash.empty': 'deletes everything in the trash for good — called at the end',
  'git.commitDetail': 'needs a commit sha — filled in from the git.log result',
  'terminal.create': 'already called and checked above',
  'terminal.close': 'called separately at the very end',
  'commands.run': 'runs a slash command — has side effects',
  'apps.sessionTools': 'Codex-bridge only — needs a live session with an external mini app attached (covered end-to-end by adapters/codex/apps.test.ts)',
  'apps.sessionCall': 'Codex-bridge only — same reason as apps.sessionTools',
  'apps.remove': 'always refused: a mini app goes with its project',
  'apps.openView': 'needs an external mini app with a home view in a trusted project (covered by app-home-view.test.ts with a real mini app)',
  'apps.closeView': 'needs an instance opened by apps.openView — covered by the same test',
  'apps.viewDocument': 'needs an open view instance — a hub asks it of a linked machine (covered by app-home-view.test.ts with a real mini app, and links/router.test.ts)',
  'apps.holdViews': 'needs a leased instance opened by apps.openView over a window connection (covered by miniapps/views/view-host.test.ts and transport/server.test.ts)',
  'apps.check': 'actually launches the mini app — needs a template mini app (covered by miniapps/runtime/check.test.ts)',
  'apps.viewMessage': 'needs an open inline view from a mini app tool with a view that the session called (covered by inline-views.test.ts with a real mini app)',
  'apps.inlineReopen': 'needs a collapsed inline view — covered by the same test (the cap and reopening)',
  'apps.setSecret': 'needs a mini app that declares a secret — writes the secret value onto this machine (covered by app-secrets.test.ts with a real mini app)',
  'apps.versions': 'needs an external mini app — a root mini app outside git uses snapshots, every other one its git history (covered by app-versions.test.ts with a real repository)',
  'apps.restoreVersion': 'needs a root mini app outside git with a saved version — overwrites the mini app folder (covered by miniapps/runtime/versions.test.ts)',
}

const ok: string[] = []
const bad: { m: string; issues: string }[] = []
const failed: { m: string; why: string }[] = []

try {
  const orc = (await rpc('assistant.get', {})) as { id: string }
  CASES['assistant.tool'] = { sessionId: orc.id, name: 'sessions', args: { action: 'find' } }
} catch {
  SKIP['assistant.tool'] = 'could not create the Assistant'
}

try {
  const log = (await rpc('git.log', { projectId: P, limit: 1 })) as { sha: string }[]
  if (log[0]?.sha) {
    CASES['git.commitDetail'] = { projectId: P, sha: log[0].sha }
    delete SKIP['git.commitDetail']
  }
} catch {}

for (const m of Object.keys(RpcMethods) as RpcMethodName[]) {
  if (m in SKIP) continue
  if (!(m in CASES)) {
    failed.push({ m, why: 'no check case (a hole in this script)' })
    continue
  }
  try {
    const result = await rpc(m, CASES[m])
    const parsed = RpcMethods[m].result.safeParse(result)
    if (parsed.success) ok.push(m)
    else bad.push({ m, issues: JSON.stringify(parsed.error.issues.slice(0, 3)) })
  } catch (e) {
    failed.push({ m, why: (e as Error).message })
  }
}

for (const [m, params] of [
  ['terminal.close', { terminalId: T }],
  ['agents.deleteSession', { sessionId: S }],
  ['trash.read', { sessionId: S }],
  ['trash.purge', { sessionId: S }],
  ['trash.empty', {}],
] as const) {
  try {
    const parsed = RpcMethods[m as RpcMethodName].result.safeParse(await rpc(m, params))
    if (!parsed.success) bad.push({ m, issues: JSON.stringify(parsed.error.issues.slice(0, 3)) })
    else if (!ok.includes(m)) ok.push(m)
  } catch (e) {
    failed.push({ m, why: (e as Error).message })
  }
  delete SKIP[m]
}

const total = Object.keys(RpcMethods).length
console.log(`\nCheck results (${total} total)`)
console.log(`  schema matched     ${ok.length}`)
console.log(`  schema mismatched  ${bad.length}`)
console.log(`  call failed        ${failed.length}`)
console.log(`  not checked        ${Object.keys(SKIP).length}`)

if (bad.length) {
  console.log('\n── Mismatches (this is where it dies once validation is turned on) ──')
  for (const b of bad) console.log(`  ${b.m}\n     ${b.issues}`)
}
if (failed.length) {
  console.log('\n── Call failures ──')
  for (const f of failed) console.log(`  ${f.m}: ${f.why}`)
}
console.log('\n── Not checked, and why ──')
for (const [m, why] of Object.entries(SKIP)) console.log(`  ${m}: ${why}`)

await client.stop()
removeTemp(data)
process.exit(bad.length || failed.length ? 1 : 0)
