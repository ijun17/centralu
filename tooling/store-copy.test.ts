import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { agentFence, fencedEnv, stubStarts, STUBBED } from '../e2e/fixtures/agent-fence.js'
import { seedHeavyStore } from '../e2e/fixtures/heavy-store.js'
import { copyStore, scrubStore, storeRun, withCopy } from '../e2e/fixtures/store-copy.js'
import { createAdapters } from '../packages/agent-host/src/adapters/registry.js'
import { whichTool } from '../packages/agent-host/src/env-path.js'
import { toolExecutable } from '../packages/agent-host/src/tool-launch.js'
import { PERSON } from '../packages/agent-host/src/kernel/address.js'
import { rpc } from '../packages/agent-host/src/lifecycle/host-process.test-helpers.js'
import { TEST_HOST_ENV } from '../packages/agent-host/src/updates/updates.test-helpers.js'
import { SLOW } from './test-timing.js'

/*
 * perf-memory's `--store` (#2792 step C): a copy of a person's real store, scrubbed of what would make the host act
 * outward before a host starts on it, and a host that can start no real program whatever the copy says.
 */

const ROOT = join(import.meta.dirname, '..')
const dirs: string[] = []
const hosts: ChildProcess[] = []
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), 'centralu-store-copy-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  for (const h of hosts.splice(0)) {
    if (h.exitCode !== null) continue
    const exited = new Promise((r) => h.once('exit', r))
    h.kill('SIGKILL')
    await exited
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/**
 * A store as a person's could be: sessions, mail, a grid, and the rows a host acts on (`armed`). Seeded once for the
 * file: it is most of each test's time (0.7 s on a desktop, past vitest's limit on a loaded Windows runner, #2858), and
 * every test only reads it, through a copy of its own
 */
let person: { from: string; sessionId: string }
let personRoot: string
beforeAll(() => {
  personRoot = mkdtempSync(join(tmpdir(), 'centralu-store-copy-person-'))
  const from = join(personRoot, 'store')
  person = { from, sessionId: seedHeavyStore(from, 'small', 1, { mailAt: Date.now() }).longSessionId }
}, 60_000 * SLOW)
afterAll(() => rmSync(personRoot, { recursive: true, force: true }))
const personStore = () => person

describe('a copied store', () => {
  it('copies the folder given and refuses one without a store', () => {
    const { from } = personStore()
    const db = copyStore(from, join(fresh(), 'data'))
    const longest = storeRun(db).longSessionId
    // The steps open sessions by their sidebar rows: an archived one has none, however long
    withCopy(db, ({ sql }) => sql.prepare(`UPDATE sessions SET deleted_at = 1 WHERE id = ?`).run(longest))
    const run = storeRun(db)
    expect(run.longSessionId).not.toBe(longest)
    expect(run.sessions.map((s) => s.id)).not.toContain(longest)
    expect(() => copyStore(fresh(), join(fresh(), 'data'))).toThrow(/no store\.db/)
  })

  it('refuses the real data folder however it is named: inside it, in other letters where case is ignored, or by a link to its store', () => {
    // A stand-in for the real data folder, named the way this shell would name one (`CC_DATA_DIR`)
    const real = join(fresh(), 'real')
    const { from } = personStore()
    copyStore(from, join(real, 'inside'))
    vi.stubEnv('CC_DATA_DIR', real)
    expect(() => copyStore(join(real, 'inside'), join(fresh(), 'data'))).toThrow(/real data folder/)
    if (process.platform !== 'linux') expect(() => copyStore(join(real, 'inside').toUpperCase(), join(fresh(), 'data'))).toThrow(/real data folder/)
    // A link to a file needs no rights on POSIX only
    if (process.platform !== 'win32') {
      const linked = fresh()
      symlinkSync(join(real, 'inside', 'store.db'), join(linked, 'store.db'))
      expect(() => copyStore(linked, join(fresh(), 'data'))).toThrow(/real data folder/)
    }
    expect(storeRun(copyStore(from, join(fresh(), 'data'))).sessions.length).toBeGreaterThan(0)
  })
})

describe('the fence', () => {
  it('stubs every program a shipped adapter starts', () => {
    const tools = [...createAdapters({ git: async () => '' }).keys()]
    // Antigravity starts `agy` (or the `antigravity` launcher); every other adapter's CLI is named as its tool
    expect(STUBBED).toEqual(expect.arrayContaining(tools.map((t) => (t === 'antigravity' ? 'agy' : t))))
  })

  // On every OS: the host's own lookup finds each stub, and Claude's path is the stub, so the SDK's bundled one is never started
  it('puts a stub where the host looks for each program', () => {
    const work = fresh()
    const fence = agentFence(join(work, 'fence'), join(work, 'home'))
    const env = fencedEnv(process.env, fence)
    const bin = join(work, 'fence', 'bin')
    const inBin = (path: string | null) => path !== null && relative(bin, path) !== '' && !relative(bin, path).startsWith('..')
    for (const name of STUBBED) expect(inBin(whichTool(name, env)), `${name}: ${whichTool(name, env)}`).toBe(true)
    expect(inBin(toolExecutable('claude', undefined, env)), String(toolExecutable('claude', undefined, env))).toBe(true)
  })

  /*
   * The second fence holds whatever the store says: a session start on the scrubbed copy reaches the stub, not the
   * person's claude nor the SDK's bundled one. POSIX: Node starts no `.cmd`, so on Windows the stub is found (the test
   * above) and its start fails before it runs, writing nothing down
   */
  it.skipIf(process.platform === 'win32')('a session start on the scrubbed copy reaches the stub, not the person’s claude nor the SDK’s own', async () => {
    const { from } = personStore()
    const work = fresh()
    const dataDir = join(work, 'data')
    const home = join(work, 'home')
    mkdirSync(home)
    const db = copyStore(from, dataDir)
    scrubStore(db)
    const project = storeRun(db).projects[0]!
    mkdirSync(project.path, { recursive: true })
    const fence = agentFence(join(work, 'fence'), home)
    const token = 'store-copy-token-0123456789abcdef'
    const host = spawn(process.execPath, ['--import', 'tsx', 'packages/agent-host/src/main.ts', '--db', db, '--port', '0', '--without-user-settings'], {
      cwd: ROOT,
      env: { ...fencedEnv(process.env, fence), CC_DATA_DIR: dataDir, HOME: home, CC_HOST_TOKEN: token, ...TEST_HOST_ENV },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    hosts.push(host)
    let err = ''
    host.stderr.on('data', (d: Buffer) => (err += String(d)))
    const port = await new Promise<number>((resolve, reject) => {
      let out = ''
      host.stdout.on('data', (d: Buffer) => {
        out += String(d)
        const line = out.split('\n').find((l) => l.includes('"ready":true'))
        if (line) resolve((JSON.parse(line) as { port: number }).port)
      })
      host.once('exit', (code) => reject(new Error(`the host exited (${code}) before its ready line:\n${err}`)))
    })
    // A start the person asks for, in a project of the copy trusted again: the strongest a missed row could ask
    await rpc(port, token, 'projects.setTrusted', { projectId: project.id, trusted: true })
    await rpc(port, token, 'agents.createSession', { projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'ask' }).catch(() => {})
    // The session's launch through the SDK, not a `--version` the host's detection runs
    await expect.poll(() => stubStarts(fence).some((s) => s.name === 'claude' && s.argv.includes('--output-format')), { timeout: 30_000 * SLOW }).toBe(true)
  }, 90_000 * SLOW)
})

/** Arms the copy with one of each row a host acts on by itself, as a person's store may hold them */
function arm(db: string, sessionId: string): void {
  withCopy(db, (copy) => {
    copy.machines.addLinkedMachine({ id: 'm1', name: 'laptop', sshTarget: 'me@laptop', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null })
    const sql = copy.sql
    const toSessions = sql.prepare<[], { message_id: string; recipient: string }>(`SELECT message_id, recipient FROM mail_recipients WHERE recipient LIKE 'session:%' LIMIT 2`).all()
    expect(toSessions).toHaveLength(2)
    const [due, owed] = toSessions as [{ message_id: string; recipient: string }, { message_id: string; recipient: string }]
    const now = Date.now()
    sql.exec(`
      INSERT INTO machine_headers (machine_id, kind, item_id, info) VALUES ('m1', 'session', 'r1', '{}');
      INSERT INTO grid_layout (panel_key, kind, project_id, app_id, position) VALUES ('app:p/board', 'app', 'p', 'board', 90);
      INSERT INTO grid_layout (panel_key, kind, remote_session_id, app_machine, position) VALUES ('remote:m1/r1', 'session', 'r1', 'm1', 91);
      UPDATE projects SET trusted = 1;
      INSERT INTO app_permissions (app_key, project_id, capability, text, decision, uses_stamp, decided_at) VALUES ('p/board', NULL, 'net', 'x', 'allow', 's', 1);
      INSERT INTO approval_rules (scope, matcher, decision, created_at) VALUES ('global', '*', 'allow', 1);
      INSERT OR REPLACE INTO app_settings (key, value) VALUES ('compact_then:${sessionId}', '{}'), ('links.slotHighWater', '3'), ('mail_hubs', '[]'), ('remote_agents', '[]'),
        ('hub.pendingProjectDeletes', '[]'), ('hub.pendingSessionMarks', '[]'), ('apps.adoptedUserApps', '[]'), ('updates.auto', 'true');
    `)
    sql.prepare(`UPDATE sessions SET interruption = ?, worktree_base = 'main' WHERE id = ?`).run(JSON.stringify({ reason: 'network', autoContinue: { at: now, tries: 0 } }), sessionId)
    // One delivery waiting, and one delivered that owes an answer: the sweep and the reminder each wake its session
    sql.prepare(`UPDATE mail_recipients SET delivered_at = NULL, read_at = NULL WHERE message_id = ? AND recipient = ?`).run(due.message_id, due.recipient)
    sql.prepare(`UPDATE mail SET needs_reply = 1 WHERE id = ?`).run(owed.message_id)
    sql.prepare(`UPDATE mail_recipients SET delivered_at = ?, settled = NULL, answer_id = NULL WHERE message_id = ? AND recipient = ?`).run(now - 3_600_000, owed.message_id, owed.recipient)
  })
}

describe('the scrub', () => {
  it('leaves nothing in the copy that makes a host act outward, and the person’s own mail as it was', () => {
    const { from, sessionId } = personStore()
    const db = copyStore(from, join(fresh(), 'data'))
    arm(db, sessionId)
    const unreadByPerson = () => withCopy(db, ({ sql }) => sql.prepare<[string], { n: number }>(`SELECT COUNT(*) AS n FROM mail_recipients WHERE recipient = ? AND read_at IS NULL`).get(PERSON)!.n)
    const unread = unreadByPerson()
    withCopy(db, (store) => {
      // Armed: each of these is something the host would act on
      expect(store.machines.listLinkedMachines()).toHaveLength(1)
      expect(store.mailbox.delivery.dueRecipients().some((r) => r.startsWith('session:'))).toBe(true)
      expect(store.mailbox.replies.awaitingRecipients()).not.toHaveLength(0)
    })

    const scrubbed = scrubStore(db)

    withCopy(db, (after) => {
      const sql = after.sql
      const count = (q: string) => sql.prepare<[], { n: number }>(`SELECT COUNT(*) AS n FROM ${q}`).get()!.n
      expect(after.machines.listLinkedMachines()).toEqual([])
      expect(count('machine_headers')).toBe(0)
      expect(after.mailbox.delivery.dueRecipients().filter((r) => r !== PERSON)).toEqual([])
      expect(after.mailbox.replies.awaitingRecipients()).toEqual([])
      const sessions = after.sessions.listSessions()
      expect(sessions.filter((s) => s.interruption?.autoContinue)).toEqual([])
      expect(sessions.map((s) => after.settings.appSetting(`mail_stopped:${s.id}`))).toEqual(sessions.map(() => String(Number.MAX_SAFE_INTEGER)))
      expect(count(`sessions WHERE worktree_base IS NOT NULL`)).toBe(0)
      expect(count(`grid_layout WHERE kind = 'app' OR remote_session_id IS NOT NULL OR app_machine IS NOT NULL`)).toBe(0)
      expect(count(`grid_layout`)).toBeGreaterThan(0)
      expect(after.projects.listProjects().filter((p) => p.trusted)).toEqual([])
      expect(count('app_permissions') + count('approval_rules')).toBe(0)
      expect(count(`app_settings WHERE key LIKE 'compact_then:%' OR key LIKE 'links.%' OR key IN ('mail_hubs', 'remote_agents', 'hub.pendingProjectDeletes', 'hub.pendingSessionMarks', 'apps.adoptedUserApps')`)).toBe(0)
      for (const key of ['updates.auto', 'updates.autoApply', 'agents.autoApplyVersions']) expect(after.settings.appSetting(key), key).toBe('false')
      // What the window reads stays: the person's unread mail, and the hub's own id that every mail id is made with
      expect(unreadByPerson()).toBe(unread)
      expect(after.settings.appSetting('hub.selfId')).not.toBeNull()
      // Counts only, each statement's own
      expect(scrubbed).toMatchObject({ linked_machines: 1, grid_layout: 2, 'sessions.interruption': 1, 'sessions.worktree_base': 1, app_permissions: 1, approval_rules: 1 })
      expect(scrubbed.mail_recipients).toBeGreaterThanOrEqual(2)
    })
  })
})
