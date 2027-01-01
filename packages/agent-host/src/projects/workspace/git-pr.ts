import { isObj } from '../../kernel/json-value.js'
import { execFailure } from '../../dev-services/exec-error.js'
import { programPath } from '../../tool-launch.js'
import type { GitIn } from '../../dev-services/git.js'
import { realOs } from '../../os/real.js'

const OK = { timeout: 10_000, maxBuffer: 32 * 1024 * 1024 }
const GH_STDERR_KEEP = 4096
const ghFailuresSaid = new Set<string>()

function noteGhFailure(branch: string, e: { stderr?: string }): void {
  const lines = (e.stderr ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const first = lines[0]
  if (first === undefined || lines.some((l) => /no pull requests? found/i.test(l))) return
  const why = first.slice(0, 300)
  if (ghFailuresSaid.has(why)) return
  ghFailuresSaid.add(why)
  console.error(`[git] gh could not read the pull request of ${branch}: ${why}`)
}

export type BranchPr = {
  number: number
  state: 'open' | 'merged' | 'closed'
  url: string
  headOid?: string
}

export async function gitBranchPr(
  repo: GitIn,
  branch: string,
  signal?: AbortSignal,
  timeoutMs = OK.timeout,
): Promise<BranchPr | 'unavailable' | null> {
  const j = await ghPrView(repo.cwd, branch, ['number', 'state', 'url', 'headRefOid'], signal, timeoutMs)
  if (j === 'unavailable') return 'unavailable'
  if (!j || typeof j.number !== 'number' || typeof j.state !== 'string' || typeof j.url !== 'string') return null
  return {
    number: j.number,
    state: prState(j.state),
    url: j.url,
    ...(typeof j.headRefOid === 'string' && j.headRefOid ? { headOid: j.headRefOid } : {}),
  }
}

const prState = (state: unknown): BranchPr['state'] => (state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : 'open')

async function ghPrView(
  projectCwd: string,
  ref: string,
  fields: string[],
  signal?: AbortSignal,
  timeoutMs = OK.timeout,
): Promise<Record<string, unknown> | 'unavailable' | null> {
  try {
    const run = await realOs().processes.run(programPath('gh'), ['pr', 'view', ref, '--json', fields.join(',')], {
      cwd: projectCwd,
      timeoutMs,
      maxBuffer: OK.maxBuffer,
      signal,
      stopGraceMs: 0,
      stderrKeep: { bytes: GH_STDERR_KEEP * 4, from: 'tail' },
    })
    if (run.ended) return null
    if (run.code !== 0) {
      const stderr = run.stderr.toString('utf8').slice(-GH_STDERR_KEEP)
      noteGhFailure(ref, { stderr })
      return null
    }
    const j: unknown = JSON.parse(run.stdout.toString('utf8'))
    return isObj(j) ? j : null
  } catch (e) {
    const failure = execFailure(e)
    if (failure.code === 'ENOENT') return 'unavailable'
    noteGhFailure(ref, failure)
    return null
  }
}
