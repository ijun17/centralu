import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DATA_DIR, DATA_DIR_DEV } from '@cc/protocol'
import { fakeInstall, HOST_TEST_ARCHIVE } from '../packages/agent-host/src/adapters/antigravity/agent-files.test-helpers.js'
import { AntigravityAdapter, antigravityProfile, type AgyProfile } from '../packages/agent-host/src/adapters/antigravity/index.js'
import { fileURLToPath } from 'node:url'
import { realOs } from '../packages/agent-host/src/os/real.js'
import { execTool } from '../packages/agent-host/src/tool-run.js'
import type { AgentAdapter, AgentProcess, AgentSpawnSpec } from '../packages/agent-host/src/adapters/contract.js'

export function signedInAgy(folder: string): (spawn: (spec: AgentSpawnSpec) => AgentProcess) => AgentAdapter {
  const at = resolve(folder)
  const real = (path: string) => (existsSync(path) ? realpathSync.native(path) : path).toLowerCase()
  const seen = real(at)
  for (const own of [DATA_DIR, DATA_DIR_DEV].map((d) => resolve(homedir(), d))) {
    const ownSeen = real(own)
    if (realOs().paths.inside(ownSeen, seen)) throw new Error(`--agy-data names the person's own data folder (${own}): give a scratch one`)
  }
  return (spawn) => new AntigravityAdapter(antigravityProfile({ dataDir: at }), spawn)
}

export const AGY_MODEL = 'gemini-3.8-flash-low'

const MODEL_PROXY = fileURLToPath(new URL('./frames-record-agy-model.mjs', import.meta.url))

export function temporaryAgy(parent: string, scenario: string, signedOut: boolean): { adapter(spawn: (spec: AgentSpawnSpec) => AgentProcess): AgentAdapter; finish(): void } {
  const dir = join(parent, `agy-${scenario}`)
  const profile = antigravityProfile({ dataDir: dir })
  fakeInstall(profile.home, HOST_TEST_ARCHIVE)
  const home = join(dir, 'home')
  mkdirSync(home, { recursive: true })
  const real = join(homedir(), '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  const copy = join(profile.home.geminiHome, 'antigravity-cli', 'antigravity-oauth-token')
  if (!signedOut) {
    if (!existsSync(real)) throw new Error('agy is not signed in: sign in with the agy CLI first')
    mkdirSync(dirname(copy), { recursive: true })
    copyFileSync(real, copy)
  }
  const before = signedOut ? '' : readFileSync(copy, 'utf8')
  let version: Promise<string> | undefined
  const recorded: AgyProfile = {
    ...profile,
    async launch(opts) {
      const started = await profile.launch(opts)
      if (!started) throw new Error('the profile does not launch')
      return { ...started, command: process.execPath, args: [MODEL_PROXY, AGY_MODEL, 'agy', 'acp', '--gemini-dir', profile.home.geminiHome, '--disable-telemetry'], env: { ...started.env, HOME: home, USERPROFILE: home } }
    },
    installedVersion: () =>
      (version ??= execTool('agy', ['--version'], { timeoutMs: 30_000 }).then(
        (r) => r.stdout.trim(),
        (e: unknown) => {
          version = undefined
          throw e
        },
      )),
  }
  let done = false
  return {
    adapter: (spawn) => new AntigravityAdapter(recorded, spawn),
    finish() {
      if (done || signedOut) return
      done = true
      if (!existsSync(copy) || !existsSync(real)) return
      const now = readFileSync(copy, 'utf8')
      if (now === before) return
      if (readFileSync(real, 'utf8') !== before) return console.error("[record] the sign-in was refreshed during the run, and the person's own file was too: left as it is")
      const next = `${real}.${process.pid}.tmp`
      writeFileSync(next, now, { mode: 0o600 })
      renameSync(next, real)
      console.log("[record] the sign-in was refreshed during the run: kept in the person's token file")
    },
  }
}
