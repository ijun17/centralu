import { appendFileSync } from 'node:fs'
import { isMain } from './is-main.mjs'

const KEPT_NOTICE = /^kept build: artifact (\d+), sha256 ([0-9a-f]{64})$/
const PAGE = 100
const TRIES = 3

export const buildJob = (target) => `build ${target}`

export async function askGitHub(path, waitMs = 3000) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${GITHUB_TOKEN}`, 'x-github-api-version': '2022-11-28' },
      signal: AbortSignal.timeout(20_000),
    }).then(
      async (r) => (r.ok ? { body: await r.json() } : { failed: `HTTP ${r.status}`, again: r.status >= 500 }),
    ).catch((e) => ({ failed: `No whole answer (${e?.message ?? e})`, again: true }))
    if (!r.failed) return r.body
    if (attempt === TRIES || !r.again) throw new Error(`${r.failed} for ${path}`)
    await new Promise((resolve) => setTimeout(resolve, waitMs * attempt))
  }
}

export async function findKeptBuild(run, target, ask = askGitHub) {
  for (let attempt = (await ask(`actions/runs/${run}`)).run_attempt; attempt > 0; attempt--) {
    const { jobs } = await ask(`actions/runs/${run}/attempts/${attempt}/jobs?per_page=${PAGE}`)
    const job = jobs.find((j) => j.name === buildJob(target) && j.conclusion === 'success')
    if (!job) continue
    const annotations = await ask(`check-runs/${job.id}/annotations?per_page=${PAGE}`)
    const said = annotations.map((a) => KEPT_NOTICE.exec(a.message)).filter(Boolean)
    if (said.length > 1 || annotations.length === PAGE) return null
    if (said.length) return { artifact: said[0][1], sha256: said[0][2] }
  }
  return null
}

export async function keptTargets(run, targets, ask = askGitHub) {
  const { artifacts } = await ask(`actions/runs/${run}/artifacts?per_page=${PAGE}`)
  const there = new Set(artifacts.filter((a) => !a.expired).map((a) => String(a.id)))
  const builds = await Promise.all(targets.map((target) => findKeptBuild(run, target, ask)))
  return targets.filter((_, i) => builds[i] && there.has(builds[i].artifact))
}

if (isMain(import.meta.url)) {
  const [run, target] = process.argv.slice(2)
  const build = await findKeptBuild(run, target)
  if (build) {
    appendFileSync(process.env.GITHUB_OUTPUT, `artifact=${build.artifact}\nsha256=${build.sha256}\n`)
    console.log(`The build of ${target} from run ${run}: artifact ${build.artifact}, sha256 ${build.sha256}`)
  } else {
    console.log(`::error::No successful "${buildJob(target)}" job of run ${run} names one build it kept. Nothing is packed or published.`)
    process.exitCode = 1
  }
}
