import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

export const config = await readFile(new URL('./project.json', import.meta.url), 'utf8')
  .then((t) => JSON.parse(t))
  .catch((e) => {
    console.error(`project.json could not be read: ${e.message}`)
    process.exit(1)
  })
for (const key of ['owner', 'number', 'repository', 'fields', 'decisionStatus']) {
  if (config[key] === undefined) {
    console.error(`project.json is missing "${key}"`)
    process.exit(1)
  }
}
function quickChecksOf(v) {
  if (v === undefined || v === null) return []
  return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim()) ? v.map((x) => x.trim()) : null
}

function fullTierOf(v) {
  return typeof v === 'string' && v ? v : null
}

export const STATUSES = { filed: 'Ready', inReview: 'In review', done: 'Done', proposalLabel: 'proposal', ...config.statuses }

export const CACHE_MS = Math.max(0, Number(config.cacheSeconds ?? 30)) * 1000
export const CI = {
  workflows: config.ci?.workflows ?? ['.github/workflows/build.yml'],
  knownFailures: config.ci?.knownFailuresIssue ?? null,
  fullTier: fullTierOf(process.env.PROJECT_BOARD_CI_FULL_TIER ?? config.ci?.fullTier),
  landTier: (process.env.PROJECT_BOARD_CI_LAND_TIER ?? config.ci?.landTier) === 'quick' ? 'quick' : 'full',
  quickChecks: quickChecksOf(process.env.PROJECT_BOARD_CI_QUICK_CHECKS ? JSON.parse(process.env.PROJECT_BOARD_CI_QUICK_CHECKS) : config.ci?.quickChecks),
}
if (CI.landTier === 'quick' && CI.fullTier && !CI.quickChecks?.length) {
  console.error('project.json: ci.landTier is "quick", so ci.quickChecks must name the quick tier\'s checks (a non-empty list of names; `*` for any run of characters).')
  process.exit(1)
}

export const APP_DIR = fileURLToPath(new URL('.', import.meta.url))

const batch = config.queue?.batch
const batchMin = Number(process.env.PROJECT_BOARD_QUEUE_BATCH_MIN) || Number(batch?.min ?? 2) || 2
const conflicts = process.env.PROJECT_BOARD_QUEUE_CONFLICTS ? JSON.parse(process.env.PROJECT_BOARD_QUEUE_CONFLICTS) : (config.queue?.conflicts ?? {})
const checkoutEnv = process.env.PROJECT_BOARD_QUEUE_CHECKOUT
const guardConf = config.queue?.guard ?? {}
const DEFAULT_SETUP_INPUTS = ['.github/**/*', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '**/package.json', '**/rust-toolchain*', '**/Cargo.lock']
const guardOn = process.env.PROJECT_BOARD_QUEUE_GUARD ? process.env.PROJECT_BOARD_QUEUE_GUARD === 'on' : guardConf.enabled !== false && CI.landTier === 'quick'
const holdConf = process.env.PROJECT_BOARD_QUEUE_RUNNER_HOLD ? (process.env.PROJECT_BOARD_QUEUE_RUNNER_HOLD === 'off' ? null : JSON.parse(process.env.PROJECT_BOARD_QUEUE_RUNNER_HOLD)) : config.queue?.runnerHold
const flaky = process.env.PROJECT_BOARD_QUEUE_FLAKY ? JSON.parse(process.env.PROJECT_BOARD_QUEUE_FLAKY) : config.queue?.flakyJobs
export const QUEUE = {
  flakyJobs: Array.isArray(flaky) ? flaky.filter((x) => typeof x === 'string' && x) : [],
  batch: batch && batch.enabled !== false && process.env.PROJECT_BOARD_QUEUE_BATCH !== 'off' ? { min: Math.max(CI.fullTier ? 1 : 2, batchMin), max: Math.max(2, batchMin, Number(batch.max ?? 4) || 4) } : null,
  conflicts: {
    mechanical: Array.isArray(conflicts.mechanical) ? conflicts.mechanical.filter((e) => Array.isArray(e?.files) && Array.isArray(e?.run) && e.run.every((a) => Array.isArray(a) && a.length > 0)) : [],
    never: Array.isArray(conflicts.never) ? conflicts.never : [],
    timeoutMs: Math.max(1, Number(conflicts.timeoutMinutes ?? 30) || 30) * 60_000,
    checkout: checkoutEnv !== undefined ? checkoutEnv || null : (conflicts.checkout ?? APP_DIR),
  },
  runnerHold: holdConf
    ? {
        workflows: (Array.isArray(holdConf.workflows) ? holdConf.workflows : []).filter((w) => typeof w === 'string' && /^[\w.-]+\.ya?ml$/.test(w)),
        mainRuns: holdConf.mainRuns === true,
        checkMs: process.env.PROJECT_BOARD_QUEUE_RUNNER_HOLD_MS !== undefined ? Number(process.env.PROJECT_BOARD_QUEUE_RUNNER_HOLD_MS) || 0 : 60_000,
        maxMs: (Number(holdConf.maxMinutes ?? 45) || 45) * 60_000,
      }
    : null,
  guard: guardOn
    ? {
        maxMainRuns: Math.max(1, Number(process.env.PROJECT_BOARD_QUEUE_MAX_MAIN_RUNS) || Number(guardConf.maxMainRuns ?? 3) || 3),
        reachScript: typeof guardConf.reachScript === 'string' && guardConf.reachScript ? guardConf.reachScript : null,
        setupInputs: (Array.isArray(guardConf.setupInputs) ? guardConf.setupInputs : DEFAULT_SETUP_INPUTS).filter((p) => typeof p === 'string' && p),
      }
    : null,
}

