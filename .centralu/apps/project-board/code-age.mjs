import { APP_DIR } from './config.mjs'
import { git, GitError } from './git.mjs'
import { COMPARE_FILES_MAX, GitHubError, readBehind, readRepo } from './github.mjs'
import { now as clock } from './clock.mjs'
import { plural } from './util.mjs'

const dirEnv = process.env.PROJECT_BOARD_CODE_DIR
const codeDir = () => (dirEnv !== undefined ? dirEnv || null : APP_DIR)
const KEEP_MS = Number(process.env.PROJECT_BOARD_CODE_CHECK_MS ?? 5 * 60_000)

async function headOf(dir) {
  try {
    return (await git(dir, ['rev-parse', 'HEAD'])).trim() || null
  } catch (e) {
    if (e instanceof GitError) return null
    throw e
  }
}

const LOADED = codeDir() ? await headOf(codeDir()) : null

let kept = { at: -Infinity, key: '', value: null }
let asking = null
const branches = new Map()

async function ask(repo, dir) {
  const current = await headOf(dir)
  if (!LOADED || !current) return null
  try {
    if (!branches.has(repo)) branches.set(repo, (await readRepo(repo)).defaultBranch)
    const defaultBranch = branches.get(repo)
    const ahead = await readBehind(repo, LOADED, defaultBranch)
    const moved = current !== LOADED
    if (!ahead || (ahead.behind === 0 && !moved)) return null
    const app = (await git(dir, ['rev-parse', '--show-prefix'])).trim()
    const appChanged = ahead.behind > 0 && (ahead.files === null || ahead.files.length >= COMPARE_FILES_MAX || ahead.files.some((f) => f.startsWith(app)))
    const lines = []
    if (ahead.behind > 0) lines.push(`Board code: ${plural(ahead.behind, 'commit')} behind ${defaultBranch} (running ${LOADED.slice(0, 7)})${appChanged ? ', and the board app changed since' : ', none of them in the board app'}.`)
    if (moved) lines.push(`The checkout is at ${current.slice(0, 7)} now, not at ${LOADED.slice(0, 7)} as the app started: it runs the code it started with until it is restarted.`)
    return { head: LOADED, current, moved, behind: ahead.behind, appChanged, branch: defaultBranch, text: lines.join(' ') }
  } catch (e) {
    if (e instanceof GitHubError || e instanceof GitError) return undefined
    throw e
  }
}

export async function codeAge(repo, now = clock()) {
  const dir = codeDir()
  if (!dir) return null
  const key = `${repo}|${dir}`
  if (kept.key !== key) kept = { at: -Infinity, key, value: null }
  if (now - kept.at >= KEEP_MS) {
    asking ??= ask(repo, dir)
      .then(
        (value) => void (kept = { at: clock(), key, value: value === undefined ? kept.value : value }),
        () => void (kept = { ...kept, at: clock() }),
      )
      .finally(() => (asking = null))
  }
  return kept.value
}

export function staleWarning(age, { queue, guard }) {
  if (!age?.appChanged) return null
  const what = [queue ? 'the merge queue' : null, guard ? 'the main guard' : null].filter(Boolean).join(' and ')
  if (!what) return null
  return `Warning: this instance drives ${what} with board code ${plural(age.behind, 'commit')} behind ${age.branch}. It lacks later fixes (an old main guard once filed wrong reverts, #2087): ${age.moved ? 'restart the app (its checkout was updated since it started)' : 'update its checkout (git pull --ff-only) and restart the app'}${guard ? ', or stop the guard here (queue-driver.json {"drive": false})' : ''}.`
}
