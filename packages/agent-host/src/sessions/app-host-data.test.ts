import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionInfo } from '@cc/protocol'
import { PROJECT_MINIAPPS, plantMiniapp } from '../miniapps/runtime/test-helpers.js'
import { brokerSaid, brokerWorld, type BrokerWorld } from './app-broker.test-helpers.js'
import { gitStatusForMiniapp } from '../miniapps/miniapps.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

let w: BrokerWorld

beforeEach(async () => {
  w = await brokerWorld({ plantMiniapp, PROJECT_MINIAPPS })
})

afterEach(async () => {
  await w.dispose()
})

const read = async (caller: SessionInfo, server: string, name: string) => brokerSaid(await w.callFromSession(caller, server, { tool: 'host_data', args: { name } }))

describe('sessions.list', () => {
  it('a project app receives only that project\'s sessions — a name and state, but no conversation content', async () => {
    w.plant('notes', { host: ['sessions.list'] })
    w.rt.refresh()
    const other = join(w.root, 'other')
    execFileSync('git', ['init', '-q', '-b', 'main', other])
    const otherId = (await trustedProject(w.rpc, other)).id
    const prompt = 'plan the launch — the codename is BLUEBIRD, keep it quiet'
    const mine = (await w.rpc('agents.createSession', { projectId: w.projectId, cwd: w.repo, tool: 'claude', initialPrompt: prompt })) as SessionInfo
    await w.rpc('agents.createSession', { projectId: otherId, cwd: other, tool: 'claude' })

    const r = await read(mine, 'app-notes', 'sessions.list')
    expect(r.isError).toBe(false)
    const sessions = (r.structured as { sessions: Record<string, unknown>[] }).sessions
    expect(sessions.map((s) => [s.id, s.project, s.kind, s.tool])).toEqual([[mine.id, 'repo', 'worker', 'claude']])
    expect(Object.keys(sessions[0]!).sort()).toEqual(['appId', 'askedBy', 'asksPerson', 'branch', 'createdAt', 'id', 'kind', 'level', 'live', 'look', 'machine', 'merged', 'name', 'needsAnswer', 'pr', 'project', 'state', 'tool', 'waitingSince'])
    expect(sessions[0]!.name).toBe('plan the launch — the codename is BLUEBI…')
    expect(JSON.stringify(r.structured)).not.toContain('BLUEBIRD')
  })
})

describe('a mini app that is a project of its own (#1141)', () => {
  const board = { appId: 'board', root: true }
  let mine: SessionInfo
  let elsewhere: SessionInfo
  let otherId: string
  let assistant: SessionInfo

  const ids = async () => {
    const r = await read(assistant, 'app-board', 'sessions.list')
    expect(r.isError).toBe(false)
    return (r.structured as { sessions: { id: string }[] }).sessions.map((s) => s.id).sort()
  }

  beforeEach(async () => {
    plantMiniapp(w.root, 'repo', {
      id: 'board',
      server: { command: process.execPath, args: [fileURLToPath(new URL('../miniapps/runtime/test-fixtures/app.mjs', import.meta.url)), '--mode', 'mediation'] },
      uses: { host: ['sessions.list', 'git.status'] },
    })
    w.rt.refresh()
    const other = join(w.root, 'other')
    execFileSync('git', ['init', '-q', '-b', 'main', other])
    otherId = (await trustedProject(w.rpc, other)).id
    assistant = await w.mgr.assistantSlot.assistant()
    mine = (await w.rpc('agents.createSession', { projectId: w.projectId, cwd: w.repo, tool: 'claude' })) as SessionInfo
    elsewhere = (await w.rpc('agents.createSession', { projectId: otherId, cwd: other, tool: 'claude' })) as SessionInfo
    const attached = await w.mgr.assistantSlot.runCentraluTool(assistant.id, 'miniapp', { action: 'find', args: { miniapp: 'board' } })
    expect(attached.text).toMatch(/^board, \d+ tools\./)
  })

  it('receives its own project\'s sessions and git status while nobody ever changed its "Used in" list', async () => {
    expect(['used_in:', 'miniapp_off:'].flatMap((prefix) => w.store.settings.settingKeys(prefix))).toEqual([])
    expect(await ids()).toEqual([mine.id])
    expect(await read(assistant, 'app-board', 'git.status')).toMatchObject({ isError: false, structured: { isRepo: true, branch: 'main' } })
  })

  it('follows its "Used in" list, and hears what to do when its own project is not on it', async () => {
    w.usedIn.write({ projectId: w.projectId, ...board }, [w.projectId, otherId])
    expect(await ids()).toEqual([mine.id, elsewhere.id].sort())
    w.usedIn.write({ projectId: w.projectId, ...board }, [otherId])
    expect(await ids()).toEqual([elsewhere.id])
    expect(await read(assistant, 'app-board', 'git.status')).toMatchObject({
      isError: true,
      text: 'git.status refused: this mini app is not used in the project it is in. Add that project under "Used in" on the mini app in Settings',
    })
  })
})

describe('git.status', () => {
  it('a project app receives that project\'s branch and changed files', async () => {
    w.plant('notes', { host: ['git.status'] })
    w.rt.refresh()
    mkdirSync(join(w.repo, 'docs'))
    writeFileSync(join(w.repo, 'docs', 'plan.md'), 'draft\n')
    const caller = (await w.rpc('agents.createSession', { projectId: w.projectId, cwd: w.repo, tool: 'claude' })) as SessionInfo
    const r = await read(caller, 'app-notes', 'git.status')
    expect(r.isError).toBe(false)
    const status = r.structured as { isRepo: boolean; branch: string; files: { path: string; status: string }[] }
    expect(status.isRepo).toBe(true)
    expect(status.branch).toBe('main')
    expect(status.files.map((f) => [f.path, f.status])).toContainEqual(['docs/plan.md', '?'])
  })
})

describe('git.status when git does not answer (#850 review)', () => {
  it('says so instead of "no branch, clean", and keeps "at least" for a capped count', async () => {
    const unread = vi.fn(async () => [])
    await expect(gitStatusForMiniapp({ isRepo: true, branch: '', changedFiles: 0, unknown: true }, unread)).rejects.toThrow(
      'git did not answer for this project in time',
    )
    expect(unread).not.toHaveBeenCalled()
    expect(await gitStatusForMiniapp({ isRepo: true, branch: 'main', changedFiles: 10_000, more: true }, async () => [])).toEqual({
      isRepo: true,
      branch: 'main',
      changedFiles: 10_000,
      more: true,
      files: [],
    })
  })
})
