import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { gitCommitsSince } from '../dev-services/git.js'
import { fixtureGit, removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

vi.mock('../dev-services/git.js', async (original) => {
  const real = await original<typeof import('../dev-services/git.js')>()
  return { ...real, gitCommitsSince: vi.fn(real.gitCommitsSince) }
})

const root = tempRoot('cc-session-commits-')
const repo = `${root}/repo`
const elsewhere = `${root}/elsewhere`
const remote = `${root}/remote`
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const CALL_AT = 1_800_000_000
const EARLIER = CALL_AT - 1
const SAME_SECOND = CALL_AT
const DURING = CALL_AT + 5

const dated = (seconds: number) => ({ ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: `@${seconds} +0000`, GIT_COMMITTER_DATE: `@${seconds} +0000` })
let made = 0
function commit(seconds: number, folder = repo): string {
  fixtureGit(folder, ['commit', '-q', '--allow-empty', '-m', `made ${++made}`], { env: dated(seconds) })
  return fixtureGit(folder, ['rev-parse', 'HEAD']).trim()
}
const looseCommit = (message: string, seconds: number) => fixtureGit(repo, ['commit-tree', EMPTY_TREE, '-m', message], { env: dated(seconds) }).trim()

beforeAll(() => {
  fixtureGit(root, ['init', '-q', '-b', 'main', repo])
  fixtureGit(repo, ['mktree'], { input: '' })
  commit(EARLIER)
  fixtureGit(repo, ['worktree', 'add', '-q', '-b', 'side', elsewhere])
  fixtureGit(root, ['init', '-q', remote])
  fixtureGit(repo, ['config', 'remote.origin.url', remote])
  fixtureGit(repo, ['config', 'remote.origin.promisor', 'true'])
})
afterAll(() => removeTree(root))
beforeEach(() => {
  vi.mocked(gitCommitsSince).mockClear()
  vi.useFakeTimers({ toFake: ['Date'], now: CALL_AT * 1000 + 900 })
})
afterEach(() => void vi.useRealTimers())

const command = 'git commit -qm "x"'

async function world() {
  const w = managerWorld()
  const project = await trustedProject(w.rpc, repo)
  const start = async () => {
    const { id } = await w.mgr.starts.createSession({ projectId: project.id, cwd: repo, tool: 'claude' })
    const handle = w.adapter.last!
    const begins = (title = command, tool = 'Bash', callId = 'c1') => handle.emitEvent({ type: 'tool_call', sessionId: id, callId, summary: { tool, title, paths: [] } })
    const ends = (output = '', ok = true, callId = 'c1') => handle.emitEvent({ type: 'tool_result', sessionId: id, callId, ok, summary: output.slice(0, 2000), output })
    return { id, handle, begins, ends }
  }
  const names = async (...rows: [string, string][]) => {
    await Promise.all(vi.mocked(gitCommitsSince).mock.results.map((asked) => asked.value))
    expect(w.store.sessions.commitSessions(project.id).map((c) => [c.sha, c.sessionId]).sort()).toEqual(rows.sort())
  }
  return { start, names }
}

it('a quiet commit is named by HEAD of the session’s folder, and by nothing the output shows from before the call', async () => {
  const w = await world()
  const s = await w.start()
  const older = commit(EARLIER)
  s.begins()
  const mine = commit(DURING)
  s.ends(`${older} the one before`)
  await w.names([mine, s.id])
})

it('a command that only mentions git commit names nobody, whatever HEAD is and whatever it prints', async () => {
  const w = await world()
  const s = await w.start()
  const older = commit(EARLIER)
  s.begins("cat > note.md <<'E'\nthen git commit\nE\n")
  s.ends(`[main ${older.slice(0, 7)}] made by someone else`)
  await w.names()
})

it('commits made in another folder are named by the ids the command shows, all of them, also when it failed after them', async () => {
  const w = await world()
  const s = await w.start()
  commit(EARLIER)
  s.begins(`cd ${elsewhere} && ${command} && ${command} && pnpm test`)
  const [first, second] = [commit(DURING, elsewhere), commit(DURING, elsewhere)]
  s.ends(`[side ${first.slice(0, 7)}] x\n\u001b[33m${second.slice(0, 9)}\u001b[m x\n1 test failed`, false)
  await w.names([first, s.id], [second, s.id])
})

it('a call that was refused or failed takes no commit it does not show: HEAD may be the person’s own', async () => {
  const w = await world()
  const s = await w.start()
  s.begins()
  commit(DURING)
  s.ends('Not run: the request was refused.', false)
  await w.names()
})

it('git counts whole seconds: a commit of the second in which the call began counts as made by it', async () => {
  const w = await world()
  const s = await w.start()
  s.begins()
  const mine = commit(SAME_SECOND)
  s.ends()
  await w.names([mine, s.id])
})

it('ids git cannot place cost the others nothing: ambiguous, unknown, too long, not a commit, and more of them than a command line holds', async () => {
  const w = await world()
  const s = await w.start()
  commit(EARLIER)
  const [one, other] = [looseCommit('m3725', 1_700_000_000), looseCommit('m36315', 1_700_000_000)]
  expect(one.slice(0, 7)).toBe(other.slice(0, 7))
  expect(one).not.toBe(other)
  s.begins(`cd ${elsewhere} && ${command} && git log`)
  const mine = commit(DURING, elsewhere)
  const many = Array.from({ length: 5000 }, (_, i) => i.toString(16).padStart(40, 'a')).join('\n')
  s.ends(`--all\n--output=${root}/written\n${one.slice(0, 7)}\ndeadbeef\n${'1234567890'.repeat(4)}\n${'f'.repeat(64)}\n${EMPTY_TREE}\n${many}\n${mine.slice(0, 7)}`)
  await w.names([mine, s.id])
})

it('a commit that only the remote of a partial clone holds is neither fetched nor named', async () => {
  const w = await world()
  const s = await w.start()
  commit(EARLIER)
  s.begins(`${command} && git ls-remote`)
  s.ends(`${commit(DURING, remote)}\trefs/heads/main`)
  await w.names()
})

it('the first session a commit was named for keeps it, though another call in the same folder ends later', async () => {
  const w = await world()
  const [slow, quick] = [await w.start(), await w.start()]
  slow.begins('git commit -qm "y" && pnpm test')
  quick.begins()
  const mine = commit(DURING)
  quick.ends()
  await w.names([mine, quick.id])
  const next = commit(DURING, elsewhere)
  slow.ends(next)
  await w.names([mine, quick.id], [next, slow.id])
})

it('a step of a sub-agent is judged by its own call, not by one of the same id elsewhere', async () => {
  const w = await world()
  const s = await w.start()
  commit(EARLIER)
  s.begins('ls')
  const step = (step: Extract<NormalizedEvent, { type: 'subagent_event' }>['step']) => s.handle.emitEvent({ type: 'subagent_event', sessionId: s.id, parentCallId: 'run', step })
  step({ type: 'tool_call', sessionId: s.id, callId: 'c1', summary: { tool: 'Bash', title: command, paths: [] } })
  const mine = commit(DURING)
  step({ type: 'tool_result', sessionId: s.id, callId: 'c1', ok: true, summary: '' })
  await w.names([mine, s.id])
})

it('git is asked only about a shell command that speaks of a commit, not about a search or a mini app call whose words read like one', async () => {
  const w = await world()
  const s = await w.start()
  s.begins('Grep: git commit', 'Grep', 'c1')
  s.begins(JSON.stringify({ text: 'read what each commit says' }), 'mcp__centralu__miniapp', 'c2')
  s.begins(command, 'PowerShell', 'c3')
  s.begins('ls', 'Bash', 'c4')
  const [shown, mine] = [commit(DURING, elsewhere), commit(DURING)]
  s.ends(shown, true, 'c1')
  s.ends(shown, true, 'c2')
  s.ends(shown, true, 'c4')
  expect(gitCommitsSince).not.toHaveBeenCalled()
  s.ends('', true, 'c3')
  await w.names([mine, s.id])
})
