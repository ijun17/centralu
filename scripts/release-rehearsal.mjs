import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { isMain } from './is-main.mjs'

export const WORKFLOW = 'release.yml'

export async function rehearsalFor({ repo, tree, api }) {
  const page = await api(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&status=success&per_page=100`)
  const trees = new Map()
  for (const r of page?.workflow_runs ?? []) {
    if (r.event !== 'workflow_dispatch' || r.status !== 'completed' || r.conclusion !== 'success' || !r.head_sha) continue
    if (!trees.has(r.head_sha)) trees.set(r.head_sha, (await api(`repos/${repo}/git/commits/${r.head_sha}`))?.tree?.sha ?? null)
    if (trees.get(r.head_sha) === tree) return r
  }
  return null
}

export async function decide({ event, repo, tree, api }) {
  if (event !== 'push') return { skip: false, why: 'Not a tag push: verify runs, as in every rehearsal.' }
  try {
    const r = await rehearsalFor({ repo, tree, api })
    if (r) return { skip: true, why: `Rehearsal run ${r.id} (${r.html_url ?? ''}) passed on ${String(r.head_sha).slice(0, 7)}, the same tree as this tag: verify is skipped.` }
    return { skip: false, why: 'No successful rehearsal on this tree: verify runs.' }
  } catch (e) {
    return { skip: false, why: `GitHub did not answer which rehearsals ran (${e?.message ?? e}): verify runs.` }
  }
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY
  const token = process.env.GITHUB_TOKEN
  const api = async (path) => {
    const r = await fetch(`https://api.github.com/${path}`, { headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28' } })
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${path.split('?')[0]}`)
    return r.json()
  }
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim()
  const { skip, why } = await decide({ event: process.env.GITHUB_EVENT_NAME, repo, tree, api })
  console.log(why)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `skip_verify=${skip}\n`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n- \`pnpm verify\`: ${why}\n`)
}

if (isMain(import.meta.url)) await main()
