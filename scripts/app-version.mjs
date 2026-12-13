import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export const PLACEHOLDER = '0.0.0-dev'

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/

export function checkAppVersion(version, what = 'the version') {
  if (typeof version !== 'string' || !SEMVER.test(version)) {
    throw new Error(`${what} is not a version (SemVer, no build metadata): ${JSON.stringify(version)}`)
  }
  if (version.split(/[.-]/).some((p) => /^\d+$/.test(p) && !Number.isSafeInteger(Number(p)))) throw new Error(`${what} has a number too large: ${version}`)
  return version
}

export function releaseTag(cwd = ROOT) {
  let tag
  try {
    tag = execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
  return checkAppVersion(tag.slice(1), `the release tag ${tag}`)
}

export function resolveAppVersion({ env = process.env, cwd = ROOT, fallback = false } = {}) {
  const set = env.CENTRALU_VERSION
  if (set) return checkAppVersion(set, 'CENTRALU_VERSION')
  const tag = releaseTag(cwd)
  if (tag) return tag
  if (fallback) return PLACEHOLDER
  throw new Error(
    'no version to build: CENTRALU_VERSION is not set and no release tag (v*) is reachable from HEAD. ' +
      'Fetch the tags (git fetch --tags; a shallow checkout has none), or set CENTRALU_VERSION.',
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(resolveAppVersion({ fallback: process.argv.includes('--fallback') }))
  } catch (e) {
    console.error(`app-version: ${e.message}`)
    process.exitCode = 1
  }
}
