export const HANDSHAKE_TIMEOUT_MS = 10_000

export const DEFAULT_CALL_BUDGET_MS = 30_000

export const GIT_WRITE_TIMEOUT_MS = 10 * 60_000

export const APP_CARD_ANSWER_MS = 5 * 60_000

export const APP_CALL_TIMEOUT_MS = 10 * 60_000

const MAIL_ANSWERS = ['mail.answer', 'mail.done']

const LONG_CALL_BUDGET_MS = 180_000
const LONG_CALLS: ReadonlySet<string> = new Set([
  'agents.resumeSession',
  'agents.send',
  'agents.createSession',
  'agents.restartSession',
  'agents.exportHandoffRecord',
  'agents.handoff',
  'assistant.reset',
  'agents.updateSettings',
  'machines.update',
  ...MAIL_ANSWERS,
  'agents.resolveMcpProposal',
  'agents.resolveSkillProposal',
  'agents.deleteAssistantSkill',
  'projects.create',
  'agents.signInWithKey',
])

const GIT_WRITE_BUDGET_MS = GIT_WRITE_TIMEOUT_MS + 60_000
const GIT_WRITE_CALLS: ReadonlySet<string> = new Set(['git.stage', 'git.commit', 'git.checkout', 'git.push'])

const APP_CALL_BUDGET_MS = APP_CARD_ANSWER_MS + APP_CALL_TIMEOUT_MS

export function callBudgetMs(method: string): number {
  if (method === 'apps.invoke') return APP_CALL_BUDGET_MS
  if (GIT_WRITE_CALLS.has(method)) return GIT_WRITE_BUDGET_MS
  return LONG_CALLS.has(method) ? LONG_CALL_BUDGET_MS : DEFAULT_CALL_BUDGET_MS
}

export function unsentBudgetMs(method: string): number {
  return MAIL_ANSWERS.includes(method) ? DEFAULT_CALL_BUDGET_MS : callBudgetMs(method)
}
