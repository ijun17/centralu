import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { DATA_DIR, DATA_DIR_DEV } from '@cc/protocol'
import { fakeInstall, HOST_TEST_ARCHIVE } from '../packages/agent-host/src/adapters/antigravity/agent-files.test-helpers.js'
import { AntigravityAdapter, antigravityProfile, type AgyProfile } from '../packages/agent-host/src/adapters/antigravity/index.js'
import { fileURLToPath } from 'node:url'
import { execTool } from '../packages/agent-host/src/tool-run.js'
import type { AgentAdapter, AgentProcess, AgentSpawnSpec } from '../packages/agent-host/src/adapters/contract.js'

/**
 * Antigravity as Centralu installs and runs it, from a scratch data folder the person signed in to through a host started on
 * it (#2612), used as it is: no sign-in is copied. The run adds its conversations there, so the person's own data folder is
 * refused. The agent still runs under the real home, where it keeps its own `~/.gemini/antigravity/bin`
 */
export function signedInAgy(folder: string): (spawn: (spec: AgentSpawnSpec) => AgentProcess) => AgentAdapter {
  const at = resolve(folder)
  // Through a link, and in any case: Windows' and macOS's folders ignore it
  const real = (path: string) => (existsSync(path) ? realpathSync.native(path) : path).toLowerCase()
  const seen = real(at)
  for (const own of [DATA_DIR, DATA_DIR_DEV].map((d) => resolve(homedir(), d))) {
    const ownSeen = real(own)
    if (seen === ownSeen || seen.startsWith(ownSeen + sep)) throw new Error(`--agy-data names the person's own data folder (${own}): give a scratch one`)
  }
  return (spawn) => new AntigravityAdapter(antigravityProfile({ dataDir: at }), spawn)
}

/** The cheapest model `agy models` offers that is Google's own flash, at its lowest thinking level: a recording only needs the frames */
export const AGY_MODEL = 'gemini-3.8-flash-low'

const MODEL_PROXY = fileURLToPath(new URL('./frames-record-agy-model.mjs', import.meta.url))

/**
 * Antigravity as the installed `agy` runs it (`agy acp`), in a folder of its own: the profile's data folder, `GEMINI_HOME`, `--gemini-dir`
 * and the process's home are all inside the run's temporary folder, so no setting, skill, conversation or log of the person's is read or
 * written. It holds a copy of the sign-in token alone (none for a signed-out scenario). The agent refreshes the access token from the
 * refresh token; if the copy changed, `finish` puts it back into the person's file unless that file changed meanwhile, as Codex's is.
 * The adapter is the real one with the real profile, but for what it starts: `agy acp` in place of the registry's server, and the
 * version it reports. `agy acp` is another program than the registry's `antigravity-acp` Centralu installs, whatever their versions
 * (docs/plans/antigravity-acp.md §10.1), so its recordings go to a temporary folder outside the repository (`frames-record.mts`).
 */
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
