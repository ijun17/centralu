export const RERUN_STUCK_MS = Number(process.env.PROJECT_BOARD_QUEUE_RERUN_STUCK_MS) || 10 * 60_000

const OK = new Set(['success', 'neutral', 'skipped'])

const SETUP_STEP = [
  /^Set up job$/i,
  /^Initialize containers$/i,
  /^Run actions\/(?:checkout|setup-[\w-]+|cache|download-artifact)@/i,
  /^Run pnpm\/action-setup@/i,
  /^Run \.\/\.github\/actions\/setup$/i,
  /^Run (?:dtolnay\/rust-toolchain|swatinem\/rust-cache)@/i,
  /^(?:Install|Set up) .*\b(?:WebKit|Chromium|Firefox|browsers?|Playwright|system dependencies)\b/i,
]
const STORE_STEP = [/^Upload /i, /^Post /i]
export const SHARDS_STEP = 'Every shard passed'
export const REPORT_STEP = 'Keep the e2e report'
const GATHER_STEPS = [SHARDS_STEP, REPORT_STEP]
const INSTALL_STEP = /^Run (?:pnpm|npm|yarn) (?:install|ci|i)\b/i
const BUNDLE_STEP = /^Build bundle$/i
export const CRATES_STEP = 'Fetch the crates'
export const isFetchStep = (name) => name === CRATES_STEP || [INSTALL_STEP, BUNDLE_STEP].some((re) => re.test(String(name ?? '')))
const FETCH_NOTE = /ERR_PNPM_(?:META_)?FETCH_(?!4\d\d)|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|\bE: Failed to fetch|Could not resolve host|\b(?:502|503|504)\b.{0,40}(?:Bad Gateway|Service Unavailable|Gateway Time-?out)/i

const NETWORK_LINE = [
  /\b(?:403|429)\s+(?:Forbidden|Too Many)/i,
  /\b(?:HTTP(?:\/[\d.]+)?|status(?: code)?|returned error:|responded with|error code)\s*:?\s*(?:403|429|5\d\d)\b/i,
  /\b50[0-4]\s+(?:Internal|Bad Gateway|Service|Gateway)/i,
  /\bForbidden\b|Too Many Requests|Bad Gateway|Service Unavailable|Gateway Time-?out/i,
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up/i,
  /could not (?:resolve|connect|download)|unable to connect|failed to connect|temporary failure|network is unreachable|connection (?:reset|refused|timed out)|timed out|early EOF|RPC failed/i,
  /Hash Sum mismatch|(?:is not|no longer) signed|Download failure/i,
  /`(?:io: )?(?:timeout: |host not found|connection failed|failed to lookup address|Connection reset|Peer disconnected)/i,
]
export const looksLikeNetworkError = (text) => NETWORK_LINE.some((re) => re.test(String(text ?? '')))

export const isSetupStep = (name, notes = '', log = '') =>
  SETUP_STEP.some((re) => re.test(String(name ?? ''))) ||
  (INSTALL_STEP.test(String(name ?? '')) && FETCH_NOTE.test(`${notes}\n${log}`)) ||
  (name === CRATES_STEP && looksLikeNetworkError(log)) ||
  (BUNDLE_STEP.test(String(name ?? '')) && String(log).split('\n').some((l) => /failed to bundle project:/i.test(l) && looksLikeNetworkError(l)))
const LIMIT = String.raw`(?:\d+ minutes?|(?:\d+h)?\d+m(?:\d+s)?)`
const JOB_LIMIT_NOTE = new RegExp(String.raw`has exceeded the maximum execution time of ${LIMIT}`, 'i')
const STEP_LIMIT_NOTE = new RegExp(String.raw`The action '(.*)' has timed out after ${LIMIT}`, 'gi')
const SHUTDOWN_NOTE = /runner has received a shutdown signal/i
export const LOST_RUNNER_NOTE = /lost communication with the server|runner has received a shutdown signal|hosted runner encountered an error|runner .{0,80}(?:did not connect|is offline|was lost|has been deprovisioned)/i

const RUNNER_SHUTDOWN = /^##\[error\]The runner has received a shutdown signal/
const STEP_CANCELED = /^##\[error\]The operation was canceled\.?\s*$/

export function shutdownAt(lines) {
  const end = lines.findLastIndex((l) => STEP_CANCELED.test(l))
  return end < 0 ? -1 : lines.slice(0, end).findLastIndex((l) => RUNNER_SHUTDOWN.test(l))
}
export const CANCELED_NOTE = /^The operation was canceled\.?$/i

export function onFlakyList(name, list = []) {
  return list.some((p) => {
    const s = String(p)
    if (!s.includes('*')) return s === name
    return new RegExp(`^${s.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(String(name))
  })
}

export function jobFailure(job, { flaky = [] } = {}) {
  if (!job || job.conclusion == null || OK.has(job.conclusion)) return null
  const notes = (job.notes ?? []).join('\n')
  const ended = (job.steps ?? []).find((s) => s.conclusion === 'cancelled' || s.conclusion === 'failure')
  const limitedSteps = [...notes.matchAll(STEP_LIMIT_NOTE)].map((m) => m[1])
  const stepLimit = limitedSteps.length > 0 && (!(job.steps ?? []).length || (ended != null && limitedSteps.includes(ended.name)))
  if (job.conclusion === 'timed_out' || JOB_LIMIT_NOTE.test(notes) || stepLimit) {
    if (ended && isSetupStep(ended.name, notes)) return { real: false, cause: 'timeout', step: ended.name, inSetup: true }
    return { real: false, cause: 'timeout', ...(ended ? { step: ended.name } : {}) }
  }
  if (LOST_RUNNER_NOTE.test(notes)) return { real: false, cause: 'runner', ...(SHUTDOWN_NOTE.test(notes) ? { shutdown: true } : {}) }
  if (job.conclusion === 'cancelled') return { real: false, cause: 'cancelled' }
  if (onFlakyList(job.name, flaky)) return { real: false, cause: 'flaky' }
  const step = (job.steps ?? []).find((s) => s.conclusion === 'failure')
  if (step && GATHER_STEPS.includes(step.name)) return { real: true, cause: 'test', step: step.name, gather: true }
  if (step && isSetupStep(step.name, notes, job.log)) return { real: false, cause: 'setup', step: step.name }
  if (step && STORE_STEP.some((re) => re.test(step.name))) return { real: false, cause: 'storage', step: step.name }
  return { real: true, cause: step ? 'test' : 'no-step', step: step?.name ?? null }
}

export function classifyRun(run, jobs, { flaky = [] } = {}) {
  const failed = (jobs ?? []).map((j) => ({ j, f: jobFailure(j, { flaky }) })).filter((x) => x.f)
  const seen = failed.filter((x) => !x.f.gather)
  const pick = (x) => ({ real: x.f.real, cause: x.f.cause, step: x.f.step ?? null, inSetup: x.f.inSetup === true, shutdown: x.f.shutdown === true, job: { name: x.j.name, id: x.j.id != null ? String(x.j.id) : null }, attempt: run.attempt ?? 1 })
  const real = seen.find((x) => x.f.real)
  if (real) return pick(real)
  for (const cause of ['timeout', 'runner', 'setup', 'storage', 'flaky', 'cancelled']) {
    const x = seen.find((y) => y.f.cause === cause)
    if (x) return pick(x)
  }
  const gathered = failed.find((x) => x.f.gather)
  if (gathered) return pick(gathered)
  return { real: run.conclusion !== 'cancelled', cause: run.conclusion === 'cancelled' ? 'cancelled' : 'no-job', step: null, job: null, attempt: run.attempt ?? 1 }
}

export const CAUSE_TEXT = {
  test: 'a test or build failure',
  'no-step': 'a failure outside any step',
  'no-job': 'a run GitHub did not start any job of',
  timeout: 'a job that hit its timeout',
  runner: 'a lost runner',
  setup: 'a failure in a setup step',
  storage: 'a failure in a step that only stores results',
  flaky: 'a job on the known-flaky list',
  cancelled: 'cancelled, with no failed job',
}
