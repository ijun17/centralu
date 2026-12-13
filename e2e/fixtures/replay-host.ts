import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import type { ToolName } from '@cc/protocol'
import { DRAINED, ENDED, PROBLEM, STARTED } from '../../packages/agent-host/src/adapters/frames/replay-agent.test-helpers.js'
import { Store } from '../../packages/agent-host/src/dev-services/store.js'
import { freePort, hostCall, Relay } from './real-host.js'
import { side, startLinkedHost, type LinkedHost, type Side } from './linked-hosts.js'

const REPLAY_TOKEN = 'e2e-replay-token'
const REPLAY_UI_ORIGIN = 'http://127.0.0.1:5181'
const REPLAY_RELAY_PORT = 5182

export type ReplayHost = { host: LinkedHost; side: Side; relay: Relay; projectId(scenario: string): string; folder(scenario: string): string; run(): ReplayRun; cleanup(): Promise<void> }

export type ReplayRun = {
  stderr(): string
  problems(): string[]
  starts(): number
  toTheEnd(): boolean
  end(sessionId: string): Promise<void>
}

const lines = (text: string, start: string): string[] => text.split('\n').filter((l) => l.startsWith(start))

export async function startReplayHost(scenarios: readonly string[]): Promise<ReplayHost> {
  const s = side('replay')
  const projectId = (scenario: string) => `p-${scenario}`
  const folder = (scenario: string) => join(s.dir, 'projects', scenario)
  const store = new Store(s.db)
  try {
    for (const scenario of scenarios) {
      const path = folder(scenario)
      mkdirSync(path, { recursive: true })
      store.projects.addProject({ id: projectId(scenario), path, name: scenario, trusted: true })
    }
  } finally {
    store.close()
  }
  const host = await startLinkedHost(s, await freePort(), undefined, { agent: 'replay', token: REPLAY_TOKEN, origin: REPLAY_UI_ORIGIN })
  const relay = new Relay(() => host.port)
  try {
    await relay.listen(REPLAY_RELAY_PORT)
  } catch (err) {
    await host.kill()
    rmSync(s.dir, { recursive: true, force: true })
    throw err
  }
  return {
    host,
    side: s,
    relay,
    projectId,
    folder,
    run() {
      const from = host.stderr().length
      const said = () => host.stderr().slice(from)
      const run: ReplayRun = {
        stderr: said,
        problems: () => [...lines(said(), PROBLEM), ...lines(said(), ENDED).filter((l) => !l.includes(' own=0 '))],
        starts: () => lines(said(), STARTED).length,
        toTheEnd: () => lines(said(), DRAINED).length > 0 || lines(said(), ENDED).some((l) => l.endsWith(' later=0')),
        async end(sessionId) {
          await hostCall(host.port, 'agents.deleteSession', { sessionId }, REPLAY_TOKEN)
          await expect.poll(() => lines(said(), ENDED).length >= run.starts(), { timeout: 15_000 }).toBe(true)
        },
      }
      return run
    },
    async cleanup() {
      await relay.close()
      await host.kill()
      rmSync(s.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    },
  }
}

export async function openSession(page: Page, replay: ReplayHost, scenario: string, tool: ToolName, preset: string): Promise<string> {
  const cwd = replay.folder(scenario)
  const made = (await hostCall(replay.host.port, 'agents.createSession', { projectId: replay.projectId(scenario), cwd, tool, permissionPreset: preset }, REPLAY_TOKEN)).result as { id: string }
  await page.getByTestId(`session-row-${made.id}`).click()
  await expect(page.getByTestId('prompt-input')).toBeVisible()
  return made.id
}
