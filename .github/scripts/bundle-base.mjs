import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readBundleBase, writeBundleRecord } from '../../tooling/bundle-budget.mjs'
import { jsonOf, ranOnTree } from './ci-changes.mjs'

export const ARTIFACT = 'bundle-size'
const COMMITS = 100
const LISTS = ['branch=main&event=push', ...[1, 2, 3].map((page) => `event=workflow_dispatch&page=${page}`)]

const said = (command, args, cwd) => execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

export function commitsUnder(cwd) {
  const head = said('git', ['rev-parse', 'HEAD'], cwd)
  return said('git', ['log', '--first-parent', `-${COMMITS}`, '--format=%H %T', said('git', ['merge-base', 'HEAD', 'origin/main'], cwd)], cwd)
    .split('\n')
    .map((line) => ({ sha: line.split(' ')[0], tree: line.split(' ')[1] }))
    .filter(({ sha }) => sha !== head)
}

export function findMainArtifact(api, { repo, commits }) {
  const runs = LISTS.flatMap((list) => api(`actions/workflows/build.yml/runs?${list}&per_page=100`).workflow_runs ?? [])
  for (const { sha, tree } of commits) {
    for (const run of runs.filter((r) => ranOnTree(r, { repo, tree }))) {
      if ((api(`actions/runs/${run.id}/artifacts?name=${ARTIFACT}`).artifacts ?? []).some((a) => a.name === ARTIFACT && !a.expired)) return { run, sha }
    }
  }
  return null
}

function main() {
  const dir = process.argv[2]
  const repo = process.env.GH_REPO
  if (!dir || !repo) throw new Error('usage: GH_REPO=<owner/name> node .github/scripts/bundle-base.mjs <folder>')
  mkdirSync(dir, { recursive: true })
  try {
    const commits = commitsUnder(process.cwd())
    const found = findMainArtifact((path) => jsonOf('gh', ['api', `repos/${repo}/${path}`]), { repo, commits })
    if (!found) throw new Error(`none of the ${COMMITS} commits of main under this change has a run that kept its ${ARTIFACT} record`)
    said('gh', ['run', 'download', String(found.run.id), '--repo', repo, '--name', ARTIFACT, '--dir', dir])
    const { record, missing } = readBundleBase(dir)
    if (!record) throw new Error(missing ?? `run ${found.run.id}'s ${ARTIFACT} artifact holds no bundle-size.json`)
    writeBundleRecord(dir, { ...record, sha: found.sha })
    console.log(`main's bundle record: commit ${found.sha}, measured by run ${found.run.id}.`)
  } catch (e) {
    const why = `main's record could not be had: ${String(e.stderr || e.message).trim().split('\n')[0]}`
    writeFileSync(join(dir, 'missing.txt'), `${why}\n`)
    console.log(why)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
