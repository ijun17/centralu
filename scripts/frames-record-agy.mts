import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { agyHome, agyPlatformKey, agyProgram, findInstalledAgy } from '../packages/agent-host/src/adapters/antigravity/agent-files.js'
import { fakeInstall, HOST_TEST_ARCHIVE } from '../packages/agent-host/src/adapters/antigravity/agent-files.test-helpers.js'
import { AGY_RELEASE, KNOWN_AGY_RELEASES } from '../packages/agent-host/src/adapters/antigravity/release.js'
import { AntigravityAdapter, antigravityProfile, type AgyProfile } from '../packages/agent-host/src/adapters/antigravity/index.js'
import { fileURLToPath } from 'node:url'
import { execTool } from '../packages/agent-host/src/tool-run.js'
import type { AgentAdapter, AgentProcess, AgentSpawnSpec } from '../packages/agent-host/src/adapters/contract.js'

/** A recording run's agent: the folder prefix its recordings go under, the adapter on it, and the sign-in put back at the end */
type RecordedAgy = { folder: string; adapter(spawn: (spec: AgentSpawnSpec) => AgentProcess): AgentAdapter; finish(): void }

/** The cheapest model `agy models` offers that is Google's own flash, at its lowest thinking level: a recording only needs the frames */
export const AGY_MODEL = 'gemini-3.8-flash-low'

const MODEL_PROXY = fileURLToPath(new URL('./frames-record-agy-model.mjs', import.meta.url))

/**
 * Antigravity as the installed `agy` runs it (`agy acp`), in a folder of its own: the profile's data folder, `GEMINI_HOME`, `--gemini-dir`
 * and the process's home are all inside the run's temporary folder, so no setting, skill, conversation or log of the person's is read or
 * written. It holds a copy of the sign-in token alone (none for a signed-out scenario). The agent refreshes the access token from the
 * refresh token; if the copy changed, `finish` puts it back into the person's file unless that file changed meanwhile, as Codex's is.
 * The adapter is the real one with the real profile, but for what it starts: `agy acp` in place of the registry's server, and the
 * version it reports. `agy acp` is another program than the registry's `antigravity-acp` Centralu installs, whatever their
 * versions (docs/plans/antigravity-acp.md §10.1), so its recordings go to `agy-cli-<version>/`. With `installed`, the run is of
 * that program instead (`installedAgy`).
 */
export function temporaryAgy(parent: string, scenario: string, signedOut: boolean, installed?: string): RecordedAgy {
  const dir = join(parent, `agy-${scenario}`)
  if (installed) return installedAgy(dir, signedOut, installed)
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
  // Asked once, bounded, the first time the adapter wants it; a failure is asked again
  let version: Promise<string> | undefined
  const recorded: AgyProfile = {
    ...profile,
    async launch(opts) {
      const started = await profile.launch(opts)
      if (!started) throw new Error('the profile does not launch')
      // Through the proxy that sets the model (`frames-record-agy-model.mjs`)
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
    folder: 'agy-cli',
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

/**
 * The registry's server as Centralu installed and signed it in under the data folder `data` (read, never written), run in place:
 * the run's own data folder gets the install's marker, so the profile reports its version, and a copy of the sign-in's settings and
 * token file. The copy is not put back: the agent keeps the refresh token it was given. A sign-in whose token is in the macOS
 * Keychain has no file to copy, and is refused
 */
function installedAgy(dir: string, signedOut: boolean, data: string): RecordedAgy {
  const found = findInstalledAgy(agyHome(data, AGY_RELEASE.version), KNOWN_AGY_RELEASES, agyPlatformKey())
  if (!found) throw new Error(`no Antigravity install in ${data}`)
  fakeInstall(agyHome(dir, found.version), found.archive, found.version)
  const profile = antigravityProfile({ dataDir: dir })
  if (!signedOut) {
    const from = join(found.home.geminiHome, 'antigravity-acp')
    const to = join(profile.home.geminiHome, 'antigravity-acp')
    if (!existsSync(join(from, 'acp_token.json'))) throw new Error(`no token file in ${from}: sign in through Centralu first (a Keychain sign-in cannot be copied)`)
    mkdirSync(to, { recursive: true })
    for (const file of ['settings.json', 'acp_token.json']) copyFileSync(join(from, file), join(to, file))
  }
  const program = agyProgram(found.home, found.archive)
  const recorded: AgyProfile = {
    ...profile,
    async launch(opts) {
      const started = await profile.launch(opts)
      if (!started) throw new Error('the profile does not launch')
      return { ...started, command: process.execPath, args: [MODEL_PROXY, AGY_MODEL, program, ...started.args] }
    },
  }
  return { folder: 'antigravity', adapter: (spawn) => new AntigravityAdapter(recorded, spawn), finish() {} }
}
