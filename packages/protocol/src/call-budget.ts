export const HANDSHAKE_TIMEOUT_MS = 10_000

export const DEFAULT_CALL_BUDGET_MS = 30_000

export const GIT_WRITE_TIMEOUT_MS = 10 * 60_000

export const APP_CALL_TIMEOUT_MS = 10 * 60_000

export const AGENT_CHECK_STEP_MS = 2 * 60_000

const MAIL_ANSWERS = ['mail.answer', 'mail.done']

const LONG_CALL_BUDGET_MS = 180_000
const LONG_CALLS: ReadonlySet<string> = new Set([
  'agents.resumeSession',
  'agents.send',
  'agents.createSession',
  'agents.restartSession',
  'agents.handoff',
  'assistant.reset',
  'agents.updateSettings',
  'machines.update',
  'machines.rollback',
  'machines.uninstall',
  ...MAIL_ANSWERS,
  'agents.resolveMcpProposal',
  'agents.resolveSkillProposal',
  'agents.deleteAssistantSkill',
  'projects.create',
  'agents.signInWithKey',
  'miniapps.tools',
  'ownAgents.remove',
])

const GIT_WRITE_BUDGET_MS = GIT_WRITE_TIMEOUT_MS + 60_000
const GIT_WRITE_CALLS: ReadonlySet<string> = new Set(['git.stage', 'git.commit', 'git.checkout', 'git.push', 'agents.startForHub'])

const APP_CALL_BUDGET_MS = APP_CALL_TIMEOUT_MS + 60_000

const AGENT_CHECK_BUDGET_MS = 7 * AGENT_CHECK_STEP_MS

export function callBudgetMs(method: string): number {
  if (method === 'miniapps.invoke' || method === 'schedules.act') return APP_CALL_BUDGET_MS
  if (method === 'ownAgents.check') return AGENT_CHECK_BUDGET_MS
  if (GIT_WRITE_CALLS.has(method)) return GIT_WRITE_BUDGET_MS
  return LONG_CALLS.has(method) ? LONG_CALL_BUDGET_MS : DEFAULT_CALL_BUDGET_MS
}

export function unsentBudgetMs(method: string): number {
  return MAIL_ANSWERS.includes(method) ? DEFAULT_CALL_BUDGET_MS : callBudgetMs(method)
}
