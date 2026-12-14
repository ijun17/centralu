import { runProgram } from './system.mjs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { git, remoteFor, topLevel } from './git.mjs'
import { postStatus, readStatus } from './github.mjs'
import { now as clock } from './clock.mjs'
import { alive } from './util.mjs'

const SPACE = 'refs/centralu-pre-pr'
const PRE_PR_STATUS = 'pre-pr'
export const prePrDescription = (tier, how) => `tier:${tier}; ${how}`
export async function readPrePr(repo, sha) {
  const s = await readStatus(repo, sha, PRE_PR_STATUS)
  return s?.state === 'success' ? s : null
}
export const postPrePr = (repo, sha, description) => postStatus(repo, sha, { state: 'success', context: PRE_PR_STATUS, description })
const TIER_NAME = /^[a-z][a-z-]{0,30}$/
const UNKNOWN_TIER = { name: 'deep', line: 'Tier: deep (pnpm pre-pr answered no tier, so the paths were not judged).', because: [] }
const LIMIT_MS = 30 * 60_000
const BEAT_MS = 60_000
const scriptLimit = (limitMs) => Math.max(60, Math.floor(limitMs / 1000) - 120)
const COPY_PREFIX = 'cc-board-pre-pr-'
const FOLDERS_SCRIPTS_IMPORT = ['.centralu/apps/project-board']
let calls = 0

export function answerOf(stdout) {
  const lines = String(stdout ?? '').trim().split('\n').reverse()
  for (const line of lines) {
    try {
      const v = JSON.parse(line)
      if (v && typeof v === 'object' && !Array.isArray(v)) return v
    } catch {}
  }
  return null
}

async function sweepCopies(base = tmpdir()) {
  for (const name of await readdir(base).catch(() => [])) {
    if (name.startsWith(COPY_PREFIX) && !alive(Number(name.slice(COPY_PREFIX.length).split('-')[0]))) await rm(join(base, name), { recursive: true, force: true }).catch(() => {})
  }
}

async function mainScript(root, mainRef, script, into) {
  if (!(await git(root, ['ls-tree', '--name-only', mainRef, '--', script])).trim()) return null
  const folder = dirname(script)
  const env = { GIT_INDEX_FILE: join(into, 'index') }
  if (folder === '.') await git(root, ['read-tree', mainRef], { env })
  for (const f of folder === '.' ? [] : [folder, ...FOLDERS_SCRIPTS_IMPORT.filter((x) => x !== folder)]) {
    if ((await git(root, ['ls-tree', '--name-only', mainRef, '--', f])).trim()) await git(root, ['read-tree', `--prefix=${f}/`, `${mainRef}:${f}`], { env })
  }
  await git(root, ['checkout-index', '--all', `--prefix=${into.split(sep).join('/')}/files/`], { env })
  return join(into, 'files', script)
}

async function runScript(args, cwd, { signal, limitMs, beat }) {
  const started = clock()
  const timer = setInterval(() => beat(Math.round((clock() - started) / 1000)), BEAT_MS)
  try {
    const { stdout, stderr } = await runProgram(process.execPath, args, { cwd, timeoutMs: limitMs, signal, tree: true, input: '', maxBuffer: Infinity, stderrTail: 20_000, windowsHide: true })
    return { stdout, stderr, code: 0, stopped: null }
  } catch (e) {
    const said = typeof e.code === 'string' && !e.killed ? e.message : ''
    return { stdout: e.stdout, stderr: (e.stderr + said).slice(-20_000), code: e.code, stopped: e.timedOut ? 'timed out' : e.aborted ? 'cancelled' : null }
  } finally {
    clearInterval(timer)
  }
}

export async function runPrePr({ dir, repo, head, base, main, lowers = [], exempt = {}, script = 'scripts/pre-pr.mjs', beat = () => {}, signal, limitMs = LIMIT_MS }) {
  await sweepCopies()
  const root = await topLevel(dir)
  const remote = await remoteFor(root, repo)
  if (!remote) return { ran: false, why: `the checkout at ${root} has no remote for github.com/${repo}`, refsLeft: [] }
  const id = `board-${process.pid}-${++calls}`
  const branches = [...new Set([head, base, main, ...lowers])]
  const ref = (b) => `${SPACE}/${id}/${b}`
  const refsLeft = []
  let copy = null
  try {
    await git(root, ['fetch', '--no-tags', '--quiet', remote, ...branches.map((b) => `+refs/heads/${b}:${ref(b)}`)], { timeoutMs: 5 * 60_000 })
    if (signal?.aborted) return { ran: false, why: 'the call was cancelled', refsLeft }
    copy = await mkdtemp(join(tmpdir(), `${COPY_PREFIX}${process.pid}-`))
    let path
    try {
      path = await mainScript(root, ref(main), script, copy)
    } catch (e) {
      return { ran: false, why: `${script} of ${main} on ${remote} could not be written out to run: ${e.message}`, refsLeft }
    }
    if (!path) return { ran: false, why: `${main} on ${remote} has no ${script}`, refsLeft }
    const args = [path, '--json', '--no-fetch', '--run-id', id, '--remote', remote, '--limit', String(scriptLimit(limitMs)), '--head', ref(head), '--base', ref(base), '--main', ref(main), ...lowers.flatMap((b) => ['--stack', ref(b)])]
    for (const [check, why] of Object.entries(exempt)) args.push('--exempt', `${check}=${why}`)
    const result = await runScript(args, root, { signal, limitMs, beat })
    if (result.stopped) {
      const cleanup = await runScript([path, '--cleanup', id], root, { limitMs: 5 * 60_000, beat: () => {} })
      const left = cleanup.code === 0 ? '' : ` Its clean-up said: ${cleanup.stderr.trim().split('\n').slice(-3).join(' ') || `exit ${cleanup.code}`}`
      return { ran: false, why: `it was stopped: ${result.stopped === 'timed out' ? `it did not finish within ${limitMs >= 60_000 ? `${Math.round(limitMs / 60_000)} minutes` : `${Math.round(limitMs / 1000)} s`}` : 'the call was cancelled'}.${left}`, refsLeft }
    }
    const a = answerOf(result.stdout)
    if (!a || a.error || !Array.isArray(a.findings)) {
      const why = a?.error ?? (result.stderr.trim().split('\n').slice(-5).join(' ') || 'it gave no answer')
      return { ran: false, why: `${script} could not check: ${why}`, refsLeft }
    }
    return {
      ran: true,
      ok: a.ok === true && a.findings.length === 0,
      findings: a.findings,
      warnings: a.warnings ?? [],
      exempted: a.exempted ?? [],
      notes: a.notes ?? [],
      passed: Array.isArray(a.passed) ? a.passed.filter((p) => typeof p === 'string') : [],
      head: a.head ?? null,
      heads: a.heads ?? [],
      tier: TIER_NAME.test(a.tier?.name ?? '') && typeof a.tier.line === 'string' ? { name: a.tier.name, line: a.tier.line, because: Array.isArray(a.tier.because) ? a.tier.because : [] } : UNKNOWN_TIER,
      refsLeft,
    }
  } finally {
    for (const b of branches) {
      await git(root, ['update-ref', '-d', ref(b)]).catch((e) => refsLeft.push(`${ref(b)} (${e.message}); remove it with git update-ref -d ${ref(b)}`))
    }
    if (copy) await rm(copy, { recursive: true, force: true }).catch((e) => refsLeft.push(`${copy} (${e.message}); remove that folder`))
  }
}
