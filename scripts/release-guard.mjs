import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { isMain } from './is-main.mjs'
import { askGitHub, keptTargets } from './release-github.mjs'
import { compareVersions, nextVersion, parseVersion, sourceScheme } from '../.centralu/apps/project-board/versions.mjs'

const SOURCE = JSON.parse(readFileSync(new URL('../.centralu/apps/project-board/project.json', import.meta.url), 'utf8')).release.source
export const BRAND = SOURCE.path
export const TAG_PREFIX = 'v'
export const SHIM = 'centralu'

export const schemeOf = (text) => sourceScheme(text, SOURCE)

function nextPrerelease(version) {
  try {
    return nextVersion(version)
  } catch {
    return null
  }
}

export function releaseTags(names) {
  return names
    .filter((n) => n.startsWith(TAG_PREFIX) && parseVersion(n.slice(TAG_PREFIX.length)))
    .map((name) => ({ name, version: name.slice(TAG_PREFIX.length) }))
    .sort((a, b) => compareVersions(b.version, a.version))
}

const truthy = (v, fallback) => (v === 'true' || v === 'false' ? v : fallback)

export async function decide(facts) {
  const { event, ref, inputs = {}, source = { scheme: null, problem: 'was not read.' } } = facts
  const errors = []
  const notes = []
  const push = event === 'push'
  const want = String(inputs.version ?? '').trim().replace(/^v/, '')
  let rehearsal = ''
  const answer = (scheme, version, dryRun, alsoLatest) => ({ ok: errors.length === 0, scheme, version, dryRun, alsoLatest, rehearsal, errors, notes })

  if (source.scheme !== 'tag') {
    errors.push(`${BRAND} ${source.problem ?? `still declares APP_VERSION as "${source.version}" (the brand scheme).`} Nothing is built until it reads as the tag scheme.`)
    return answer(null, '', 'true', 'true')
  }
  const tags = releaseTags(facts.tags ?? [])
  if (facts.shallow) errors.push('This checkout is shallow: without the whole history and every tag, the previous release cannot be seen, and the checks against it would pass unasked. Check out with fetch-depth: 0.')
  if (push) {
    const version = ref?.startsWith(TAG_PREFIX) ? ref.slice(TAG_PREFIX.length) : ''
    if (!parseVersion(version)) {
      errors.push(`tag ${ref} is not ${TAG_PREFIX} and a version (major.minor.patch with an optional -prerelease, no +build).`)
      return answer('tag', version, 'false', 'true')
    }
    const others = tags.filter((t) => t.name !== ref)
    const newer = others.filter((t) => compareVersions(t.version, version) >= 0)
    if (newer.length) errors.push(`${ref} is not the newest release tag (${newer.map((t) => t.name).join(', ')} ${newer.length === 1 ? 'is' : 'are'} at or after it); only the newest tag may publish, or two releases race for npm's dist-tags.`)
    const previous = others.find((t) => compareVersions(t.version, version) < 0) ?? null
    if (previous && !(await facts.ancestor(previous.name)))
      errors.push(`${previous.name}, the release before ${ref}, is not an ancestor of ${short(facts.head)}: this tag is on a commit without the previous release, which would ship without its changes. Delete the tag and put it on a commit of main after ${previous.name}.`)
    if (!(await facts.onMain())) errors.push(`${short(facts.head)} is not on the default branch; a release is cut from main.`)
    await registryChecks({ facts, version, previous, errors })
    rehearsal = await rehearsalCheck({ facts, ref, version, errors, notes })
    return answer('tag', version, 'false', 'true')
  }

  if (inputs.dryRun === 'false') notes.push('dry_run was unticked, but under the tag scheme only a tag push publishes: this run is a rehearsal.')
  const newest = tags[0] ?? null
  let version = want
  if (!version) {
    version = newest ? nextPrerelease(newest.version) : null
    if (!version) {
      errors.push(newest ? `${newest.name} has no prerelease number to count up; give the version input.` : 'There is no release tag yet; give the version input.')
      return answer('tag', '', 'true', truthy(inputs.alsoLatest, 'true'))
    }
    notes.push(`No version input: rehearsing ${version}, the next prerelease after ${newest.name}. No tag can follow this run: its name says no version.`)
  }
  if (!parseVersion(version)) errors.push(`The version input "${version}" is not a version (major.minor.patch with an optional -prerelease, no +build).`)
  else {
    if (want && inputs.version !== want) errors.push(`Give the version input as ${want}, with no v and no spaces: the run is named after it, and a tag looks for "rehearse ${want}".`)
    if (tags.some((t) => t.version === version)) errors.push(`${TAG_PREFIX}${version} is tagged already; a release is never built twice.`)
    else if (newest && compareVersions(version, newest.version) <= 0) errors.push(`${version} is not after ${newest.name}, the newest release tag.`)
    if (newest && !(await facts.ancestor(newest.name))) errors.push(`${short(facts.head)} does not descend from ${newest.name}, the newest release; rehearse a commit of main after it.`)
  }
  return answer('tag', version, 'true', truthy(inputs.alsoLatest, 'true'))
}

async function registryChecks({ facts, version, previous, errors }) {
  try {
    const all = (await facts.published(SHIM)).filter((v) => parseVersion(v)).sort(compareVersions)
    const newest = all.at(-1) ?? null
    if (newest && !all.includes(version) && compareVersions(version, newest) <= 0) errors.push(`${version} is not after ${SHIM}@${newest}, the newest version on the registry.`)
    if (!previous && all.length) errors.push(`No release tag before ${TAG_PREFIX}${version} is visible, but the registry has ${SHIM} (newest ${newest}): the tags were not fetched, or were deleted. Fetch them (fetch-depth: 0) and run again.`)
    const p = await facts.registry(SHIM, version)
    if (p.state === 'present' && p.gitHead !== facts.head)
      errors.push(`${SHIM}@${version} is on the registry already, published from ${p.gitHead ? short(p.gitHead) : 'an unknown commit'}, not ${short(facts.head)}: npm never takes a version twice. Release the next version instead.`)
    if (previous) {
      const q = await facts.registry(SHIM, previous.version)
      if (q.state !== 'present') errors.push(`${SHIM}@${previous.version} (${previous.name}) is not on the registry: finish or abandon that release first, or the two race for npm's dist-tags.`)
    }
  } catch (e) {
    errors.push(`The npm registry did not answer (${e?.message ?? e}); nothing is published without knowing what is there. Re-run the job.`)
  }
}

async function rehearsalCheck({ facts, ref, version, errors, notes }) {
  try {
    const run = (await facts.rehearsals()).find(
      (r) => r.event === 'workflow_dispatch' && r.conclusion === 'success' && r.head_sha === facts.head && r.display_title === `rehearse ${version}`,
    )
    const again = `Delete the tag, rehearse ${version} on this commit, then tag it again.`
    if (!run) {
      errors.push(`No successful rehearsal of ${version} on ${short(facts.head)}: nothing has verified this commit. ${again}`)
      return ''
    }
    const kept = await facts.kept(run.id, facts.targets)
    const gone = facts.targets.filter((t) => !kept.includes(t))
    if (gone.length) errors.push(`Rehearsal run ${run.id} (${run.html_url}) no longer has its build of ${gone.join(', ')}, which this tag would publish. ${again}`)
    notes.push(`Rehearsal run ${run.id} (${run.html_url}) passed for ${version} on ${short(facts.head)}: its builds are published, and verify is not run again.`)
    return String(run.id)
  } catch (e) {
    errors.push(`GitHub did not answer whether ${ref} was rehearsed (${e?.message ?? e}); nothing is published without knowing. Re-run the job.`)
    return ''
  }
}

const short = (sha) => String(sha ?? '').slice(0, 12)

const REGISTRY = String(process.env.RELEASE_GUARD_REGISTRY || 'https://registry.npmjs.org').replace(/\/+$/, '')

async function published(name) {
  const r = await fetch(`${REGISTRY}/${encodeURIComponent(name).replace('%40', '@')}`, { headers: { accept: 'application/vnd.npm.install-v1+json' }, signal: AbortSignal.timeout(20_000) })
  if (r.status === 404) return []
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return Object.keys((await r.json()).versions ?? {})
}

async function registry(name, version) {
  const r = await fetch(`${REGISTRY}/${encodeURIComponent(name).replace('%40', '@')}/${encodeURIComponent(version)}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) })
  if (r.status === 404) return { state: 'absent' }
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const v = await r.json()
  return { state: 'present', gitHead: typeof v.gitHead === 'string' ? v.gitHead : null }
}

async function rehearsals(head) {
  return (await askGitHub(`actions/workflows/release.yml/runs?event=workflow_dispatch&status=success&head_sha=${head}&per_page=100`)).workflow_runs
}

const publishedTargets = () => Object.keys(JSON.parse(readFileSync(new URL('../packaging/npm/centralu/package.json', import.meta.url), 'utf8')).optionalDependencies).map((name) => name.split('/')[1])

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function isAncestor(a, b) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', a, b], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

async function main() {
  const env = process.env
  const head = git(['rev-parse', 'HEAD'])
  const main = env.DEFAULT_BRANCH || 'main'
  const result = await decide({
    event: env.GITHUB_EVENT_NAME,
    ref: env.GITHUB_REF_NAME,
    inputs: { dryRun: env.INPUT_DRY_RUN ?? '', alsoLatest: env.INPUT_ALSO_LATEST ?? '', version: env.INPUT_VERSION ?? '' },
    source: schemeOf(readFileSync(BRAND, 'utf8')),
    tags: git(['tag', '--list', `${TAG_PREFIX}[0-9]*`]).split('\n').filter(Boolean),
    head,
    shallow: git(['rev-parse', '--is-shallow-repository']) === 'true',
    ancestor: async (tag) => isAncestor(`refs/tags/${tag}^{commit}`, head),
    onMain: async () => isAncestor(head, `refs/remotes/origin/${main}`),
    registry,
    published,
    rehearsals: () => rehearsals(head),
    kept: keptTargets,
    targets: publishedTargets(),
  })
  for (const n of result.notes) console.log(`::notice::${n}`)
  for (const e of result.errors) console.log(`::error::${e}`)
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `version=${result.version}\ndry_run=${result.dryRun}\nalso_latest=${result.alsoLatest}\nscheme=${result.scheme ?? ''}\nrehearsal=${result.rehearsal}\n`)
  if (env.GITHUB_STEP_SUMMARY) {
    const lines = [`## centralu ${result.version || '(no version)'}`, '']
    if (!result.ok) lines.push('**Refused.** Nothing was built or published:', '', ...result.errors.map((e) => `- ${e}`), '')
    else if (result.dryRun === 'false') lines.push('**Publishing.** Each publish waits for approval on the `npm-publish` environment.', '')
    else lines.push('**Rehearsal.** Builds and `npm pack` only: nothing reaches the registry and no approval is asked for.', '', 'The shim job will warn that the platform packages are not on the registry at this version. That is correct: this run published none.', '')
    for (const n of result.notes) lines.push(`- ${n}`)
    lines.push(`- version from: ${result.scheme === 'tag' ? 'the tag (or the rehearsal input)' : 'not read'}`, `- move the \`latest\` dist-tag: \`${result.alsoLatest}\``, `- triggered by: \`${env.GITHUB_EVENT_NAME}\` \`${env.GITHUB_REF_NAME}\``)
    appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`)
  }
  process.exitCode = result.ok ? 0 : 1
}

if (isMain(import.meta.url)) await main()
