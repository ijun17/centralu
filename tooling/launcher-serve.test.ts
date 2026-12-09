import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, copyFileSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { errorMessage, PROTOCOL_VERSION, type StoreWork, storeWorkWords } from '@cc/protocol'
import { bundleHostScript, bundleInfoText } from '../packages/agent-host/scripts/bundle-host.mjs'
// @ts-expect-error — plain JavaScript, run by bundle.mjs under plain node
import { buildId } from '../packages/agent-host/scripts/build-id.mjs'
import { acquireInstanceLock } from '../packages/agent-host/src/dev-services/instance-lock.js'
import { HostServer, versionMismatchMessage } from '../packages/agent-host/src/transport/server.js'
import { CREDENTIAL_ID_RE as HOST_ID_RE, CREDENTIAL_LABEL_RE as HOST_LABEL_RE, credentialCheck, readCredentialFile } from '../packages/agent-host/src/lifecycle/serve-credentials.js'
import { createRequire } from 'node:module'
import { createHmac, generateKeyPairSync, type KeyObject } from 'node:crypto'
import { hostLinkKey, LINK_AUTH_MARKER, linkAddress, linkPublicKeyOf, linkTranscript, parseLinkPublicKey, signLink, verifyLink } from '../packages/agent-host/src/transport/link-keys.js'
import {
  CARRIED_ENV,
  connectionLine,
  decodeChildSpec,
  DEFAULT_SERVE_PORT,
  detachHow,
  encodeChildSpec,
  installInfo,
  managedLauncherScript,
  parsePointer,
  parseWmiAnswer,
  remoteLayout,
  runDetach,
  runStop,
  STOP_RESERVE_MS,
  LOCK_GRACE_MS,
  SERVE_PID_FILE,
  windowsArg,
  wslCommandLine,
  wmiScript,
  ensureServeState,
  hostCommand,
  hostEnv,
  keyLine,
  launcherScript,
  ensureLauncher,
  mismatchServerVersion,
  parseServeArgs,
  readServeState,
  readyPort,
  recordServePort,
  rotateServeToken,
  pairServe,
  revokeServe,
  verifierOf,
  limitedOf,
  SERVE_STATE_FILE,
  serveDataDir,
  chooseServePort,
  listensHere,
  parseNetstatListening,
  SERVE_PORT_TRIES,
  probeHost,
  askHostToStop,
  heldHere,
  startedByServe,
  foreignHolder,
  lockHolderIsAlive,
  lockHolderPid,
  lockHolder,
  moveIntoSignIn,
  stopServedHost,
  runServe,
  runWindow,
  serveFrom,
  processStartTime,
  processCreatedAt,
  SERVE_STOPPED_FILE,
  STARTING_MAX_MS,
  clearStarting,
  liveStarts,
  markStarting,
  readStarting,
  startingNow,
  storeWork,
  storeWorkText,
  isLockWriter,
  describe as describeServe,
  markStopped,
  readStopped,
  rotateServeLog,
  PAIR_LABEL_RE,
  CREDENTIAL_ID_RE,
  // @ts-expect-error — plain .mjs shipped inside the npm shim, no types on purpose
} from '../packaging/npm/centralu/bin/serve.mjs'
// @ts-expect-error — plain .mjs shipped inside the npm shim, no types on purpose
import { hostDirIn } from '../packaging/npm/centralu/bin/platform.mjs'
// @ts-expect-error — plain .mjs shipped inside the npm shim, no types on purpose
import { isAlive, renameRetrying, replaceFile } from '../packaging/npm/centralu/bin/serve-util.mjs'
// @ts-expect-error — plain .mjs shipped inside the npm shim, no types on purpose
import { changeServeState, noState, STATE_LOCK_MARGIN_MS, STATE_LOCK_STALE_MS } from '../packaging/npm/centralu/bin/serve-files.mjs'
import { eventually, SLOW } from './test-timing.js'
import { freePort } from './free-port.js'
import { ownProcesses } from '../packages/agent-host/src/process.test-helpers.js'
import { pwsh7ModulePath } from '../packages/agent-host/src/links/windows-remote.test-helpers.js'
import { removeTree } from '../packages/agent-host/src/temp-dir.test-helpers.js'
import { TEST_HOST_ENV } from '../packages/agent-host/src/updates/updates.test-helpers.js'
import { OFFLINE_UPDATES_ENV } from '../packages/agent-host/src/updates/updates-machine.js'
import { METHOD_RIGHTS } from '../packages/agent-host/src/rpc.js'

/**
 * `centralu serve` (#82): the host without the app, on a machine the app reaches over SSH. The
 * client runs `centralu serve --connection` there and builds its tunnel and its hello from the
 * answer, so the shape of that line and the token's handling are an interface, tested here.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const CLI = join(ROOT, 'packaging/npm/centralu/bin/centralu.mjs')
const SOURCE_HOST = join(ROOT, 'packages/agent-host/src/main.ts')
const POSIX = process.platform !== 'win32'

const dirs: string[] = []
const started: ChildProcess[] = []
const tempDir = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'cc-serve-')))
  dirs.push(d)
  return d
}
afterEach(async () => {
  // Only processes this file started; anything left after a failed test is ended here
  for (const c of started.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL')
  // Windows can hold a node.exe the test copied and ran for a moment after the process ended (the image lock, or a
  // scanner on a new executable): retry EBUSY rather than fail the cleanup
  await Promise.all(dirs.splice(0).map(removeTree))
})

describe('serve arguments', () => {
  it('starts in the foreground with no port given by default', () => {
    expect(parseServeArgs([])).toEqual({ mode: 'serve', port: null })
  })

  it('takes a port as `--port n` or `--port=n`', () => {
    expect(parseServeArgs(['--port', '9000'])).toEqual({ mode: 'serve', port: 9000 })
    expect(parseServeArgs(['--port=9001'])).toEqual({ mode: 'serve', port: 9001 })
  })

  it.each([['0'], ['65536'], ['abc'], ['-1'], ['80.5']])('refuses the port %j', (raw) => {
    expect(parseServeArgs(['--port', raw]).error).toMatch(/between 1 and 65535/)
  })

  it('refuses `--port` with nothing after it', () => {
    expect(parseServeArgs(['--port']).error).toMatch(/got nothing/)
  })

  it('refuses an unknown option instead of ignoring it', () => {
    expect(parseServeArgs(['--host', '0.0.0.0']).error).toMatch(/unknown option for serve: --host/)
  })

  it('answers `--connection` and `--rotate-token` as their own commands', () => {
    expect(parseServeArgs(['--connection'])).toEqual({ mode: 'connection', port: null })
    expect(parseServeArgs(['--rotate-token'])).toEqual({ mode: 'rotate', port: null })
    expect(parseServeArgs(['--connection', '--rotate-token']).error).toMatch(/separate commands/)
  })

  it('does not let `--connection` name a port, since it reports the one serve uses', () => {
    expect(parseServeArgs(['--connection', '--port', '9000']).error).toMatch(/reports the port serve listens on/)
  })

  it('shows help for --help', () => {
    expect(parseServeArgs(['--help']).mode).toBe('help')
  })

  /** The hub's name, for the host.lock a second Centralu on the folder reads (#1223) */
  it('takes --from <hub> with serve and --detach only, and only a name that cannot break a sentence or a command line', () => {
    expect(parseServeArgs(['--detach', '--from', 'Mac-mini.local'])).toEqual({ mode: 'detach', port: null, from: 'Mac-mini.local' })
    expect(parseServeArgs(['--from=Mac'])).toEqual({ mode: 'serve', port: null, from: 'Mac' })
    expect(parseServeArgs(['--detach', '--from', 'a b']).error).toMatch(/--from needs a computer's name/)
    expect(parseServeArgs(['--detach', '--from']).error).toMatch(/got nothing/)
    expect(parseServeArgs(['--connection', '--from', 'Mac']).error).toMatch(/--from goes with/)
  })
})

describe('the data folder and the state file', () => {
  it('lists exactly the full credentials the host takes: an entry nothing would list opens nothing (#1405)', () => {
    // The two rules are one: what --pair and --revoke take is what the host's reader takes
    expect(HOST_ID_RE.source).toBe(CREDENTIAL_ID_RE.source)
    expect(HOST_LABEL_RE.source).toBe(PAIR_LABEL_RE.source)
    const d = tempDir()
    const key = 'k'.repeat(43)
    const v = verifierOf('h'.repeat(43))
    const entries = [
      { id: 'aaaaaaaa', verifier: v, created: 1 },
      { id: 'zz', label: 'hand', verifier: v, created: 1 },
      { id: 'bbbbbbbb', label: 'with space', verifier: v, created: 1 },
      { id: 'cccccccc', label: 'window', verifier: v, created: 1 },
    ]
    writeFileSync(join(d, SERVE_STATE_FILE), JSON.stringify({ v: 2, key, port: null, full: entries }))
    const listed = (readServeState(d).full as { id: string }[]).map((e) => e.id)
    expect(listed).toEqual(['cccccccc'])
    expect(readCredentialFile(join(d, SERVE_STATE_FILE), (f) => readFileSync(f, 'utf8')).full.map((e) => e.id)).toEqual(listed)
    // And the next write leaves the others out of the file
    pairServe(d, 'hub:laptop')
    const kept = (JSON.parse(readFileSync(join(d, SERVE_STATE_FILE), 'utf8')) as { full: { id: string }[] }).full.map((e) => e.id)
    expect(kept).not.toContain('aaaaaaaa')
    expect(kept).not.toContain('zz')
  })

  it('is ~/.centralu unless CC_DATA_DIR says otherwise', () => {
    expect(serveDataDir({}, '/home/me')).toBe(join('/home/me', '.centralu'))
    expect(serveDataDir({ CC_DATA_DIR: '/srv/cc' }, '/home/me')).toBe('/srv/cc')
  })

  // Permission bits are POSIX's. On Windows serve sets none and the file sits under the profile folder, whose ACL
  // already limits it to the person, SYSTEM and administrators.
  it.skipIf(!POSIX)('creates the token file readable by its owner only (0600)', () => {
    const d = tempDir()
    ensureServeState(d)
    expect(statSync(join(d, SERVE_STATE_FILE)).mode & 0o777).toBe(0o600)
  })

  it.skipIf(!POSIX)('narrows a token file that became readable by others back to 0600', () => {
    const d = tempDir()
    ensureServeState(d)
    chmodSync(join(d, SERVE_STATE_FILE), 0o644)
    ensureServeState(d)
    expect(statSync(join(d, SERVE_STATE_FILE)).mode & 0o777).toBe(0o600)
  })

  it('generates the key once and keeps it across starts and port changes, with no full credential yet (#1405)', () => {
    const d = tempDir()
    const first = ensureServeState(d)
    expect(first.key.length).toBeGreaterThanOrEqual(32)
    expect(first.port).toBeNull()
    expect(first.full).toEqual([])
    // What the launcher's own probes say hello with: the limited credential, derived from the key as the host derives it
    expect(first.token).toBe(limitedOf(first.key))
    recordServePort(d, 9100)
    expect(ensureServeState(d)).toEqual({ ...first, port: 9100 })
  })

  it('keeps a full credential only as its hash, one per label, and withdraws it when asked (#1405)', () => {
    const d = tempDir()
    const hub = pairServe(d, 'hub:mac')
    const again = pairServe(d, 'hub:mac')
    const win = pairServe(d, 'window')
    const file = readFileSync(join(d, SERVE_STATE_FILE), 'utf8')
    for (const t of [hub.token, again.token, win.token]) expect(file).not.toContain(t)
    const state = readServeState(d)!
    // Pairing again replaces the label's earlier credential
    expect(state.full.map((e: { label: string; id: string; verifier: string }) => [e.label, e.id, e.verifier])).toEqual([
      ['hub:mac', again.id, verifierOf(again.token)],
      ['window', win.id, verifierOf(win.token)],
    ])
    // The same pairer pairing again (a hub at each link) is not marked: it is routine (#1405 review)
    expect(state.full.map((e: { label: string; replaced?: boolean }) => [e.label, e.replaced === true])).toEqual([
      ['hub:mac', false],
      ['window', false],
    ])
    expect(revokeServe(d, again.id)).toBe(true)
    expect(revokeServe(d, again.id)).toBe(false)
    expect(readServeState(d).full.map((e: { label: string; id: string; verifier: string }) => e.label)).toEqual(['window'])
  })

  it('marks a pairing replaced only when the one it took the place of was asked for another way (#1405 review)', () => {
    const d = tempDir()
    const marked = () => readServeState(d).full.map((e: { label: string; replaced?: boolean }) => [e.label, e.replaced === true])
    // The window at each start: the same pairer, never marked
    pairServe(d, 'window', process.platform, 1, 'window')
    pairServe(d, 'window', process.platform, 2, 'window')
    expect(marked()).toEqual([['window', false]])
    // Something else pairing under the window's label is marked, and so is the window's next start after it
    pairServe(d, 'window', process.platform, 3, 'pair')
    expect(marked()).toEqual([['window', true]])
    pairServe(d, 'window', process.platform, 4, 'window')
    expect(marked()).toEqual([['window', true]])
    pairServe(d, 'window', process.platform, 5, 'window')
    expect(marked()).toEqual([['window', false]])
    // An entry that does not say how it was asked for counts as another way
    const file = join(d, SERVE_STATE_FILE)
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { full: { via?: string }[] }
    delete raw.full[0]!.via
    writeFileSync(file, JSON.stringify(raw))
    pairServe(d, 'window', process.platform, 6, 'window')
    expect(marked()).toEqual([['window', true]])
  })

  it('takes over a lock dated ahead of now, as one dated long ago (#1405 review: a crashed writer, then the clock set back)', () => {
    const d = tempDir()
    ensureServeState(d)
    const lock = join(d, `${SERVE_STATE_FILE}.lock`)
    writeFileSync(lock, 'crashed')
    const ahead = new Date(Date.now() + 5 * 60_000)
    utimesSync(lock, ahead, ahead)
    let waits = 0
    const paired = changeServeState(d, (s: { full: unknown[] }) => ({ ...s, port: 9400 }), process.platform, { sleep: () => waits++ })
    expect(paired.port).toBe(9400)
    // Taken over at the first look, not after the five minutes (nor the 12 s the waiter gives up after)
    expect(waits).toBeLessThanOrEqual(1)
    expect(existsSync(lock)).toBe(false)
  })

  it('writes nothing once its lock was taken over while it was stalled (#1405 review), and leaves the new holder its lock', () => {
    const d = tempDir()
    const hub = pairServe(d, 'hub:mac')
    const lock = join(d, `${SERVE_STATE_FILE}.lock`)
    // Stalled past the 10 s: another writer took the lock over and revoked meanwhile
    expect(() =>
      changeServeState(d, (s: { full: unknown[] }) => {
        writeFileSync(lock, 'another writer')
        return { ...s, full: [...s.full, { id: 'dddddddd', label: 'late', verifier: verifierOf('z'.repeat(43)), created: 1 }] }
      }),
    ).toThrow(/taken over/)
    expect(readServeState(d).full.map((e: { id: string }) => e.id)).toEqual([hub.id])
    expect(readFileSync(lock, 'utf8')).toBe('another writer')
  })

  /*
   * #1405 review: the writer read its lock back, then removed it by name. A writer that took the lock over in between
   * lost it, and a third could then write beside it
   */
  it('does not remove a lock another writer took over between its look and its removal', () => {
    const d = tempDir()
    pairServe(d, 'hub:mac')
    const lock = join(d, `${SERVE_STATE_FILE}.lock`)
    let looked = false
    // The moment this writer looks at its lock, another takes it over
    const read = (p: string, enc: BufferEncoding) => {
      const text = readFileSync(p, enc)
      if (!looked) {
        looked = true
        writeFileSync(lock, 'successor')
      }
      return text
    }
    changeServeState(d, (s: unknown) => s, process.platform, { read })
    expect(readFileSync(lock, 'utf8')).toBe('successor')
  })

  /*
   * #1405 review: on Windows the rename after the read-back is tried again for up to 5 s while a reader holds the
   * file, long enough for the lock to go stale, be taken over and written under. A writer past its time writes nothing
   */
  // Self-check: a lock that could not be read after it was moved aside may be another writer's, and is put back
  it('puts back a lock it could not read once moved aside, rather than removing what may be another writer', () => {
    const d = tempDir()
    pairServe(d, 'hub:mac')
    const lock = join(d, `${SERVE_STATE_FILE}.lock`)
    const read = (p: string, enc: BufferEncoding) => {
      if (p.endsWith('.release')) throw Object.assign(new Error('EBUSY: busy'), { code: 'EBUSY' })
      return readFileSync(p, enc)
    }
    changeServeState(d, (s: unknown) => s, process.platform, { read })
    expect(existsSync(lock)).toBe(true)
  })

  it('writes nothing once it held its lock too long to finish before a waiter may take it over', () => {
    const d = tempDir()
    const hub = pairServe(d, 'hub:mac')
    let t = 0
    expect(() =>
      changeServeState(d, (s: { full: unknown[] }) => {
        t += STATE_LOCK_STALE_MS - STATE_LOCK_MARGIN_MS
        return { ...s, port: 9500 }
      }, process.platform, { clock: () => t }),
    ).toThrow(/held too long/)
    expect(readServeState(d)).toMatchObject({ port: null, full: [expect.objectContaining({ id: hub.id })] })
    expect(existsSync(join(d, `${SERVE_STATE_FILE}.lock`))).toBe(false)
  })

  it('puts back a lock that looked stale and was not by the time it was taken over (two waiters at once)', () => {
    const d = tempDir()
    ensureServeState(d)
    const lock = join(d, `${SERVE_STATE_FILE}.lock`)
    // Another waiter's fresh lock, which this one's first look took for the stale one before it
    writeFileSync(lock, 'fresh, another waiter')
    let looks = 0
    const nowMs = () => (++looks === 1 ? Date.now() + 60_000 : Date.now())
    expect(() => changeServeState(d, (s: { full: unknown[] }) => ({ ...s, port: 9600 }), process.platform, { sleep: () => {}, nowMs })).toThrow(/held by another serve/)
    expect(readFileSync(lock, 'utf8')).toBe('fresh, another waiter')
    expect(readServeState(d).port).toBeNull()
  })

  // #1405 review: chmod 000 on serve.json was answered "Move it aside", which would lock out every holder of a credential
  it('says a serve.json this user cannot read is a permission problem, not a file to move aside', () => {
    const denied = (code: string) => () => {
      throw Object.assign(new Error(`${code}: permission denied`), { code })
    }
    for (const code of ['EACCES', 'EPERM']) {
      const said = noState('/d/serve.json', denied(code)).message
      expect(said).toContain(`cannot be read by this user (${code})`)
      expect(said).toContain('chmod 600 /d/serve.json')
      expect(said).not.toMatch(/Move it aside/)
    }
    expect(noState('/d/serve.json', () => 'not json').message).toMatch(/not a serve state file\. Move it aside/)
  })

  // As it reads for real, where mode bits can refuse this user (not as root, who reads anything)
  it.skipIf(!POSIX || process.getuid?.() === 0)('refuses to pair over a serve.json chmod 000, saying how to give it back', () => {
    const d = tempDir()
    ensureServeState(d)
    const file = join(d, SERVE_STATE_FILE)
    chmodSync(file, 0o000)
    try {
      expect(() => pairServe(d, 'hub:mac')).toThrow(/cannot be read by this user \(EACCES\)/)
    } finally {
      chmodSync(file, 0o600)
    }
  })

  /*
   * What the launchers of 0.1.0-beta.45 left on a machine: a version 1 file's token as a full credential labelled
   * `legacy`, and while a host from before verifiers ran, `legacyHostToken`, which is not made any more
   */
  it('removes the legacy credential a version 1 file left at a hub’s or the window’s pairing, not a program’s (#1405)', () => {
    const d = tempDir()
    const legacy = { id: 'aaaaaaaa', label: 'legacy', verifier: verifierOf('x'.repeat(43)), created: 1 }
    writeFileSync(join(d, SERVE_STATE_FILE), JSON.stringify({ v: 2, key: 'k'.repeat(43), port: 9300, full: [legacy], legacyHostToken: 'y'.repeat(43) }))
    // A program's own pairing leaves it: a hub that held it and has not paired yet keeps its link
    pairServe(d, 'script')
    expect(readServeState(d).full.map((e: { label: string }) => e.label)).toEqual(['legacy', 'script'])
    // The token kept for a host from before verifiers goes at the first write: no host reads it
    expect(readFileSync(join(d, SERVE_STATE_FILE), 'utf8')).not.toContain('legacyHostToken')
    pairServe(d, 'hub:mac')
    expect(readServeState(d).full.map((e: { label: string }) => e.label)).toEqual(['script', 'hub:mac'])
    writeFileSync(join(d, SERVE_STATE_FILE), JSON.stringify({ v: 2, key: 'k'.repeat(43), port: 9300, full: [legacy] }))
    pairServe(d, 'window')
    expect(readServeState(d).full.map((e: { label: string }) => e.label)).toEqual(['window'])
  })

  // A machine below the minimum (#1143) wrote version 1: its update runs the new launcher on that file, so the move stays
  it('moves a version 1 file on: its token becomes a full credential no longer written down, removed by the next pairing (#1405)', () => {
    const d = tempDir()
    const legacy = 'x'.repeat(43)
    writeFileSync(join(d, SERVE_STATE_FILE), JSON.stringify({ v: 1, token: legacy, port: 9300 }))
    const moved = ensureServeState(d)
    expect(moved).toMatchObject({ v: 2, port: 9300 })
    expect(moved.full).toEqual([expect.objectContaining({ label: 'legacy', verifier: verifierOf(legacy) })])
    expect(readFileSync(join(d, SERVE_STATE_FILE), 'utf8')).not.toContain(legacy)
    // The key is new: a hello with the old token is not what derives the limited credential
    expect(moved.key).not.toBe(legacy)
    pairServe(d, 'hub:mac')
    expect(readServeState(d).full.map((e: { label: string }) => e.label)).toEqual(['hub:mac'])
  })

  it('drops a version 1 token at the window pairing, so a machine no hub links to does not keep it (#1405 review)', () => {
    const d = tempDir()
    writeFileSync(join(d, SERVE_STATE_FILE), JSON.stringify({ v: 1, token: 'y'.repeat(43), port: 9300 }))
    pairServe(d, 'window')
    expect(readServeState(d).full.map((e: { label: string }) => e.label)).toEqual(['window'])
  })

  it('replaces the key and withdraws every full credential only when asked, keeping the port', () => {
    const d = tempDir()
    const first = ensureServeState(d)
    recordServePort(d, 9200)
    pairServe(d, 'hub:mac')
    const after = rotateServeToken(d)
    expect(after.key).not.toBe(first.key)
    expect(after.token).not.toBe(first.token)
    expect(after.full).toEqual([])
    expect(after.port).toBe(9200)
    expect(readServeState(d)).toEqual(after)
  })

  it('refuses to overwrite a state file it cannot read, since a client may hold that token', () => {
    const d = tempDir()
    writeFileSync(join(d, SERVE_STATE_FILE), 'not json')
    expect(() => ensureServeState(d)).toThrow(/not a serve state file/)
    expect(readFileSync(join(d, SERVE_STATE_FILE), 'utf8')).toBe('not json')
  })

  // #1041: on Windows a rename over a file fails with EPERM while another handle has it open without sharing deletes
  // (a `--detach` reading serve.json, a virus scanner), which left the port unrecorded. Node's own handles share
  // deletes, so a second process holds it, the way a reader that does not.
  it.skipIf(POSIX)('records the port even while another program holds serve.json open (Windows)', async () => {
    /** A PowerShell line that prints `word` and the time in ms since 1970, as Node's `Date.now()` counts it */
    const saysWhen = (word: string) => `[Console]::Out.WriteLine('${word} ' + [DateTimeOffset]::Now.ToUnixTimeMilliseconds()); [Console]::Out.Flush()`
    const d = tempDir()
    ensureServeState(d)
    const file = join(d, SERVE_STATE_FILE)
    const holder = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `$f = [System.IO.File]::Open('${file}', 'Open', 'Read', 'Read'); ${saysWhen('held')}; Start-Sleep -Milliseconds 1000; $f.Dispose(); ${saysWhen('freed')}`],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
    )
    started.push(holder)
    let said = ''
    // 'close', not 'exit': the holder's last line may still be in the pipe at its exit
    const ended = new Promise((resolve) => holder.once('close', resolve))
    await new Promise<void>((resolve, reject) => {
      holder.stdout!.on('data', (b) => {
        said += String(b)
        if (/held \d+\r?\n/.test(said)) resolve()
      })
      holder.once('error', reject)
      holder.once('exit', () => reject(new Error('the holder ended before it held the file')))
    })
    // A refusal says whether the holder had let go by then (#2255: a holder held up past the rename's budget, or another program)
    try {
      recordServePort(d, 9300)
    } catch (e) {
      const gaveUp = Date.now()
      const waited = new AbortController()
      await Promise.race([ended, delay(10_000, undefined, { signal: waited.signal }).catch(() => {})])
      waited.abort()
      const at = (word: string) => Number(new RegExp(`${word} (\\d+)`).exec(said)?.[1])
      const freed = at('freed') ? `let go of it ${at('freed') - at('held')} ms after it held it` : 'never said it let go (it ended, or 10 s passed)'
      throw new Error(`${errorMessage(e)}: the rename gave up ${gaveUp - at('held')} ms after the holder held the file; the holder ${freed}`, { cause: e })
    }
    expect(readServeState(d)?.port).toBe(9300)
    expect(existsSync(`${file}.${process.pid}.tmp`)).toBe(false)
  }, 30_000 * SLOW)
})

describe('replacing a file that a reader holds open (#1041)', () => {
  const busy = (code: string) => Object.assign(new Error(`${code}: busy`), { code })
  const quick = { sleep: () => {}, retry: true }

  it('tries a refused rename again on Windows until it goes through', () => {
    let calls = 0
    const rename = () => {
      if (++calls < 4) throw busy(['EPERM', 'EBUSY', 'EACCES'][calls - 1]!)
    }
    renameRetrying('a', 'b', { ...quick, rename })
    expect(calls).toBe(4)
  })

  it('gives up with the last error once the time is spent, and waits longer between tries', () => {
    const waits: number[] = []
    const rename = () => {
      throw busy('EPERM')
    }
    expect(() => renameRetrying('a', 'b', { retry: true, rename, sleep: (ms: number) => waits.push(ms), budgetMs: 500 })).toThrow(/EPERM/)
    expect(waits.slice(0, 4)).toEqual([10, 20, 40, 80])
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(500)
  })

  // The CI job that failed (windows tests 1/2, 2026-11-05) stalled for 36 s at a time; a clock ran on while the reader waited too
  it('does not count a pause of the whole process as time it waited', () => {
    let clock = 0
    let calls = 0
    const rename = () => {
      // The reader lets go on the third try, which it can only do once the machine runs it again
      if (++calls < 3) throw busy('EPERM')
    }
    const sleep = (ms: number) => {
      clock += calls === 1 ? 60_000 : ms
    }
    // `now` is the clock the budget used to read (it is no longer an option): given, it makes the old code give up after two tries
    renameRetrying('a', 'b', { retry: true, rename, sleep, now: () => clock })
    expect(calls).toBe(3)
  })

  // A scanner or filter driver that makes every rename itself slow: the sleeps alone would let all ~29 tries run, each that slow
  it('stops once the renames themselves have blocked twice its budget, when each try takes long', () => {
    let clock = 0
    let calls = 0
    const rename = () => {
      calls++
      clock += 1_000
      throw busy('EPERM')
    }
    const sleep = (ms: number) => {
      clock += ms
    }
    expect(() => renameRetrying('a', 'b', { retry: true, rename, sleep, now: () => clock })).toThrow(/EPERM/)
    expect(calls).toBe(11)
  })

  it('ends after one rename that itself took longer than that', () => {
    let clock = 0
    let calls = 0
    const rename = () => {
      calls++
      clock += 12_000
      throw busy('EPERM')
    }
    expect(() => renameRetrying('a', 'b', { retry: true, rename, sleep: (ms: number) => (clock += ms), now: () => clock })).toThrow(/EPERM/)
    expect(calls).toBe(1)
  })

  it('does not retry anywhere else, nor an error that is not a busy file', () => {
    let calls = 0
    const rename = () => {
      calls++
      throw busy('EPERM')
    }
    expect(() => renameRetrying('a', 'b', { retry: false, rename, sleep: () => {} })).toThrow(/EPERM/)
    expect(calls).toBe(1)
    calls = 0
    const enoent = () => {
      calls++
      throw busy('ENOENT')
    }
    expect(() => renameRetrying('a', 'b', { ...quick, rename: enoent })).toThrow(/ENOENT/)
    expect(calls).toBe(1)
  })

  // #1405 review: a writer under serve.json.lock asks before every try whether the lock is still its own
  it('asks before every try whether it may still try, and stops with that answer', () => {
    let calls = 0
    let may = true
    const rename = () => {
      calls++
      may = false
      throw busy('EBUSY')
    }
    expect(() => renameRetrying('a', 'b', { ...quick, rename, mayTry: () => (may ? null : new Error('lock taken over')) })).toThrow(/lock taken over/)
    expect(calls).toBe(1)
  })

  it('leaves the old file whole and no temporary file when the rename never goes through', () => {
    const d = tempDir()
    const file = join(d, 'f.json')
    writeFileSync(file, 'old')
    const rename = () => {
      throw busy('EBUSY')
    }
    expect(() => replaceFile(file, 'new', { ...quick, rename, budgetMs: 0 })).toThrow(/EBUSY/)
    expect(readFileSync(file, 'utf8')).toBe('old')
    expect(existsSync(`${file}.${process.pid}.tmp`)).toBe(false)
  })

  it('reads serve.json again when the first read is refused or half there', () => {
    const d = tempDir()
    const state = ensureServeState(d)
    const file = join(d, SERVE_STATE_FILE)
    const whole = readFileSync(file, 'utf8')
    writeFileSync(file, whole.slice(0, 20))
    let sleeps = 0
    expect(readServeState(d, { sleep: () => (++sleeps === 2 ? writeFileSync(file, whole) : undefined) })).toEqual(state)
    expect(sleeps).toBe(2)
  })

  it('still says there is no state when serve.json is absent, without waiting', () => {
    let sleeps = 0
    expect(readServeState(tempDir(), { sleep: () => sleeps++ })).toBeNull()
    expect(sleeps).toBe(0)
  })
})

describe('the person’s stop and the earlier logs (#1143)', () => {
  it('keeps the three earlier starts’ serve.log, so the first failure’s is still there after three more starts', () => {
    const d = tempDir()
    const log = join(d, 'serve.log')
    for (const n of [1, 2, 3, 4]) {
      writeFileSync(log, `start ${n}`)
      rotateServeLog(log)
    }
    expect(existsSync(log)).toBe(false)
    expect([1, 2, 3].map((k) => readFileSync(`${log}.${k}`, 'utf8'))).toEqual(['start 4', 'start 3', 'start 2'])
    writeFileSync(log, 'start 5')
    rotateServeLog(log)
    expect(readFileSync(`${log}.3`, 'utf8')).toBe('start 3')
    expect(existsSync(`${log}.4`)).toBe(false)
    // A second call for the same start, with no serve.log to move (the task's line removed before a WMI start): nothing moves
    rotateServeLog(log)
    expect([1, 2, 3].map((k) => readFileSync(`${log}.${k}`, 'utf8'))).toEqual(['start 5', 'start 4', 'start 3'])
  })

  it('reads the mark it wrote, a mark that does not parse as a stop, and none as none', () => {
    const d = tempDir()
    expect(readStopped(d)).toBeNull()
    markStopped(d, 'stop', 1234)
    expect(readStopped(d)).toEqual({ by: 'stop', at: 1234 })
    writeFileSync(join(d, SERVE_STOPPED_FILE), '{"v":1,"by":"quit","at":9}')
    expect(readStopped(d)).toEqual({ by: 'quit', at: 9 })
    writeFileSync(join(d, SERVE_STOPPED_FILE), 'half')
    expect(readStopped(d)).toEqual({ by: 'stop', at: null })
    expect(JSON.parse(connectionLine({ port: 1, token: 't', version: '1', protocolVersion: 1, dataDir: d, hostRunning: false, stopped: { by: 'quit', at: 9 } }))).toMatchObject({ stopped: { by: 'quit', at: 9 } })
  })
})

describe('the connection line', () => {
  it('has exactly the fields the client reads, in one JSON object', () => {
    const line = connectionLine({ port: 17175, token: 't', version: '1.2.3', protocolVersion: 1, dataDir: '/d', hostRunning: false })
    // `takes`: the options an older serve refuses, so a hub (`from`) or the window (`window`) uses them only on one that says so (#1223)
    // `pair` (#1405): `--connection --pair` hands out a full credential of its own
    expect(JSON.parse(line)).toEqual({ v: 1, port: 17175, token: 't', version: '1.2.3', protocolVersion: 1, dataDir: '/d', hostRunning: false, proof: true, takes: ['from', 'window', 'pair'] })
    expect(line).not.toContain('\n')
  })

  it('has a default port below the ephemeral ranges and the host’s view origin ports', () => {
    expect(DEFAULT_SERVE_PORT).toBeLessThan(20000)
    expect(DEFAULT_SERVE_PORT).toBeGreaterThan(1024)
  })
})

describe('how the host is started', () => {
  const env = { PATH: '/usr/bin', DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', CC_KEEPER: '1', CC_DEV: '1', CC_HOST_TOKEN: 'old' }

  /*
   * #538: a process's start environment stays readable to every process of its user while it runs (#502), and its
   * arguments to every user. The key goes as the first line on the host's stdin, a pipe to this launcher.
   */
  /*
   * #1223: the host writes who asked for it to its host.lock (`CC_SERVE_FROM`, which it takes out of its environment
   * before it starts anything). A `--detach` runs in the ssh session and its launcher does not, so it carries what it found
   */
  it('tells the host who asked for it: the hub --from named and the ssh client, carried past --detach', () => {
    const ssh = { SSH_CLIENT: '192.168.0.5 52344 22' }
    expect(serveFrom(ssh, 'Mac-mini')).toEqual({ hub: 'Mac-mini', ssh: '192.168.0.5' })
    expect(serveFrom({ SSH_CONNECTION: 'fe80::1 52344 fe80::2 22' })).toEqual({ ssh: 'fe80::1' })
    expect(serveFrom({})).toBeNull()
    expect(serveFrom({ SSH_CLIENT: '$(rm) 1 22' }, 'a b')).toBeNull()
    const carried = { CENTRALU_STARTED_FROM: JSON.stringify({ hub: 'Mac-mini', ssh: '192.168.0.5' }) }
    expect(serveFrom(carried)).toEqual({ hub: 'Mac-mini', ssh: '192.168.0.5' })
    const spec = decodeChildSpec(encodeChildSpec({ env: { ...carried, SSH_CLIENT: 'x' }, log: '/d/serve.log' }))
    expect(spec.env).toEqual(carried)
    const e = hostEnv({ ...carried, CC_STARTED_BY: 'app' }, { dataDir: '/d', version: '1.0.0', hostDir: '/h', from: serveFrom(carried) })
    expect(JSON.parse(e.CC_SERVE_FROM)).toEqual({ hub: 'Mac-mini', ssh: '192.168.0.5' })
    expect(e.CENTRALU_STARTED_FROM).toBeUndefined()
    expect(e.CC_STARTED_BY).toBeUndefined()
    expect(hostEnv({ CC_SERVE_FROM: 'stale' }, { dataDir: '/d', version: '1.0.0', hostDir: '/h' }).CC_SERVE_FROM).toBeUndefined()
  })

  it('hands the key over on stdin, never in the environment or on the command line', () => {
    const e = hostEnv(env, { dataDir: '/d', version: '1.0.0', hostDir: '/h' })
    expect(e.CC_HOST_TOKEN).toBeUndefined()
    expect(Object.values(e).some((v) => String(v).includes('secret-token') || String(v).includes('old'))).toBe(false)
    expect(e.CC_HOST_TOKEN_ON_STDIN).toBe('1')
    expect(keyLine('secret-key')).toBe('{"key":"secret-key"}\n')
    const plan = hostCommand('/usr/bin/node', '/h/main.mjs', { port: 17175, dataDir: '/d', platform: 'linux' })
    expect(plan.args.join(' ')).not.toContain('secret-token')
    expect(plan.args).not.toContain('--token')
  })

  it('starts the host with no display and none of the keeper’s or dev mode’s variables', () => {
    const e = hostEnv(env, { dataDir: '/d', version: '1.0.0', hostDir: '/h' })
    for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'CC_KEEPER', 'CC_DEV']) expect(e[k]).toBeUndefined()
    expect(e.CC_DATA_DIR).toBe('/d')
    expect(e.PATH).toBe('/usr/bin')
    expect(JSON.parse(e.CC_HOST_SOURCE)).toEqual({ version: '1.0.0', bundlePath: '/h' })
  })

  it('pins the data folder, watches this launcher, and gets its own process group on POSIX', () => {
    const plan = hostCommand('/usr/bin/node', '/h/main.mjs', { port: 9000, dataDir: '/d', platform: 'linux' })
    expect(plan.args).toEqual(['/h/main.mjs', '--port', '9000', '--db', join('/d', 'store.db'), '--watch-parent'])
    expect(plan.detached).toBe(true)
    expect(hostCommand('node', 'C:\\h\\main.mjs', { port: 9000, dataDir: 'C:\\d', platform: 'win32' }).detached).toBe(false)
  })

  it('loads TypeScript only for a source entry', () => {
    expect(hostCommand('node', '/src/main.ts', { port: 1, dataDir: '/d', platform: 'darwin' }).args.slice(0, 3)).toEqual([
      '--import',
      'tsx',
      '/src/main.ts',
    ])
  })

  it('reads the port from the ready line only', () => {
    expect(readyPort(JSON.stringify({ ready: true, port: 4242, token: 'x', db: '/d' }))).toBe(4242)
    expect(readyPort('[agent-host] Another Centralu is already using this data (pid 1).')).toBeNull()
    expect(readyPort(JSON.stringify({ swap: { keepsAgents: false } }))).toBeNull()
  })

  it('finds the bundled host in each platform package', () => {
    expect(hostDirIn('darwin', '/p/Centralu.app')).toBe('/p/Centralu.app/Contents/Resources/resources/host')
    expect(hostDirIn('linux', '/p/Centralu.AppImage')).toBe('/p/host')
    expect(hostDirIn('win32', 'C:\\p\\Centralu')).toBe('C:\\p\\Centralu\\resources\\host')
  })
})

describe('the version refusal', () => {
  it('names the host’s protocol so --connection can report it, in either wording', () => {
    expect(mismatchServerVersion(versionMismatchMessage(3, 2))).toBe(3)
    expect(mismatchServerVersion('Protocol version mismatch (server 1, client 2)')).toBe(1)
    expect(mismatchServerVersion('something else')).toBeNull()
  })
})

describe('the launcher for non-interactive SSH shells', () => {
  it.skipIf(!POSIX)('runs the CLI by absolute paths, even with quotes and spaces in them', () => {
    const d = tempDir()
    const cli = join(d, "it's a cli.mjs")
    writeFileSync(cli, 'console.log(JSON.stringify(process.argv.slice(2)))\n')
    const file = ensureLauncher(d, { cliPath: cli })
    expect(file).toBe(join(d, 'bin', 'centralu'))
    expect(statSync(file).mode & 0o777).toBe(0o755)
    // An empty PATH stands in for the SSH shell that has neither npm's folder nor node
    const r = spawnSync('/bin/sh', [file, 'serve', '--connection'], { encoding: 'utf8', env: { PATH: '' } })
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual(['serve', '--connection'])
  })

  // The same launcher on Windows is a .cmd, run by cmd.exe as ssh's default shell runs it, with a PATH that has
  // nothing on it: node and the CLI are named by absolute path. A quote cannot be in a Windows file name; an
  // apostrophe, spaces and a percent sign can, and are what cmd.exe is most likely to mangle.
  it.skipIf(POSIX)('runs the CLI from a .cmd by absolute paths, even with an apostrophe, spaces and a percent sign in them', () => {
    const d = tempDir()
    const cli = join(d, "it's a 100% cli.mjs")
    writeFileSync(cli, 'console.log(JSON.stringify(process.argv.slice(2)))\n')
    const file = ensureLauncher(d, { cliPath: cli })
    expect(file).toBe(join(d, 'bin', 'centralu.cmd'))
    const r = spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', file, 'serve', '--connection'], { encoding: 'utf8', env: { PATH: '', SystemRoot: process.env.SystemRoot } })
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual(['serve', '--connection'])
  })

  it('writes a .cmd on Windows that passes every argument through', () => {
    const cmd = launcherScript('win32', 'C:\\Program Files\\nodejs\\node.exe', 'C:\\npm\\centralu.mjs')
    expect(cmd).toContain('"C:\\Program Files\\nodejs\\node.exe" "C:\\npm\\centralu.mjs" %*')
  })
})

function cliEnv(dataDir: string): NodeJS.ProcessEnv {
  // No scheduled task from a test: on a Windows machine with a desktop, --detach would start the host through one (#1224)
  return { ...process.env, CC_DATA_DIR: dataDir, CENTRALU_HOST_ENTRY: SOURCE_HOST, ...TEST_HOST_ENV, CENTRALU_SIGNIN_TASK: 'off' }
}

/** `centralu serve <args>` in the background, its output collected */
function serve(dataDir: string, args: string[]) {
  const child = spawn(process.execPath, [CLI, 'serve', ...args], { cwd: ROOT, env: cliEnv(dataDir), stdio: ['ignore', 'pipe', 'pipe'] })
  started.push(child)
  const out = { stdout: '', stderr: '' }
  child.stdout!.on('data', (b) => (out.stdout += String(b)))
  child.stderr!.on('data', (b) => (out.stderr += String(b)))
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)))
  const until = (pattern: RegExp) =>
    new Promise<void>((resolve, reject) => {
      const check = () => {
        if (pattern.test(out.stderr)) {
          child.stderr!.off('data', check)
          resolve()
        }
      }
      child.stderr!.on('data', check)
      child.once('exit', () => (pattern.test(out.stderr) ? resolve() : reject(new Error(`serve exited before ${pattern}:\n${out.stderr}`))))
      check()
    })
  return { child, out, exited, until }
}

/**
 * The options a host `centralu serve` runs is started with since #1405: its key as the token, and the full credentials
 * those serve.json names, read at each hello
 */
function serveHostCredentials(dataDir: string) {
  return { token: String(readServeState(dataDir).key), fullCredentials: () => readCredentialFile(join(dataDir, SERVE_STATE_FILE), (f) => readFileSync(f, 'utf8')).full }
}

async function connection(dataDir: string, extra: NodeJS.ProcessEnv = {}): Promise<Record<string, unknown>> {
  const stdout = await new Promise<string>((resolve, reject) =>
    execFile(process.execPath, [CLI, 'serve', '--connection'], { cwd: ROOT, env: { ...cliEnv(dataDir), ...extra } }, (err, out) =>
      err ? reject(err) : resolve(out),
    ),
  )
  const lines = stdout.trim().split('\n')
  expect(lines).toHaveLength(1)
  return JSON.parse(lines[0]!) as Record<string, unknown>
}

/**
 * A hello with the token, answered by hello_ok or by whatever closed the socket. Node's own
 * WebSocket (22.4+), the same client `--connection` probes with; `ws` is not a root dependency.
 */
async function hello(port: number, token: string): Promise<Record<string, unknown>> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  try {
    return await new Promise((resolve, reject) => {
      ws.onopen = () => ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION }))
      ws.onmessage = (ev) => resolve(JSON.parse(String(ev.data)) as Record<string, unknown>)
      ws.onclose = (ev) => reject(new Error(`closed ${ev.code}`))
    })
  } finally {
    ws.close()
  }
}

/**
 * A hub's key link to the host on `port` (#1711, docs/plans/key-pairing.md §4.3), played with the host's own primitives:
 * its prove, the transcript, the hello with the marker and its signature. `first` is the frame that answered the hello
 * (or how the socket closed); `call` asks the host something on that socket
 */
async function keyLink(port: number, hubPrivate: KeyObject, hub: string, keyId: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  const nonce = Buffer.alloc(24, 7).toString('base64url')
  const waiting = new Map<string, (f: Record<string, any>) => void>()
  let resolveClosed: (code: number) => void = () => {}
  const closed = new Promise<number>((r) => (resolveClosed = r))
  const first = await new Promise<string>((resolve) => {
    ws.onopen = () => ws.send(JSON.stringify({ kind: 'prove', nonce, key: keyId }))
    ws.onmessage = (ev) => {
      const f = JSON.parse(String(ev.data)) as Record<string, any>
      if (f.kind === 'proof') {
        const t = linkTranscript({ hubNonce: nonce, hostNonce: f.hostNonce, hostKey: f.hostKey, hubKey: hub, keyId, address: linkAddress(port)! })
        if (!t || !verifyLink('host', parseLinkPublicKey(f.hostKey)!, t, f.sig)) return resolve('host did not sign')
        ws.send(JSON.stringify({ kind: 'hello', token: LINK_AUTH_MARKER, protocolVersion: PROTOCOL_VERSION, auth: { key: keyId, sig: signLink('hub', hubPrivate, t) } }))
      } else if (f.kind === 'res' && typeof f.id === 'string') waiting.get(f.id)?.(f)
      else resolve(String(f.kind))
    }
    ws.onclose = (ev) => {
      resolveClosed(ev.code)
      resolve(`closed ${ev.code}`)
    }
  })
  let n = 0
  const call = (method: string) =>
    new Promise<unknown>((resolve, reject) => {
      const id = `k${++n}`
      waiting.set(id, (f) => (f.ok ? resolve(f.result) : reject(new Error(String(f.error?.message)))))
      ws.send(JSON.stringify({ kind: 'rpc', id, method, params: {} }))
    })
  return { first, call, closed, close: () => ws.close() }
}

/** One call to the host after a hello with `token`, its result, or the error it answered */
async function askHost(port: number, token: string, method: string, params: unknown = {}): Promise<unknown> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  try {
    return await new Promise((resolve, reject) => {
      ws.onopen = () => ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION }))
      ws.onmessage = (ev) => {
        const f = JSON.parse(String(ev.data)) as Record<string, any>
        if (f.kind === 'hello_ok') ws.send(JSON.stringify({ kind: 'rpc', id: 'q1', method, params }))
        else if (f.kind === 'res' && f.id === 'q1') {
          if (f.ok) resolve(f.result)
          else reject(new Error(String(f.error?.message)))
        }
      }
      ws.onclose = (ev) => reject(new Error(`closed ${ev.code}`))
    })
  } finally {
    ws.close()
  }
}

describe('the port serve starts on (#482)', () => {
  const takenOf = (...ports: number[]) => async (p: number) => ports.includes(p)

  it('uses a port the person gave as given, even when it is taken', async () => {
    expect(await chooseServePort({ asked: 17175, recorded: 18000, taken: takenOf(17175) })).toEqual({ port: 17175, from: null })
  })

  it('keeps the recorded port, else the default, while it is free', async () => {
    expect(await chooseServePort({ asked: null, recorded: 18000, taken: takenOf() })).toEqual({ port: 18000, from: null })
    expect(await chooseServePort({ asked: null, recorded: null, taken: takenOf() })).toEqual({ port: DEFAULT_SERVE_PORT, from: null })
  })

  it('moves to the next free port above a taken one, and says which it left', async () => {
    const r = await chooseServePort({ asked: null, recorded: null, taken: takenOf(DEFAULT_SERVE_PORT, DEFAULT_SERVE_PORT + 1) })
    expect(r).toEqual({ port: DEFAULT_SERVE_PORT + 2, from: DEFAULT_SERVE_PORT })
  })

  it('gives up after SERVE_PORT_TRIES ports, and never moves to 20000 or above', async () => {
    const all = async () => true
    expect(await chooseServePort({ asked: null, recorded: null, taken: all })).toBeNull()
    expect(await chooseServePort({ asked: null, recorded: 19999, taken: takenOf(19999) })).toBeNull()
    const tried: number[] = []
    await chooseServePort({ asked: null, recorded: 17000, taken: async (p: number) => (tried.push(p), true) })
    expect(tried).toHaveLength(SERVE_PORT_TRIES)
  })

  it('sees a port another program listens on here', async () => {
    const srv = createServer()
    await new Promise<void>((r) => srv.listen({ host: '127.0.0.1', port: 0 }, r))
    const port = (srv.address() as { port: number }).port
    try {
      expect(await listensHere(port)).toBe(true)
    } finally {
      await new Promise((r) => srv.close(r))
    }
    expect(await listensHere(port)).toBe(false)
  })

  it('reads the listening ports from Windows netstat, in any display language', () => {
    const text = [
      '',
      '활성 연결',
      '',
      '  프로토콜  로컬 주소              외부 주소              상태',
      '  TCP    0.0.0.0:135            0.0.0.0:0              수신 대기',
      '  TCP    127.0.0.1:17175        0.0.0.0:0              LISTENING',
      '  TCP    127.0.0.1:17175        127.0.0.1:50211        ESTABLISHED',
      '  TCP    192.0.2.24:139       0.0.0.0:0              LISTENING',
      '  TCP    [::1]:17176            [::]:0                 LISTENING',
      '  TCP    127.0.0.1:50211        127.0.0.1:17175        ESTABLISHED',
    ].join('\r\n')
    expect([...parseNetstatListening(text)].sort()).toEqual([135, 17175, 17176])
  })
})

describe('centralu serve, end to end (a host from source, a temporary data folder)', () => {
  it(
    'serves on 127.0.0.1 with its token, reports itself in --connection, refuses a second serve, and stops on SIGTERM (--stop on Windows)',
    async () => {
      const d = tempDir()
      const before = await connection(d)
      expect(before).toMatchObject({ v: 1, port: DEFAULT_SERVE_PORT, protocolVersion: PROTOCOL_VERSION, dataDir: d, hostRunning: false })

      // The data folder as an older build left it (#838): the host makes it its owner's only
      chmodSync(d, 0o755)
      const port = await freePort()
      const s = serve(d, ['--port', String(port)])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      // Mode bits say nothing on Windows, where the host leaves them (`traitsFor().modesGuardFiles`)
      if (POSIX) expect(statSync(d).mode & 0o777).toBe(0o700)

      const info = await connection(d)
      // proof (#838): the running host answered a prove, so the hub will ask it to before sending the token
      expect(info).toMatchObject({ v: 1, port, limited: before.limited, protocolVersion: PROTOCOL_VERSION, dataDir: d, hostRunning: true, proof: true })
      // From the installed build (#838), whether a host runs or not
      expect(before.proof).toBe(true)
      // --connection alone hands out no full credential (#1405): the limited one only
      expect(info.token).toBeUndefined()
      expect(String(info.limited)).toMatch(/^ccl1:/)

      // A hub pairs (#1405): a full credential of its own, printed once, which the running host takes at once
      const paired = (await cli(d, ['--connection', '--pair', 'hub:test'])).line
      expect(paired).toMatchObject({ token: expect.any(String), credential: expect.stringMatching(/^[0-9a-f]{8}$/), others: [] })
      expect(readFileSync(join(d, SERVE_STATE_FILE), 'utf8')).not.toContain(String(paired.token))
      const ok = await hello(port, String(paired.token))
      // Whether it runs with administrator rights is known before it listens (#702): a hub's first hello already says it
      expect(ok).toMatchObject({ kind: 'hello_ok', protocolVersion: PROTOCOL_VERSION, elevated: expect.any(Boolean) })
      // The limited credential is a client too, and the key it comes from is no credential at all
      expect(await hello(port, String(info.limited))).toMatchObject({ kind: 'hello_ok' })
      await expect(hello(port, String(readServeState(d).key))).rejects.toThrow(/closed 4001/)
      await expect(hello(port, 'not-the-token')).rejects.toThrow(/closed 4001/)
      // Withdrawn, the credential's next hello is refused
      const revoked = await cli(d, ['--revoke', String(paired.credential)])
      expect(revoked.code).toBe(0)
      // And says what the host does with a connection open with it (#1405 review: it said such a one stays)
      expect(revoked.stderr).toContain(
        `withdrew ${String(paired.credential)}. A running host refuses its next hello with it and closes a connection already open with it within a second.
`,
      )
      await expect(hello(port, String(paired.token))).rejects.toThrow(/closed 4001/)

      const second = serve(d, [])
      expect(await second.exited).toBe(1)
      expect(second.out.stderr).toContain(`centralu serve is already running for ${d} on 127.0.0.1:${port}`)

      // Windows has no SIGTERM to send: killing the launcher would end it without a word. The way it is
      // asked to stop there is the one the hub uses on a Windows machine, `centralu serve --stop`
      if (POSIX) s.child.kill('SIGTERM')
      else expect((await cli(d, ['--stop'])).line.stop).toMatchObject({ ok: true, wasRunning: true })
      expect(await s.exited).toBe(0)
      expect(s.out.stderr).toContain('[agent-host] shutting down')
      // The ready line carries the host's key; serve passes it to no one, nor any credential
      expect(s.out.stdout).toBe('')
      expect(s.out.stderr).not.toContain(String(paired.token))
      expect(s.out.stderr).not.toContain(String(readServeState(d).key))
      expect((await connection(d)).hostRunning).toBe(false)
    },
    90_000 * SLOW,
  )

  it('--revoke of an id nothing has says so, names the file and where the ids are listed, and exits 1', async () => {
    const d = tempDir()
    ensureServeState(d)
    const revoked = await cli(d, ['--revoke', 'deadbeef'])
    expect(revoked.code).toBe(1)
    expect(revoked.line).toMatchObject({ v: 1, revoked: false, id: 'deadbeef' })
    expect(revoked.stderr).toContain(`no credential deadbeef in ${join(d, SERVE_STATE_FILE)}; --connection lists them under others.
`)
  })

  /*
   * #1405 review: the host's main.ts hands HostServer the hook that records each full hello, and hands
   * `host.credentials` what it recorded. With either left out, a credential paired, used and withdrawn between two of a
   * hub's reads left no trace, and every unit test still passed
   */
  it(
    'lists a credential used and withdrawn before any read as gone, and the ids used under hub labels, from a real host',
    async () => {
      const d = tempDir()
      const port = await freePort()
      const s = serve(d, ['--port', String(port)])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      try {
        // Paired, used and withdrawn at once, by something of this user
        const x = (await cli(d, ['--connection', '--pair', 'x'])).line
        expect(await hello(port, String(x.token))).toMatchObject({ kind: 'hello_ok' })
        expect((await cli(d, ['--revoke', String(x.credential)])).code).toBe(0)
        // A hub's own, which reads host.credentials as a hub does
        const hub = (await cli(d, ['--connection', '--pair', 'hub:test-0123abcd'])).line
        const r = (await askHost(port, String(hub.token), 'host.credentials')) as Record<string, any>
        expect(r.credentials).toEqual(expect.arrayContaining([expect.objectContaining({ id: x.credential, label: 'x', gone: true })]))
        expect(r.usedUnderHubLabels).toEqual([expect.objectContaining({ id: hub.credential, label: 'hub:test-0123abcd' })])
        expect(r.unreadable).toBeNull()
      } finally {
        if (POSIX) s.child.kill('SIGTERM')
        else await cli(d, ['--stop'])
        await s.exited
      }
    },
    90_000 * SLOW,
  )

  /*
   * #1712: a program of the machine's user pairs, uses full rights, withdraws and stops the host before a hub's next read.
   * The host writes the use down before the socket has rights and tells the hubs linked to it at once; a host that starts
   * again reports it from the file. Both halves are main.ts wiring and the server's, so this runs a real host
   */
  it(
    'tells a linked hub of a full hello at once, and a restarted host reports it after a stop right behind it',
    async () => {
      const d = tempDir()
      const port = await freePort()
      const s = serve(d, ['--port', String(port)])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      let s2: ReturnType<typeof serve> | null = null
      try {
        // A hub linked to the host: its open link is what the event goes over
        const hub = (await cli(d, ['--connection', '--pair', 'hub:test-0123abcd'])).line
        const events: Record<string, any>[] = []
        const link = new WebSocket(`ws://127.0.0.1:${port}`)
        link.onopen = () => link.send(JSON.stringify({ kind: 'hello', token: String(hub.token), protocolVersion: PROTOCOL_VERSION }))
        link.onmessage = (ev) => {
          const f = JSON.parse(String(ev.data)) as Record<string, any>
          if (f.kind === 'event') events.push(f.event)
        }
        await vi.waitFor(() => expect(link.readyState).toBe(WebSocket.OPEN))
        // Something of that user: pairs, says hello, withdraws, and stops the host, with no read between
        const x = (await cli(d, ['--connection', '--pair', 'x'])).line
        expect(await hello(port, String(x.token))).toMatchObject({ kind: 'hello_ok' })
        expect((await cli(d, ['--revoke', String(x.credential)])).code).toBe(0)
        // The hub's own link was told of too (its first hello), which the hub drops by the check: this one is x's
        const usedOf = (id: unknown) => events.find((e) => e.type === 'host_credential_used' && e.credential.id === id)?.credential
        await vi.waitFor(() => expect(usedOf(x.credential)).toBeDefined(), { timeout: 20_000 * SLOW })
        const told = usedOf(x.credential)
        expect(told).toMatchObject({ id: x.credential, label: 'x' })
        // The check is of the secret the hub could hold, and the verifier itself is nowhere in the event
        expect(told.check).toBe(credentialCheck(verifierOf(String(x.token)), told.nonce))
        expect(JSON.stringify(events)).not.toContain(verifierOf(String(x.token)))
        // Written down before the stop
        expect(readFileSync(join(d, 'serve-used.jsonl'), 'utf8')).toContain(String(x.credential))
        link.close()
        if (POSIX) s.child.kill('SIGTERM')
        else await cli(d, ['--stop'])
        await s.exited

        // A host that starts again reports it at the next read, listed once
        const port2 = await freePort()
        s2 = serve(d, ['--port', String(port2)])
        await s2.until(/listening on 127\.0\.0\.1:\d+/)
        const r = (await askHost(port2, String(hub.token), 'host.credentials')) as Record<string, any>
        expect(r.credentials.filter((c: Record<string, unknown>) => c.id === x.credential)).toEqual([expect.objectContaining({ label: 'x', gone: true })])
      } finally {
        if (POSIX) (s2 ?? s).child.kill('SIGTERM')
        else await cli(d, ['--stop'])
        await (s2 ?? s).exited
      }
    },
    120_000 * SLOW,
  )

  /*
   * #1712 review: with more than 256 records in the file (a hub pairs a new credential at each link, the window at each
   * start), every read flipped the host's record between its newest and an older half, and the rewrite then erased a fresh
   * use. A use made with no hub linked has to show at every read and after a restart
   */
  it(
    'reports a use made with no hub linked at every read and after a restart, with far more than 256 records in the file',
    async () => {
      const d = tempDir()
      // A host before this one left 1,022 records: below the 1,024 lines past which a file is rewritten, which the use, the hub's first hello and the note of the withdrawal pass
      const older = Array.from({ length: 1022 }, (_, i) => {
        const id = (i + 1).toString(16).padStart(8, '0')
        return `${JSON.stringify({ v: 1, id, verifier: verifierOf(id), label: 'old', created: i + 1, replaced: false })}
`
      })
      writeFileSync(join(d, 'serve-used.jsonl'), older.join(''))
      const port = await freePort()
      const s = serve(d, ['--port', String(port)])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      let s2: ReturnType<typeof serve> | null = null
      try {
        const hub = (await cli(d, ['--connection', '--pair', 'hub:test-0123abcd'])).line
        // No hub linked: something of that user pairs, uses full rights and withdraws
        const x = (await cli(d, ['--connection', '--pair', 'x'])).line
        expect(await hello(port, String(x.token))).toMatchObject({ kind: 'hello_ok' })
        expect((await cli(d, ['--revoke', String(x.credential)])).code).toBe(0)
        for (let read = 1; read <= 4; read++) {
          const r = (await askHost(port, String(hub.token), 'host.credentials')) as Record<string, any>
          expect(r.credentials.filter((c: Record<string, unknown>) => c.id === x.credential), `read ${read}`).toEqual([expect.objectContaining({ label: 'x', gone: true })])
          expect(r.usedIds, `read ${read}`).toContain(x.credential)
        }
        expect(readFileSync(join(d, 'serve-used.jsonl'), 'utf8')).toContain(String(x.credential))
        if (POSIX) s.child.kill('SIGTERM')
        else await cli(d, ['--stop'])
        await s.exited
        const port2 = await freePort()
        s2 = serve(d, ['--port', String(port2)])
        await s2.until(/listening on 127\.0\.0\.1:\d+/)
        for (let read = 1; read <= 2; read++) {
          const r = (await askHost(port2, String(hub.token), 'host.credentials')) as Record<string, any>
          expect(r.credentials.filter((c: Record<string, unknown>) => c.id === x.credential), `after the restart, read ${read}`).toEqual([expect.objectContaining({ label: 'x', gone: true })])
          expect(r.usedIds).toContain(x.credential)
        }
      } finally {
        if (POSIX) (s2 ?? s).child.kill('SIGTERM')
        else await cli(d, ['--stop'])
        await (s2 ?? s).exited
      }
    },
    120_000 * SLOW,
  )

  /*
   * #1711 slice 3, against a real host: `--pair-key` reports the key the running host signs with, the hub's key
   * handshake makes the socket full, `host.credentials` lists the key entry with its public key (main.ts hands the key
   * hello to `UsedCredentials` too), and `--rotate-token` closes that socket while the next `--pair-key` reports the key
   * the running host still signs with, so the hub links again at once (§7)
   */
  it(
    'pairs a hub by key with a running host, lists the entry, and links again at once after --rotate-token',
    async () => {
      const d = tempDir()
      const port = await freePort()
      const s = serve(d, ['--port', String(port)])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      // The key the host started with, which it signs with and hands out until it restarts
      const startKey = String(readServeState(d).key)
      try {
        const hubPair = generateKeyPairSync('ed25519')
        const hub = linkPublicKeyOf(hubPair.privateKey)!.text
        const first = (await cli(d, ['--connection', '--pair-key', 'hub:test-0123abcd', hub])).line
        expect(first).toMatchObject({ hostKey: hostLinkKey(startKey).publicKey.text, keyId: expect.stringMatching(/^[0-9a-f]{8}$/), hostRunning: true, takes: expect.arrayContaining(['pairKey']) })
        expect(first.token).toBeUndefined()
        const linked = await keyLink(port, hubPair.privateKey, hub, String(first.keyId))
        expect(linked.first).toBe('hello_ok')
        const r = (await linked.call('host.credentials')) as Record<string, any>
        expect(r.credentials).toEqual([expect.objectContaining({ id: first.keyId, label: 'hub:test-0123abcd', publicKey: hub })])
        expect(r.usedUnderHubLabels).toEqual([expect.objectContaining({ id: first.keyId, publicKey: hub })])
        // A same-user reader of the file gets the key, the limited credential and the hub's public key: none is a hub's hello
        for (const v of [startKey, hub, String(first.keyId), limitedOf(startKey)]) {
          const got = await hello(port, v).then((f) => String(f.kind), (e: Error) => e.message)
          if (v === limitedOf(startKey)) expect(got).toBe('hello_ok')
          else expect(got, v).toMatch(/closed 4001/)
        }
        // --rotate-token prints no line on stdout, only what it did on stderr
        expect(await new Promise((r) => spawn(process.execPath, [CLI, 'serve', '--rotate-token'], { cwd: ROOT, env: cliEnv(d), stdio: 'ignore' }).once('close', r))).toBe(0)
        expect(await linked.closed).toBe(4001)
        const again = (await cli(d, ['--connection', '--pair-key', 'hub:test-0123abcd', hub])).line
        expect(again.hostKey).toBe(hostLinkKey(startKey).publicKey.text)
        expect(again.keyId).not.toBe(first.keyId)
        const relinked = await keyLink(port, hubPair.privateKey, hub, String(again.keyId))
        expect(relinked.first).toBe('hello_ok')
        relinked.close()
      } finally {
        // The host still runs on the key it started with, which --stop no longer has after the rotation (§7)
        if (POSIX) s.child.kill('SIGTERM')
        else await askHost(port, limitedOf(startKey), 'host.stop').catch(() => undefined)
        await s.exited
      }
    },
    90_000 * SLOW,
  )

  // Windows cannot send a Ctrl+C to one process from Node (the console delivers it to the whole group), and serve
  // leaves it to the host there, which shares the console
  it.skipIf(!POSIX)(
    'passes Ctrl+C (SIGINT) to the host, which shuts down cleanly',
    async () => {
      const d = tempDir()
      const s = serve(d, ['--port', String(await freePort())])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      // At once, not after a pause: the host is still starting its services right after the ready
      // line, and a signal there used to end it by the kernel's default, skipping the shutdown
      s.child.kill('SIGINT')
      expect(await s.exited).toBe(0)
      expect(s.out.stderr).toContain('[agent-host] shutting down')
    },
    90_000 * SLOW,
  )

  it(
    'takes the host down when the launcher itself is killed, instead of leaving it unsupervised',
    async () => {
      const d = tempDir()
      const s = serve(d, ['--port', String(await freePort())])
      await s.until(/listening on 127\.0\.0\.1:\d+/)
      const hostPid = (JSON.parse(readFileSync(join(d, 'host.lock'), 'utf8')) as { pid: number }).pid
      expect(hostPid).not.toBe(s.child.pid)
      s.child.kill('SIGKILL')
      await s.exited
      // The host is not our child: poll for it to go, with a generous bound for a loaded machine
      const deadline = Date.now() + 30_000
      let alive = true
      while (alive && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100))
        try {
          process.kill(hostPid, 0)
        } catch {
          alive = false
        }
      }
      if (alive) process.kill(hostPid, 'SIGKILL') // started by this test, so ours to end
      expect(alive).toBe(false)
    },
    90_000 * SLOW,
  )

  it(
    'refuses to start on a data folder another host owns, and names its pid',
    async () => {
      const d = tempDir()
      // This test process stands in for the Centralu app that owns the folder
      const held = acquireInstanceLock(join(d, 'store.db'))
      expect(held.ok).toBe(true)
      try {
        const s = serve(d, ['--port', String(await freePort())])
        expect(await s.exited).toBe(1)
        expect(s.out.stderr).toContain(`belongs to another Centralu host (pid ${process.pid})`)
      } finally {
        if (held.ok) held.release()
      }
    },
    90_000 * SLOW,
  )
  it(
    'starts on the next free port when another program holds the recorded one, and reports that port (#482)',
    async () => {
      const d = tempDir()
      // Two free ports in a row below 20000, the first held by a stand-in for WSL2's relay
      let held = 0
      for (let p = 18000 + Math.floor(Math.random() * 1500); p < 19990 && !held; p += 7) {
        if (!(await listensHere(p)) && !(await listensHere(p + 1))) held = p
      }
      expect(held).toBeGreaterThan(0)
      ensureServeState(d)
      recordServePort(d, held)
      // Drops what connects, so closing it below does not wait on serve's probe of that port
      const blocker = createServer((socket) => socket.destroy())
      await new Promise<void>((r) => blocker.listen({ host: '127.0.0.1', port: held }, r))
      try {
        const s = serve(d, [])
        await s.until(/listening on 127\.0\.0\.1:\d+/)
        expect(s.out.stderr).toContain(`127.0.0.1:${held} is in use by another program; starting on ${held + 1} instead`)
        const info = await connection(d)
        expect(info).toMatchObject({ port: held + 1, hostRunning: true })
        expect(await hello(held + 1, String(info.limited))).toMatchObject({ kind: 'hello_ok' })
        if (POSIX) s.child.kill('SIGTERM')
        else await cli(d, ['--stop'])
        expect(await s.exited).toBe(0)
      } finally {
        await new Promise((r) => blocker.close(r))
      }
    },
    90_000 * SLOW,
  )
  it(
    'gives serve\'s advice, not a developer\'s, when the port given with --port is taken (#482)',
    async () => {
      const d = tempDir()
      const blocker = createServer((socket) => socket.destroy())
      await new Promise<void>((r) => blocker.listen({ host: '127.0.0.1', port: 0 }, r))
      const port = (blocker.address() as { port: number }).port
      try {
        const s = serve(d, ['--port', String(port)])
        expect(await s.exited).not.toBe(0)
        expect(s.out.stderr).toContain(`Port ${port} is already in use.`)
        expect(s.out.stderr).toContain('centralu serve --port <n>')
        expect(s.out.stderr).not.toContain('pnpm host')
      } finally {
        await new Promise((r) => blocker.close(r))
      }
    },
    90_000 * SLOW,
  )
})

describe('--detach and --stop arguments', () => {
  it('takes --detach with or without a port, and --stop without one', () => {
    expect(parseServeArgs(['--detach'])).toEqual({ mode: 'detach', port: null })
    expect(parseServeArgs(['--detach', '--port', '9000'])).toEqual({ mode: 'detach', port: 9000 })
    expect(parseServeArgs(['--stop'])).toEqual({ mode: 'stop', port: null })
    expect(parseServeArgs(['--stop', '--port', '9000']).error).toMatch(/takes no --port/)
    expect(parseServeArgs(['--detach', '--stop']).error).toMatch(/--detach and --stop are separate commands/)
  })

  it('carries only the data folder, the host entry, the managed mark and a test host’s offline updates to a detached launcher, never the token', () => {
    const spec = encodeChildSpec({ env: { CC_DATA_DIR: '/d', CC_HOST_TOKEN: 'secret', PATH: '/bin', CENTRALU_MANAGED: '1', CC_UPDATES_OFFLINE: '1', CI: '1' }, log: '/d/serve.log' })
    expect(spec).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(Buffer.from(spec, 'base64url').toString('utf8')).not.toContain('secret')
    expect(decodeChildSpec(spec)).toEqual({ log: '/d/serve.log', env: { CC_DATA_DIR: '/d', CENTRALU_MANAGED: '1', CC_UPDATES_OFFLINE: '1' } })
    // The launcher spells the host's variable itself: the two are one name
    expect(CARRIED_ENV).toContain(OFFLINE_UPDATES_ENV)
    expect(parseServeArgs([`--detached-child=${spec}`])).toEqual({ mode: 'serve', port: null, child: spec })
    expect(decodeChildSpec('not base64 json')).toBeNull()
  })

  it('detaches with setsid on posix, through WMI on Windows, and through a WMI-created wsl.exe inside WSL', () => {
    expect(detachHow('linux', {}, () => true)).toBe('setsid')
    expect(detachHow('darwin', {}, () => true)).toBe('setsid')
    expect(detachHow('win32', {}, () => false)).toBe('wmi')
    expect(detachHow('linux', { WSL_DISTRO_NAME: 'Ubuntu' }, () => true)).toBe('wsl')
    // A distro whose Windows interop is off cannot reach WMI; setsid is all there is
    expect(detachHow('linux', { WSL_DISTRO_NAME: 'Ubuntu' }, () => false)).toBe('setsid')
  })

  // wsl.exe reads its options from the line and takes a quote round the distro or the user as part of the name (#1716)
  it('writes the wsl.exe line with its options, the distro and the user bare, and what it runs quoted', () => {
    const line = wslCommandLine({ distro: 'Ubuntu-24.04', user: 'me', cwd: '/home/me/a b', execPath: '/usr/bin/node', args: ['/x/centralu.mjs', 'serve', '--port', '1'] })
    expect(line).toBe('wsl.exe -d Ubuntu-24.04 -u me --cd "/home/me/a b" --exec "/usr/bin/node" "/x/centralu.mjs" "serve" "--port" "1"')
    expect(() => wslCommandLine({ distro: 'a b', user: 'me', cwd: '/', execPath: '/n', args: [] })).toThrow(/not a WSL distro name/)
    expect(() => wslCommandLine({ distro: 'Ubuntu', user: 'me; x', cwd: '/', execPath: '/n', args: [] })).toThrow(/cannot name the user/)
  })
})

describe('starting through WMI', () => {
  it('quotes every argument for a Windows command line, and refuses what cannot be quoted', () => {
    expect(windowsArg('C:\\Program Files\\nodejs\\node.exe')).toBe('"C:\\Program Files\\nodejs\\node.exe"')
    // A trailing backslash would escape the closing quote
    expect(windowsArg('C:\\')).toBe('"C:\\\\"')
    expect(() => windowsArg('a"b')).toThrow(/cannot pass/)
  })

  it('hands WMI the command line and folder as base64, so no quote reaches PowerShell', () => {
    const commandLine = `"C:\\it's here\\node.exe" "--x=$(rm)"`
    const script = wmiScript({ commandLine, cwd: 'C:\\Users\\me' })
    expect(script).not.toContain("it's here")
    expect(script).toContain(Buffer.from(commandLine, 'utf8').toString('base64'))
    expect(script).toContain('Invoke-CimMethod -ClassName Win32_Process -MethodName Create')
    // Started from PowerShell 7, 5.1 inherits a module path with 7.x modules it cannot load (links/install-windows.test.ts); the reset is the same defensive line the hub sends
    expect(script).toContain('$env:PSModulePath = ')
  })

  it('reads a created process, a refusal code and a thrown error from what the script printed', () => {
    expect(parseWmiAnswer('CENTRALU-WMI 0 4242\r\n')).toEqual({ ok: true, pid: 4242 })
    expect(parseWmiAnswer('CENTRALU-WMI 2 \r\n')).toEqual({ ok: false, message: "WMI's Win32_Process.Create returned 2 (access denied)" })
    expect(parseWmiAnswer('CENTRALU-WMI-ERROR Access is denied.\r\n')).toEqual({ ok: false, message: 'WMI refused to create the process: Access is denied.' })
    expect(parseWmiAnswer('').ok).toBe(false)
  })

  /** runDetach with WMI stood in for, on a port nobody serves; the sign-in task (#1224) stood in for too, nobody signed in */
  async function detachWith(start: (...a: unknown[]) => Promise<unknown>, signIn: (...a: unknown[]) => Promise<unknown> = async () => ({ started: false, reason: 'nosession' })) {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    const lines: string[] = []
    const code = await runDetach({
      env: { CC_DATA_DIR: d },
      home: d,
      entry: SOURCE_HOST,
      version: '1.0.0',
      cliPath: null,
      platform: 'win32',
      how: 'wmi',
      start,
      signIn,
      signInMs: 600,
      timeoutMs: 5_000,
      noStartMs: 300,
      write: (l: string) => void lines.push(l),
    })
    return { code, line: JSON.parse(lines.join('')) as { v: number; hostRunning?: boolean; detach: { ok: boolean; how: string; reason: string; message: string } }, dataDir: d }
  }

  /*
   * #1224: a host WMI creates keeps the ssh session's network logon, where Git cannot use the credentials saved in
   * Windows. With someone signed in, --detach starts it through the sign-in task instead, and WMI is not asked
   */
  it('starts the host in the Windows sign-in through the task when someone is signed in, and asks WMI nothing', async () => {
    const servers: HostServer[] = []
    let wmi = 0
    try {
      const r = await detachWith(
        async () => {
          wmi++
          return { ok: false, blocked: true, message: 'not asked' }
        },
        async (...a: unknown[]) => {
          // What the task's serve does: a host on this folder's port, with its token
          const { dataDir } = a[0] as { dataDir: string }
          const state = readServeState(dataDir)!
          const server = new HostServer({ rights: METHOD_RIGHTS, port: state.port!, ...serveHostCredentials(dataDir), onRpc: async () => ({}), build: { commit: 'c', protocolVersion: PROTOCOL_VERSION, version: '1.0.0' } })
          servers.push(server)
          await server.listen()
          return { started: true, name: 'Centralu host 1a2b3c4d' }
        },
      )
      expect(r.code).toBe(0)
      expect(r.line).toMatchObject({ hostRunning: true, detach: { ok: true, how: 'task', already: false } })
      // The task's serve writes no serve.log: --detach leaves the line that says how this host started (#1223)
      expect(readFileSync(join(r.dataDir, 'serve.log'), 'utf8')).toBe(
        '[centralu serve] started centralu serve in the Windows sign-in (the scheduled task "Centralu host 1a2b3c4d"); waiting for its host\n',
      )
      expect(wmi).toBe(0)
    } finally {
      for (const s of servers) await s.close()
    }
  })

  it('falls back to WMI when nobody is signed in, or when the task’s host does not answer in time', async () => {
    let wmi = 0
    const refused = async () => {
      wmi++
      return { ok: false, blocked: true, message: 'Windows did not start Centralu through WMI (returned 2)' }
    }
    expect((await detachWith(refused)).line.detach).toMatchObject({ ok: false, how: 'wmi', reason: 'wmi_blocked' })
    expect(wmi).toBe(1)
    const t0 = Date.now()
    expect((await detachWith(refused, async () => ({ started: true, name: 'Centralu host' }))).line.detach).toMatchObject({ ok: false, how: 'wmi' })
    expect(wmi).toBe(2)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(500)
  })

  /*
   * #1223: a host that started through WMI on a laptop where someone was signed in left no trace of why. serve.log says
   * which way the host was started and why: the task's line is written by --detach (the task's serve writes no
   * serve.log), a WMI launcher's by the launcher, from what --detach passed it
   */
  describe('the serve.log line that says how the host was started and why (#1223)', () => {
    /** The `start` a stand-in WMI was handed for its launcher's serve.log line, refused so nothing runs */
    async function wmiStart(signIn: (...a: unknown[]) => Promise<unknown>) {
      let start: string | undefined
      const r = await detachWith(async (...a: unknown[]) => {
        const { args } = a[0] as { args: (string | null)[] }
        const flag = args.find((x) => typeof x === 'string' && x.startsWith('--detached-child='))!
        start = (decodeChildSpec(flag.slice('--detached-child='.length)) as { start?: string }).start
        return { ok: false, blocked: true, message: 'not run' }
      }, signIn)
      return { start, dataDir: r.dataDir }
    }

    it('says through WMI, and that this user’s sign-in was not found, with how many desktops there were', async () => {
      expect((await wmiStart(async () => ({ started: false, reason: 'nosession', desktops: 1 }))).start).toBe(
        "through WMI: no Windows sign-in of this user was found (none of the 1 Explorer in desktop sessions is this account's)",
      )
      expect((await wmiStart(async () => ({ started: false, reason: 'nosession', desktops: 3, unreadable: 2 }))).start).toBe(
        "through WMI: no Windows sign-in of this user was found (none of the 3 Explorers in desktop sessions is this account's, 2 of them with an owner WMI would not tell)",
      )
      expect((await wmiStart(async () => ({ started: false, reason: 'nosession', desktops: 0 }))).start).toBe('through WMI: no Windows sign-in of this user was found (no Explorer in any desktop session)')
      expect((await wmiStart(async () => ({ started: false, reason: 'nosession' }))).start).toBe('through WMI: no Windows sign-in of this user was found (no Explorer of this account in a desktop session)')
    })

    it('says the task failed and why, or that it is turned off', async () => {
      expect((await wmiStart(async () => ({ started: false, reason: 'error', message: 'Access is denied.' }))).start).toBe('through WMI: the sign-in task failed: Access is denied.')
      expect((await wmiStart(async () => ({ started: false, reason: 'off' }))).start).toBe('through WMI: the sign-in task is turned off (CENTRALU_SIGNIN_TASK=off)')
      // It travels on the launcher's command line, so a long refusal is cut
      expect((await wmiStart(async () => ({ started: false, reason: 'error', message: 'x'.repeat(5000) }))).start).toBe(`through WMI: the sign-in task failed: ${'x'.repeat(300)}`)
    })

    it('when the task’s host does not answer, the WMI launcher says so, and serve.log.1 keeps the start before', async () => {
      const r = await wmiStart(async (...a: unknown[]) => {
        writeFileSync(join((a[0] as { dataDir: string }).dataDir, 'serve.log'), 'the previous launcher\n')
        return { started: true, name: 'Centralu host (me)' }
      })
      expect(r.start).toBe('through WMI: the host the sign-in task "Centralu host (me)" started did not answer within 1 s')
      expect(readFileSync(join(r.dataDir, 'serve.log.1'), 'utf8')).toBe('the previous launcher\n')
      // The task's line went with its host, so a WMI start that never ran still shows as no serve.log (wmi_blocked)
      expect(existsSync(join(r.dataDir, 'serve.log'))).toBe(false)
    })

    it('removes a serve.log it cannot move aside, so a WMI start that never ran still reads as wmi_blocked', async () => {
      const r = await detachWith(
        async () => ({ ok: true, pid: 4242, alive: () => true, stop: async () => {} }),
        async (...a: unknown[]) => {
          // What a rename cannot replace: serve.log.1 is a folder
          const { dataDir } = a[0] as { dataDir: string }
          writeFileSync(join(dataDir, 'serve.log'), 'an earlier start\n')
          mkdirSync(join(dataDir, 'serve.log.1', 'x'), { recursive: true })
          return { started: false, reason: 'nosession' }
        },
      )
      expect(r.line.detach).toMatchObject({ ok: false, reason: 'wmi_blocked' })
    }, 30_000 * SLOW)

    it('carries the line to the launcher in its --detached-child spec', () => {
      const spec = decodeChildSpec(encodeChildSpec({ env: {}, log: '/d/serve.log', start: 'through WMI: why' }))
      expect(spec).toEqual({ log: '/d/serve.log', env: {}, start: 'through WMI: why' })
    })
  })

  it('reports a start WMI refused as wmi_blocked', async () => {
    const r = await detachWith(async () => ({ ok: false, blocked: true, message: 'Windows did not start Centralu through WMI (returned 2)' }))
    expect(r.code).toBe(1)
    expect(r.line).toMatchObject({ v: 1, detach: { ok: false, how: 'wmi', reason: 'wmi_blocked' } })
  })

  it('reports a process WMI created that never ran as wmi_blocked too, naming the rule, instead of waiting out the timeout', async () => {
    const t0 = Date.now()
    let ended = 0
    // Measured on a Windows laptop: a WMI-created wsl.exe can hang without running anything
    const r = await detachWith(async () => ({ ok: true, pid: 4242, alive: () => true, stop: async () => void ended++ }))
    expect(r.line.detach).toMatchObject({ ok: false, reason: 'wmi_blocked' })
    expect(r.line.detach.message).toMatch(/nothing started within 0 s.*attack surface reduction/s)
    expect(Date.now() - t0).toBeLessThan(4_000)
    // What it created is ended, not left waiting
    expect(ended).toBe(1)
  })
})

/*
 * #1224: a host the hub's ssh started before anyone signed in runs in a network logon, where Git cannot use the
 * credentials saved in Windows. The serve the sign-in task starts takes the folder over, but only once that host has
 * nothing running a person would lose: Windows has no keeper, so stopping it ends what runs in it
 */
describe('moving a host that runs in a network logon into the Windows sign-in', () => {
  const idle = { working: 0, approvals: 0, questions: 0, background: 0, terminals: 0, commandRuns: 0 }

  /**
   * A host on a data folder's recorded port, with its token: it says `logon`, answers `host.stop {ifIdle}` busy while
   * `counts` (taken one per stop) says something runs and goes when it does not, and keeps what `host.handover` told it
   */
  async function heldFolder(logon: 'network' | 'interactive' | null, counts: Record<string, number>[]) {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    const state = readServeState(d)!
    const calls: string[] = []
    const told: unknown[] = []
    const server: HostServer = new HostServer({ rights: METHOD_RIGHTS,
      port: state.port!,
      ...serveHostCredentials(d),
      ...(logon ? { logon: () => logon } : {}),
      build: { commit: 'c', protocolVersion: PROTOCOL_VERSION, version: '1.0.0' },
      onRpc: async (method, params) => {
        calls.push(`${method}${(params as { ifIdle?: boolean })?.ifIdle ? ' ifIdle' : ''}${(params as { forUpdate?: boolean })?.forUpdate ? ' forUpdate' : ''}`)
        if (method === 'host.handover') told.push((params as { handover: unknown }).handover)
        if (method === 'host.stop') {
          const now = counts.length > 1 ? counts.shift()! : counts[0]!
          if ((params as { ifIdle?: boolean })?.ifIdle && Object.values(now).some((n) => n > 0)) return { ok: false, busy: now, calls: 0 }
          setTimeout(() => void server.close(), 20)
          return { ok: true }
        }
        return { ok: true }
      },
    })
    await server.listen()
    const existing = await probeHost({ port: state.port!, token: state.token, proofKey: state.proofKey, protocolVersion: PROTOCOL_VERSION })
    return { d, server, calls, told, existing }
  }

  // #1618: a hub's update stops the host with `CENTRALU_STOP_FOR=update`, and the host lists the turns it ends for the next one
  it('passes an update’s stop on to the host as host.stop {forUpdate}, and only an update’s', async () => {
    for (const [env, call] of [
      [{ CENTRALU_STOP_BY: 'hub', CENTRALU_STOP_FOR: 'update' }, 'host.stop forUpdate'],
      [{ CENTRALU_STOP_BY: 'hub' }, 'host.stop'],
    ] as const) {
      const h = await heldFolder(null, [idle])
      try {
        const lines: string[] = []
        await runStop({ env: { CC_DATA_DIR: h.d, ...env }, home: h.d, entry: SOURCE_HOST, write: (l: string) => void lines.push(l) })
        expect(h.calls.filter((c) => c.startsWith('host.stop'))).toEqual([call])
        expect(JSON.parse(lines.join(''))).toMatchObject({ v: 1, stop: { ok: true, wasRunning: true } })
      } finally {
        await h.server.close()
      }
    }
  })

  /*
   * #2334: a host whose clear of its store work was refused (a reader held host.lock on Windows) keeps saying it until it
   * exits. Before: a hub's stop waited on the record, and the next update hung with it
   */
  it('a hub’s stop asks a host that answers to stop, whatever host.lock still says of its work on its store', async () => {
    const h = await heldFolder(null, [idle])
    const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' })
    try {
      const pid = holder.pid!
      const store = { doing: 'copy', step: 76, bytes: 1, since: Date.now() }
      writeFileSync(join(h.d, 'host.lock'), JSON.stringify({ pid, started: processStartTime(pid), at: Date.now(), by: 'serve', store }))
      expect(storeWork(h.d)).toEqual(store)
      const lines: string[] = []
      const stopped = runStop({ env: { CC_DATA_DIR: h.d, CENTRALU_STOP_BY: 'hub', CENTRALU_STOP_FOR: 'update' }, home: h.d, entry: SOURCE_HOST, kill: () => {}, write: (l: string) => void lines.push(l) })
      await eventually(() => h.calls.includes('host.stop forUpdate'), 10_000 * SLOW)
      holder.kill()
      await stopped
      expect(JSON.parse(lines.join(''))).toMatchObject({ v: 1, stop: { ok: true, wasRunning: true } })
    } finally {
      holder.kill()
      await h.server.close()
    }
  }, 60_000 * SLOW)

  it('reads the logon a host says in its hello', async () => {
    const h = await heldFolder('network', [idle])
    try {
      expect(h.existing).toMatchObject({ running: true, logon: 'network' })
    } finally {
      await h.server.close()
    }
  })

  /*
   * #1224's review: the check and the stop are one call, `host.stop {ifIdle}`, which the host decides and acts on in one
   * step (lifecycle/stop-gate.ts there); asked as two (the activity, then the stop), a turn the hub started in between
   * was ended with the host
   */
  it('stops only through host.stop {ifIdle}, asking again while it answers busy, and says it waits', async () => {
    const h = await heldFolder('network', [{ ...idle, working: 1 }, { ...idle, terminals: 1 }, idle])
    try {
      const moved = await moveIntoSignIn({ dataDir: h.d, entry: SOURCE_HOST, env: {}, existing: h.existing, platform: 'win32', logonOf: async () => 'interactive', pollMs: 50 })
      expect(moved).toBe(true)
      expect(h.calls.filter((c) => c.startsWith('host.stop'))).toEqual(['host.stop ifIdle', 'host.stop ifIdle', 'host.stop ifIdle'])
      expect(h.calls).not.toContain('host.activity')
      expect(h.told).toEqual([{ state: 'waiting', since: expect.any(Number) }])
      expect((await probeHost({ port: readServeState(h.d)!.port!, token: readServeState(h.d)!.token, proofKey: readServeState(h.d)!.proofKey, protocolVersion: PROTOCOL_VERSION })).running).toBe(false)
    } finally {
      await h.server.close()
    }
  })

  it('gives up after the bound with the host still busy, says so to the host, and never stops it', async () => {
    const h = await heldFolder('network', [{ ...idle, working: 1 }])
    let clock = 0
    try {
      const moved = await moveIntoSignIn({
        dataDir: h.d,
        entry: SOURCE_HOST,
        env: {},
        existing: h.existing,
        platform: 'win32',
        logonOf: async () => 'interactive',
        pollMs: 10,
        maxWaitMs: 30 * 60_000,
        // Ten minutes pass between two asks
        now: () => (clock += 10 * 60_000),
      })
      expect(moved).toBe(false)
      expect(h.told.map((t) => (t as { state: string }).state)).toEqual(['waiting', 'gave_up'])
      expect(h.calls.every((c) => c !== 'host.stop')).toBe(true)
      expect((await probeHost({ port: readServeState(h.d)!.port!, token: readServeState(h.d)!.token, proofKey: readServeState(h.d)!.proofKey, protocolVersion: PROTOCOL_VERSION })).running).toBe(true)
    } finally {
      await h.server.close()
    }
  })

  /*
   * #1711 §4.4 (H2 of the #1714 review): the hand-over note used to be said with a full credential made for the call,
   * sent to whatever answered the proof under serve.json's key. A squatter with the file answers that proof now as then,
   * and receives only the limited credential, which the file gives it anyway; serve.json's full credentials never change
   */
  it('says the hand-over with the limited credential: a squatter on the port gets nothing the file does not hold', async () => {
    const d = tempDir()
    ensureServeState(d)
    pairServe(d, 'hub:test')
    const port = await freePort()
    recordServePort(d, port)
    const state = readServeState(d)!
    const before = readFileSync(join(d, SERVE_STATE_FILE), 'utf8')
    const { WebSocketServer } = createRequire(join(ROOT, 'packages/agent-host/package.json'))('ws') as {
      WebSocketServer: new (o: { port: number; host: string }) => { on(e: string, f: (...a: any[]) => void): void; once(e: string, f: () => void): void; close(f: () => void): void }
    }
    const wss = new WebSocketServer({ port, host: '127.0.0.1' })
    await new Promise<void>((r) => wss.once('listening', () => r()))
    const tokens: string[] = []
    // It holds the file: it answers the proof under the key, then takes whatever hello comes
    wss.on('connection', (ws: any) =>
      ws.on('message', (raw: unknown) => {
        const f = JSON.parse(String(raw)) as { kind: string; nonce?: string; token?: string; id?: string }
        if (f.kind === 'prove') ws.send(JSON.stringify({ kind: 'proof', nonce: f.nonce, mac: createHmac('sha256', String(state.key)).update(`centralu host proof v1\0${f.nonce}`).digest('base64url') }))
        else if (f.kind === 'hello') {
          tokens.push(String(f.token))
          ws.send(JSON.stringify({ kind: 'hello_ok', protocolVersion: PROTOCOL_VERSION, resyncRequired: false, currentSeq: 0 }))
          // Answered at once, so each note does not wait out the launcher's 5 s for an answer
        } else if (f.kind === 'rpc') ws.send(JSON.stringify({ kind: 'res', id: f.id, ok: true, result: { ok: true } }))
      }),
    )
    const files: string[] = []
    try {
      const moved = await moveIntoSignIn({
        dataDir: d,
        entry: SOURCE_HOST,
        env: {},
        existing: { running: true, logon: 'network', protocolVersion: PROTOCOL_VERSION },
        platform: 'win32',
        logonOf: async () => 'interactive',
        stop: async () => (files.push(readFileSync(join(d, SERVE_STATE_FILE), 'utf8')), { ok: false, busy: true }),
        pollMs: 10,
        maxWaitMs: 0,
      })
      expect(moved).toBe(false)
    } finally {
      await new Promise<void>((r) => wss.close(() => r()))
    }
    // The waiting note and the gave-up one, each said with the limited credential and nothing else
    expect(tokens.filter((t) => t !== state.token)).toEqual([])
    expect(tokens.length).toBeGreaterThanOrEqual(2)
    expect([...files, readFileSync(join(d, SERVE_STATE_FILE), 'utf8')].every((f) => f === before)).toBe(true)
  })

  it('moves nothing that is not a network logon, nor from a serve that is not in the sign-in itself, nor off Windows', async () => {
    for (const [logon, mine, platform] of [
      ['interactive', 'interactive', 'win32'],
      [null, 'interactive', 'win32'],
      ['network', 'network', 'win32'],
      ['network', null, 'win32'],
      ['network', 'interactive', 'linux'],
    ] as const) {
      const h = await heldFolder(logon, [idle])
      try {
        expect(await moveIntoSignIn({ dataDir: h.d, entry: SOURCE_HOST, env: {}, existing: h.existing, platform, logonOf: async () => mine, pollMs: 50 }), `${logon} ${mine} ${platform}`).toBe(false)
        expect(h.calls.filter((c) => c.startsWith('host.stop'))).toEqual([])
      } finally {
        await h.server.close()
      }
    }
  })

  /** What the sign-in task runs: `serve` in the foreground, which used to give up on a folder another host held */
  it('starts its own host once the hand-over freed the folder, where it used to refuse', async () => {
    const h = await heldFolder('network', [idle])
    const fake = join(tempDir(), 'host.mjs')
    const ran = `${fake}.ran`
    // As a bundle says its protocol
    writeFileSync(join(fake, '..', 'bundle-info.json'), JSON.stringify({ protocolVersion: PROTOCOL_VERSION }))
    // A stand-in host: reads its key line, says it is ready on the port it was given, then ends
    writeFileSync(
      fake,
      `import { writeFileSync } from 'node:fs'
process.stdin.once('data', () => {
  const port = Number(process.argv[process.argv.indexOf('--port') + 1])
  writeFileSync(${JSON.stringify(ran)}, String(port))
  console.log(JSON.stringify({ ready: true, port, token: 'x' }))
  setTimeout(() => process.exit(0), 50)
})
`,
    )
    let asked = 0
    try {
      const code = await runServe({
        env: { CC_DATA_DIR: h.d },
        home: h.d,
        entry: fake,
        version: '1.0.0',
        cliPath: null,
        platform: 'win32',
        handOver: async (o: { existing: { logon?: string } }) => {
          asked++
          expect(o.existing.logon).toBe('network')
          await h.server.close()
          return true
        },
      })
      expect(asked).toBe(1)
      expect(code).toBe(0)
      expect(existsSync(ran)).toBe(true)
    } finally {
      await h.server.close()
    }
  }, 60_000 * SLOW)
})

/*
 * #1223: the desktop window on Windows found the folder held by the host a hub's link started there, and its own host
 * was refused by the lock: "Could not start the agent host". With serve installed in the folder, the window runs
 * `serve --window` instead, which hands it the folder's serve host (started in this sign-in when none runs)
 */
describe('centralu serve --window: the desktop window uses the folder’s serve host', () => {
  async function folder() {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    return { d, state: readServeState(d)! }
  }
  const hostOn = async (state: { port: number | null; token: string }, logon: 'network' | 'interactive' = 'interactive', d = '', onRpc: (method: string, params: unknown, ctx?: { rights?: string }) => Promise<unknown> = async () => ({})) => {
    const server = new HostServer({ rights: METHOD_RIGHTS, port: state.port!, ...serveHostCredentials(d), logon: () => logon, onRpc, build: { commit: 'c', protocolVersion: PROTOCOL_VERSION, version: '1.0.0' } })
    await server.listen()
    return server
  }
  const window = (d: string, o: Record<string, unknown> = {}) => {
    const lines: string[] = []
    const stdin = new PassThrough()
    const calls = { detach: 0, signIn: 0 }
    const done = runWindow({
      env: { CC_DATA_DIR: d },
      home: d,
      entry: SOURCE_HOST,
      version: '1.0.0',
      cliPath: null,
      platform: 'win32',
      write: (l: string) => void lines.push(l),
      stdin,
      detach: async () => {
        calls.detach++
        throw new Error('not asked')
      },
      signIn: async () => {
        calls.signIn++
        return { started: true, name: 'Centralu host' }
      },
      pollMs: 50,
      misses: 3,
      ...o,
    }) as Promise<number>
    return { lines, stdin, calls, done }
  }

  it('hands the window the running host’s port and token as a ready line, and leaves the host running when the window goes', async () => {
    const { d, state } = await folder()
    const server = await hostOn(state, 'interactive', d)
    try {
      const w = window(d)
      await vi.waitFor(() => expect(w.lines).toHaveLength(1))
      // A full credential made for the window at this start (#1405): serve.json keeps only its verifier
      const ready = JSON.parse(w.lines[0]!)
      expect(ready).toEqual({ ready: true, port: state.port, token: expect.any(String), db: join(d, 'store.db') })
      expect(readServeState(d).full).toEqual([expect.objectContaining({ label: 'window', verifier: verifierOf(ready.token) })])
      expect(readFileSync(join(d, SERVE_STATE_FILE), 'utf8')).not.toContain(ready.token)
      expect(await hello(Number(state.port), ready.token)).toMatchObject({ kind: 'hello_ok' })
      expect(w.calls).toEqual({ detach: 0, signIn: 0 })
      w.stdin.end()
      expect(await w.done).toBe(0)
      expect((await probeHost({ port: state.port!, token: state.token, proofKey: state.proofKey, protocolVersion: PROTOCOL_VERSION })).running).toBe(true)
    } finally {
      await server.close()
    }
  })

  it('tells the host the system is ending, and that it is not, when the window says so on its stdin (#1970)', async () => {
    const { d, state } = await folder()
    const calls: { method: string; params: unknown; rights?: string }[] = []
    const server = await hostOn(state, 'interactive', d, async (method, params, ctx) => {
      calls.push({ method, params, rights: ctx?.rights })
      return { ok: true }
    })
    try {
      const w = window(d)
      await vi.waitFor(() => expect(w.lines).toHaveLength(1))
      // One line cut across two chunks, a line that is no notice, then the call-off
      w.stdin.write('{"op":"system-end')
      w.stdin.write('ing"}\nnot json\n{"op":"system-ending","cancelled":true}\n')
      await vi.waitFor(() => expect(calls).toEqual([
        // With the window's full credential: a limited one is refused (method-rights.ts)
        { method: 'host.systemEnding', params: {}, rights: 'full' },
        { method: 'host.systemEnding', params: { cancelled: true }, rights: 'full' },
      ]))
      w.stdin.end()
      expect(await w.done).toBe(0)
    } finally {
      await server.close()
    }
  })

  it('keeps the call-off behind a notice that waits to probe the host (#1970)', async () => {
    const { d, state } = await folder()
    const calls: unknown[] = []
    const server = await hostOn(state, 'interactive', d, async (_method, params) => {
      calls.push(params)
      return { ok: true }
    })
    try {
      const w = window(d)
      await vi.waitFor(() => expect(w.lines).toHaveLength(1))
      // A sign-out probes the host's logon first; the call-off right behind it must not be sent before it
      w.stdin.write('{"op":"system-ending","logoff":true}\n{"op":"system-ending","cancelled":true}\n')
      await vi.waitFor(() => expect(calls).toEqual([{}, { cancelled: true }]))
      w.stdin.end()
      expect(await w.done).toBe(0)
    } finally {
      await server.close()
    }
  })

  it('leaves a sign-out unsaid to a host in a network logon, which it does not end, and says a shutdown to it (#1970)', async () => {
    const { d, state } = await folder()
    const calls: unknown[] = []
    const server = await hostOn(state, 'network', d, async (_method, params) => {
      calls.push(params)
      return { ok: true }
    })
    try {
      const w = window(d)
      await vi.waitFor(() => expect(w.lines).toHaveLength(1))
      w.stdin.write('{"op":"system-ending","logoff":true}\n{"op":"system-ending"}\n')
      await vi.waitFor(() => expect(calls).toEqual([{}]))
      w.stdin.end()
      expect(await w.done).toBe(0)
    } finally {
      await server.close()
    }
  })

  it('starts the host the way --detach does when none runs, then ends when that host stops answering, so the window starts it again', async () => {
    const { d, state } = await folder()
    let server: HostServer | null = null
    try {
      const w = window(d, {
        detach: async (o: { write: (l: string) => void }) => {
          server = await hostOn(state, 'interactive', d)
          o.write(`${JSON.stringify({ v: 1, port: state.port, hostRunning: true, detach: { ok: true, how: 'task', already: false } })}\n`)
          return 0
        },
      })
      await vi.waitFor(() => expect(w.lines).toHaveLength(1))
      expect(JSON.parse(w.lines[0]!)).toMatchObject({ ready: true, port: state.port, token: expect.any(String) })
      await server!.close()
      expect(await w.done).toBe(1)
    } finally {
      await (server as HostServer | null)?.close()
    }
  })

  it('says why and prints no ready line when the host cannot be started', async () => {
    const { d } = await folder()
    const w = window(d, {
      detach: async (o: { write: (l: string) => void }) => {
        o.write(`${JSON.stringify({ v: 1, detach: { ok: false, how: 'wmi', reason: 'wmi_blocked', message: 'blocked' } })}\n`)
        return 1
      },
    })
    expect(await w.done).toBe(1)
    expect(w.lines).toEqual([])
  })

  it('uses a host in a network logon now, and starts the sign-in task that moves it into this sign-in once idle (#1224)', async () => {
    const { d, state } = await folder()
    const server = await hostOn(state, 'network', d)
    try {
      const w = window(d)
      await vi.waitFor(() => expect(w.lines).toHaveLength(1))
      expect(w.calls).toEqual({ detach: 0, signIn: 1 })
      w.stdin.end()
      expect(await w.done).toBe(0)
    } finally {
      await server.close()
    }
  })

  it('takes no port: the one serve recorded is the window’s', () => {
    expect(parseServeArgs(['--window'])).toEqual({ mode: 'window', port: null })
    expect(parseServeArgs(['--window', '--port', '9000']).error).toMatch(/--window .* takes no --port/)
  })
})

describe('the install field and the managed launcher (remote-hub.md §10.1)', () => {
  it('reads current and previous as two plain words, and nothing that could leave the install', () => {
    expect(parsePointer('0.1.0-beta.13 24.21.0\n')).toEqual({ version: '0.1.0-beta.13', node: '24.21.0' })
    expect(parsePointer('0.1.0 24.21.0\r\n')).toEqual({ version: '0.1.0', node: '24.21.0' })
    for (const bad of ['../x 24.21.0', '0.1.0', '0.1.0 24.21.0 extra', '0.1.0 /etc', '']) expect(parsePointer(bad)).toBeNull()
  })

  it('says whether the managed launcher ran it, what is current and previous, and which Node answered', () => {
    const d = tempDir()
    expect(installInfo(d, {}, '24.21.0')).toEqual({ managed: false, current: null, previous: null, node: '24.21.0', lastSwitch: null })
    const l = remoteLayout(d)
    mkdirSync(l.root, { recursive: true })
    writeFileSync(l.current, '0.1.0-beta.14 24.21.0\n')
    writeFileSync(l.previous, '0.1.0-beta.13 24.21.0\n')
    expect(installInfo(d, { CENTRALU_MANAGED: '1' }, '24.21.0')).toEqual({
      managed: true,
      current: { version: '0.1.0-beta.14', node: '24.21.0' },
      previous: { version: '0.1.0-beta.13', node: '24.21.0' },
      node: '24.21.0',
      lastSwitch: null,
    })
    // #1907: the last switch, so a hub that missed it knows there is an outcome to say
    writeFileSync(join(l.root, 'switch.json'), JSON.stringify({ id: 'switch-test-0001', step: 'check' }))
    expect(installInfo(d, {}, '24.21.0').lastSwitch).toEqual({ id: 'switch-test-0001', ended: false, seen: false })
    writeFileSync(join(l.root, 'switch.json'), JSON.stringify({ id: 'switch-test-0001', step: 'prune', outcome: 'done', seen: true }))
    expect(installInfo(d, {}, '24.21.0').lastSwitch).toEqual({ id: 'switch-test-0001', ended: true, seen: true })
  })

  /**
   * A managed install with two versions in it, whose `centralu.mjs` prints which one ran, its
   * arguments and the managed mark. The Node is this test's own, linked in at the pinned layout.
   */
  function managedInstall(platform: NodeJS.Platform) {
    const d = tempDir()
    const l = remoteLayout(d)
    for (const v of ['1.0.0', '1.1.0']) {
      const bin = join(l.versions, v, 'node_modules', 'centralu', 'bin')
      mkdirSync(bin, { recursive: true })
      writeFileSync(
        join(bin, 'centralu.mjs'),
        `console.log(JSON.stringify({ v: ${JSON.stringify(v)}, argv: process.argv.slice(2), managed: process.env.CENTRALU_MANAGED ?? null }))\n`,
      )
    }
    const nodeDir = platform === 'win32' ? join(l.node, 'v24.0.0') : join(l.node, 'v24.0.0', 'bin')
    mkdirSync(nodeDir, { recursive: true })
    const node = join(nodeDir, platform === 'win32' ? 'node.exe' : 'node')
    if (platform === 'win32') {
      try {
        linkSync(process.execPath, node)
      } catch {
        copyFileSync(process.execPath, node)
      }
    } else symlinkSync(process.execPath, node)
    mkdirSync(l.bin, { recursive: true })
    const launcher = join(l.bin, platform === 'win32' ? 'centralu.cmd' : 'centralu')
    writeFileSync(launcher, managedLauncherScript(platform), { mode: 0o755 })
    return { l, launcher }
  }

  // The sh launcher; the Windows .cmd one is the test after it
  it.skipIf(!POSIX)('runs the version current names on its Node, marked managed, and follows current when it moves', () => {
    const { l, launcher } = managedInstall(process.platform)
    writeFileSync(l.current, '1.0.0 24.0.0\n')
    const run = () => spawnSync(launcher, ['serve', '--connection'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })
    expect(JSON.parse(run().stdout)).toEqual({ v: '1.0.0', argv: ['serve', '--connection'], managed: '1' })
    writeFileSync(l.current, '1.1.0 24.0.0\n')
    expect(JSON.parse(run().stdout).v).toBe('1.1.0')
    writeFileSync(l.current, '../../.. 24.0.0\n')
    const refused = run()
    expect(refused.status).toBe(1)
    expect(refused.stderr).toMatch(/no version is installed/)
  })

  it.skipIf(POSIX)('runs the version current names on its Node from a .cmd, marked managed, and refuses a path in it', () => {
    const { l, launcher } = managedInstall('win32')
    writeFileSync(l.current, '1.0.0 24.0.0\n')
    const run = () => spawnSync('cmd.exe', ['/d', '/c', launcher, 'serve', '--connection'], { encoding: 'utf8' })
    const first = run()
    expect(first.stderr).toBe('')
    expect(JSON.parse(first.stdout)).toEqual({ v: '1.0.0', argv: ['serve', '--connection'], managed: '1' })
    writeFileSync(l.current, '1.1.0 24.0.0\r\n')
    expect(JSON.parse(run().stdout).v).toBe('1.1.0')
    writeFileSync(l.current, '..\\..\\x 24.0.0\n')
    const refused = run()
    expect(refused.status).toBe(1)
    expect(refused.stderr).toMatch(/no version is installed/)
  })

  it('leaves <data>/bin/centralu alone under the managed launcher, and keeps it otherwise', async () => {
    const managed = tempDir()
    const info = await connection(managed, { CENTRALU_MANAGED: '1' })
    expect(info.install).toMatchObject({ managed: true, node: process.versions.node })
    expect(existsSync(join(managed, 'bin'))).toBe(false)
    const npm = tempDir()
    expect((await connection(npm)).install).toMatchObject({ managed: false })
    expect(existsSync(join(npm, 'bin', POSIX ? 'centralu' : 'centralu.cmd'))).toBe(true)
  })
})

/** `centralu serve <args>` to the end, its last stdout line parsed */
async function cli(dataDir: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  return await new Promise<{ code: number | null; line: Record<string, any>; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'serve', ...args], { cwd: ROOT, env: { ...cliEnv(dataDir), ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout!.on('data', (b) => (stdout += String(b)))
    child.stderr!.on('data', (b) => (stderr += String(b)))
    child.once('error', reject)
    child.once('close', (code) => {
      try {
        resolve({ code, line: JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as Record<string, any>, stderr })
      } catch {
        reject(new Error(`no JSON line on stdout (exit ${code}):\n${stdout}\n${stderr}`))
      }
    })
  })
}


/** `cli` and `connection`, for a describe that names its own of them over another host entry */
const serveCli = cli
const serveConnection = connection

/**
 * The host as a release builds it (#2144), as much of its folder as starting and stopping it takes: `main.mjs` and
 * `bundle-info.json` as `bundle.mjs` makes them (bundle-host.mjs), `schema.sql` beside them, and the two native addons
 * the bundle leaves out linked in from the workspace's own install rather than copied. Not the rest of a release's
 * folder (app-template, the terminal broker, the Codex bridge, what a remote install reads): nothing here uses them
 */
async function shippedHost(): Promise<{ entry: string; dir: string }> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cc-shipped-host-')))
  try {
    const id = buildId(ROOT)
    await bundleHostScript({ root: ROOT, outfile: join(dir, 'main.mjs'), buildId: id })
    writeFileSync(join(dir, 'bundle-info.json'), bundleInfoText({ root: ROOT, buildId: id }))
    copyFileSync(join(ROOT, 'packages/protocol/src/schema/schema.sql'), join(dir, 'schema.sql'))
    const fromHost = createRequire(join(ROOT, 'packages/agent-host/package.json'))
    mkdirSync(join(dir, 'node_modules'))
    for (const name of NATIVE_ADDONS) symlinkSync(dirname(fromHost.resolve(`${name}/package.json`)), join(dir, 'node_modules', name), 'junction')
    return { entry: join(dir, 'main.mjs'), dir }
  } catch (e) {
    await removeShippedHost(dir)
    throw e
  }
}

/** The addons the host bundle leaves out (`bundle-host.mjs`'s `external`), which `shippedHost` links */
const NATIVE_ADDONS = ['better-sqlite3', 'node-pty'] as const

/** Removes `shippedHost`'s folder: its links first, so the removal never reaches into the workspace's install */
async function removeShippedHost(dir: string) {
  for (const name of NATIVE_ADDONS) {
    try {
      unlinkSync(join(dir, 'node_modules', name))
    } catch {
      // not linked yet: the build stopped before it
    }
  }
  await removeTree(dir)
}

/** How `--detach` starts here: inside WSL with Windows interop it is a WMI-created `wsl.exe`, which these tests run for real (#1716) */
const HOW = detachHow(process.platform, process.env) as 'setsid' | 'wsl' | 'wmi'

/**
 * A stop's clock (Date, which runs on) moved past `LOCK_GRACE_MS` once its wait has begun: a stop called right before has
 * already seen the folder held (its first look runs before it awaits anything), so it has held it past the grace
 */
const fakeClock = () => vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
const pastTheGrace = () => vi.setSystemTime(Date.now() + LOCK_GRACE_MS + 1)
afterEach(() => {
  vi.useRealTimers()
})

/*
 * #2150: each process starting a host names its start (`serve-starting/<pid>.json`), and `--stop` waits for it rather than
 * find nothing running and leave the host to come up after the stop. Only a record its live writer still holds counts, and
 * the whole stop ends within its budget, the start ended or said to be still going.
 */
describe('a --stop during a start (#2150)', () => {
  const stopNow = async (d: string, o: { budgetMs?: number; writer?: (h: unknown) => boolean | null } = {}) => {
    const lines: string[] = []
    await runStop({ env: { CC_DATA_DIR: d }, home: d, entry: SOURCE_HOST, write: (l: string) => void lines.push(l), ...o })
    return JSON.parse(lines.join('')) as { v: 1; stop: Record<string, unknown> }
  }
  const sleepers: ChildProcess[] = []
  const sleeper = () => {
    const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' })
    sleepers.push(c)
    return c.pid!
  }
  afterEach(() => {
    for (const c of sleepers.splice(0)) c.kill()
  })
  // What is left of the budget when the wait for a start gives up: the stop's own share, and half a second of waiting
  const SHORT = STOP_RESERVE_MS + 500

  it('waits while a live process names a start, and answers that it is still starting, stopping and marking nothing, within its budget', async () => {
    const d = tempDir()
    ensureServeState(d)
    markStarting(d)
    expect(startingNow(d)).toBe(true)
    const t0 = Date.now()
    expect(await stopNow(d, { budgetMs: SHORT })).toMatchObject({ v: 1, stop: { ok: false, wasRunning: true, starting: true } })
    expect(Date.now() - t0).toBeLessThan(SHORT)
    expect(readStopped(d)).toBeNull()
  })

  it('goes on once the start is over, as with no start at all', async () => {
    const d = tempDir()
    ensureServeState(d)
    markStarting(d)
    const stopping = stopNow(d)
    clearStarting(d)
    expect(await stopping).toMatchObject({ v: 1, stop: { ok: true, wasRunning: false } })
  })

  it('stops what has held the folder past a grace, rather than wait out a start that took it and hung (#1903: before it listened)', async () => {
    const d = tempDir()
    ensureServeState(d)
    markStarting(d)
    const holder = sleeper()
    writeFileSync(join(d, 'host.lock'), JSON.stringify({ pid: holder, started: processStartTime(holder), at: Date.now(), by: 'app' }))
    fakeClock()
    const t0 = Date.now()
    const stopping = stopNow(d, { budgetMs: 60_000 })
    pastTheGrace()
    // Not the whole budget's wait for the start, stopping nothing
    expect((await stopping).stop).not.toHaveProperty('starting')
    expect(Date.now() - t0).toBeLessThan(LOCK_GRACE_MS + 10_000)
  }, 40_000 * SLOW)

  // A host started in another Windows logon: the process lives, but Windows will not say when it was created, so `isWriter` answers null
  it('counts a live host whose creation time is unreadable as having taken the folder, so a start that hung is stopped after the grace and not at the end of the budget', async () => {
    const d = tempDir()
    ensureServeState(d)
    markStarting(d)
    const holder = sleeper()
    // Written about 2 s before the process was created: where creation times can be read, the real `isWriter` answers false (this
    // pid is a stranger's, not the writer of that record), so a start that cannot see the writer waits out its whole budget
    writeFileSync(join(d, 'host.lock'), JSON.stringify({ pid: holder, started: null, at: Date.now() - 2000, by: 'app' }))
    fakeClock()
    const t0 = Date.now()
    const stopping = stopNow(d, { budgetMs: 60_000, writer: (h) => ((h as { pid: number }).pid === holder ? null : true) })
    pastTheGrace()
    expect((await stopping).stop).not.toHaveProperty('starting')
    expect(Date.now() - t0).toBeLessThan(LOCK_GRACE_MS + 10_000)
  }, 40_000 * SLOW)

  it('does not count it past the time a start takes: a stranger with the number of a dead host is not the host', async () => {
    const d = tempDir()
    ensureServeState(d)
    markStarting(d)
    const holder = sleeper()
    writeFileSync(join(d, 'host.lock'), JSON.stringify({ pid: holder, started: null, at: Date.now() - 10 * 60_000, by: 'app' }))
    expect(await stopNow(d, { budgetMs: SHORT, writer: () => null })).toMatchObject({ stop: { starting: true } })
  })

  it('ends a start whose launcher serve.pid names when the wait has used its share, the launcher and the host it started', async () => {
    const d = tempDir()
    ensureServeState(d)
    const launcher = sleeper()
    const host = sleeper()
    writeFileSync(join(d, SERVE_PID_FILE), `${JSON.stringify({ pid: launcher, hostPid: host, port: 1 })}\n`)
    markStarting(d, launcher)
    expect(await stopNow(d, { budgetMs: SHORT })).toMatchObject({ v: 1, stop: { ok: true, wasRunning: true, how: 'ended' } })
    expect(isAlive(launcher) || isAlive(host)).toBe(false)
    expect(readStopped(d)).toMatchObject({ by: 'stop' })
  })

  it('takes no account of a record older than any start takes (one that hung)', () => {
    const d = tempDir()
    markStarting(d)
    const at = readStarting(d)[0].at as number
    expect(startingNow(d, new Map(), { now: at + STARTING_MAX_MS })).toBe(true)
    expect(startingNow(d, new Map(), { now: at + STARTING_MAX_MS + 1 })).toBe(false)
  })

  it('keeps each writer’s start: two at once, and one ending leaves the other', () => {
    const d = tempDir()
    const other = sleeper()
    markStarting(d)
    markStarting(d, other)
    clearStarting(d, other)
    // Before: one record for the folder, which the second start took over and the first could not find again
    expect(liveStarts(d).map((r: { pid: number }) => r.pid)).toEqual([process.pid])
  })

  it('leaves no record of --detach behind once it has answered, also when it gave up while its launcher still runs', async () => {
    const d = tempDir()
    const launcher = sleeper()
    const lines: string[] = []
    const code = await runDetach({
      env: { CC_DATA_DIR: d },
      home: d,
      entry: SOURCE_HOST,
      version: '1.0.0',
      cliPath: null,
      platform: 'linux',
      how: 'setsid',
      start: async () => ({ ok: true, pid: launcher, exited: new Promise(() => {}) }),
      timeoutMs: 0,
      look: async () => ({ hostRunning: false }),
      write: (l: string) => void lines.push(l),
    })
    expect(code).toBe(1)
    // The launcher's own record covers it from here (it writes one before it starts the host)
    expect(readStarting(d)).toEqual([])
  })

  /** A stand-in host for the launcher: `steps` is its code after it read its key line */
  const standIn = (steps: string) => {
    const fake = join(tempDir(), 'host.mjs')
    writeFileSync(join(fake, '..', 'bundle-info.json'), JSON.stringify({ protocolVersion: PROTOCOL_VERSION }))
    writeFileSync(fake, `import { existsSync } from 'node:fs'\nconst wait = async (f) => { while (!existsSync(f)) await new Promise((r) => setTimeout(r, 20)) }\nprocess.stdin.once('data', async () => {\n${steps}\n})\n`)
    return fake
  }
  const launch = async (d: string, entry: string) => runServe({ env: { CC_DATA_DIR: d }, home: d, entry, version: '1.0.0', cliPath: null, port: await freePort() })

  it('the launcher names its own start until its host is ready, and leaves no record once it is', async () => {
    const d = tempDir()
    const go = join(d, 'go')
    const end = join(d, 'end')
    const fake = standIn(
      `  await wait(${JSON.stringify(go)})\n  const port = Number(process.argv[process.argv.indexOf('--port') + 1])\n  console.log(JSON.stringify({ ready: true, port, token: 'x' }))\n  await wait(${JSON.stringify(end)})\n  process.exit(0)`,
    )
    const running = launch(d, fake)
    // Starting: the launcher's record names it (a WSL launcher's is written where a --stop in WSL reads it)
    await eventually(() => readStarting(d).some((r: { pid: number }) => r.pid === process.pid), 30_000)
    writeFileSync(go, '')
    // Ready: its record is gone while the host still runs
    await eventually(() => readServeState(d)?.port != null && readStarting(d).length === 0, 30_000)
    writeFileSync(end, '')
    expect(await running).toBe(0)
  }, 60_000 * SLOW)

  it('the launcher leaves no record when its host exits before it was ready', async () => {
    const d = tempDir()
    expect(await launch(d, standIn('  process.exit(2)'))).not.toBe(0)
    expect(readStarting(d)).toEqual([])
  }, 60_000 * SLOW)

  it('takes no account of a record whose process has ended (a --detach the ssh took down), and it hides no live start', async () => {
    const d = tempDir()
    ensureServeState(d)
    const gone = spawn(process.execPath, ['-e', ''])
    await new Promise((r) => gone.once('exit', r))
    markStarting(d)
    markStarting(d, gone.pid)
    // Before: one record for the folder, which the dead writer's took over, so the live start read as none
    expect(liveStarts(d).map((r: { pid: number }) => r.pid)).toEqual([process.pid])
    clearStarting(d)
    expect(startingNow(d)).toBe(false)
    expect(await stopNow(d)).toMatchObject({ v: 1, stop: { ok: true, wasRunning: false } })
  })
})

describe('a host that works on its store before it answers (#2334)', () => {
  const sleepers: ChildProcess[] = []
  const sleeper = () => {
    const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' })
    sleepers.push(c)
    return c.pid!
  }
  afterEach(() => {
    for (const c of sleepers.splice(0)) c.kill()
  })
  // The record as a host writes it (tooling/fixtures/host-lock-store-work.json), which the host's and the shell's tests read too
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/host-lock-store-work.json', import.meta.url), 'utf8')) as { record: string }
  const said = JSON.parse(fixture.record) as { pid: number; at: number; store: StoreWork }
  const work = said.store
  /** host.lock as a host started by `serve` writes it, naming `pid`, with `store` while it works on its store */
  const holdWith = (d: string, pid: number, store: StoreWork | { doing: string } | null, at = Date.now()) =>
    writeFileSync(join(d, 'host.lock'), JSON.stringify({ pid, started: processStartTime(pid), at, by: 'serve', ...(store ? { store } : {}) }))
  /** `isWriter` as it answers for a record this test wrote: the process it names is the writer while it lives */
  const writer = (h: unknown) => isAlive((h as { pid: number }).pid)

  it('is read from host.lock while the process it names lives, and not after, nor in a shape it does not know', () => {
    const d = tempDir()
    const pid = sleeper()
    // The host's own bytes, naming a live process
    writeFileSync(join(d, 'host.lock'), fixture.record.replace(`"pid":${said.pid},`, `"pid":${pid},`))
    expect(storeWork(d, new Map(), writer)).toEqual(work)
    holdWith(d, pid, { ...work, doing: 'index' })
    expect(storeWork(d, new Map(), writer)).toBeNull()
    holdWith(d, pid, null)
    expect(storeWork(d, new Map(), writer)).toBeNull()
    holdWith(d, pid, work)
    expect(storeWork(d, new Map(), () => false)).toBeNull()
  })

  it('says it in the words every surface uses for it', () => {
    for (const doing of ['copy', 'update'] as const) expect(storeWorkText({ ...work, doing })).toBe(storeWorkWords({ doing }))
  })

  /*
   * A person's stop leaves `store` in host.lock (the host is ended in its work). Before: a writer Windows could not identify
   * was believed for as long as its pid lived, so a stranger that got the pid kept `--detach` answering `starting` for a host
   * ended minutes before, a hub polling, and the window on "Copying…" for good
   */
  it('takes a record naming a live process it cannot identify for its writer only while the record is young, as every host.lock reader does', () => {
    const d = tempDir()
    const pid = sleeper()
    const unidentified = () => null
    holdWith(d, pid, work, Date.now() - 3 * 60_000)
    expect(storeWork(d, new Map(), unidentified)).toBeNull()
    expect(isLockWriter(lockHolder(d), new Map(), unidentified)).toBe(false)
    holdWith(d, pid, work)
    expect(storeWork(d, new Map(), unidentified)).toEqual(work)
    expect(isLockWriter(lockHolder(d), new Map(), unidentified)).toBe(true)
  })

  it('takes a record a host ended in its work left for no work, once its pid is another process’s', async () => {
    const d = tempDir()
    const stranger = sleeper()
    // Written three minutes before the process that now has its pid was created
    writeFileSync(join(d, 'host.lock'), JSON.stringify({ pid: stranger, started: process.platform === 'win32' ? null : 'Mon Jan  5 10:00:00 2026', at: Date.now() - 3 * 60_000, by: 'serve', store: work }))
    expect(storeWork(d)).toBeNull()
    expect(lockHolderIsAlive(d)).toBe(false)
    const started: unknown[] = []
    await runDetach({
      env: { CC_DATA_DIR: d },
      home: d,
      entry: SOURCE_HOST,
      version: '1.0.0',
      cliPath: null,
      platform: 'linux',
      how: 'setsid',
      start: async (o: unknown) => (started.push(o), { ok: false, blocked: false, message: 'stand-in' }),
      look: async () => ({ hostRunning: false }),
      write: () => {},
    })
    // Started at once: no wait on the stranger
    expect(started).toHaveLength(1)
  }, 60_000 * SLOW)

  // Each look at the folder used to identify host.lock's writer anew: on Windows a PowerShell every 250 ms of the wait
  it('--detach identifies host.lock’s writer once for its whole wait, its looks at the folder included', async () => {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    holdWith(d, sleeper(), work)
    let lookups = 0
    const counted = (h: unknown) => ((lookups += 1), writer(h))
    await runDetach({
      env: { CC_DATA_DIR: d },
      home: d,
      entry: SOURCE_HOST,
      version: '1.0.0',
      cliPath: null,
      platform: 'linux',
      how: 'setsid',
      start: async () => ({ ok: false, blocked: false, message: 'no second start' }),
      timeoutMs: 200,
      workCapMs: 1_500,
      writer: counted,
      write: () => {},
    })
    expect(lookups).toBe(1)
  }, 60_000 * SLOW)

  it('--detach waits for it, starts no second host beside it, and says `starting` with what it does once its cap is reached', async () => {
    const d = tempDir()
    holdWith(d, sleeper(), work)
    const started: unknown[] = []
    const lines: string[] = []
    const code = await runDetach({
      env: { CC_DATA_DIR: d },
      home: d,
      entry: SOURCE_HOST,
      version: '1.0.0',
      cliPath: null,
      platform: 'linux',
      how: 'setsid',
      start: async (o: unknown) => (started.push(o), { ok: true, pid: process.pid, exited: new Promise(() => {}) }),
      timeoutMs: 200,
      workCapMs: 1_000,
      look: async () => ({ hostRunning: false }),
      write: (l: string) => void lines.push(l),
    })
    expect(code).toBe(1)
    // Before: a 200 ms wait, then a second launcher started on a folder the first host holds
    expect(started).toEqual([])
    expect(JSON.parse(lines.join(''))).toMatchObject({ v: 1, detach: { ok: false, reason: 'starting', work } })
  })

  it('--detach answers as soon as the host answers once its work is done', async () => {
    const d = tempDir()
    const pid = sleeper()
    holdWith(d, pid, work)
    let asked = 0
    const lines: string[] = []
    const code = await runDetach({
      env: { CC_DATA_DIR: d },
      home: d,
      entry: SOURCE_HOST,
      version: '1.0.0',
      cliPath: null,
      platform: 'linux',
      how: 'setsid',
      start: async () => ({ ok: false, blocked: false, message: 'no second start' }),
      timeoutMs: 2_000,
      // The host works for about 3 s (looks are 250 ms apart), past the 2 s wait, then is done and answers two looks later
      look: async () => {
        asked += 1
        if (asked === 12) holdWith(d, pid, null)
        return asked >= 14 ? { hostRunning: true, port: 1, protocolVersion: 1, version: '1.0.0', dataDir: d } : { hostRunning: false }
      },
      write: (l: string) => void lines.push(l),
    })
    expect(code).toBe(0)
    expect(JSON.parse(lines.join(''))).toMatchObject({ hostRunning: true, detach: { ok: true, already: true } })
  })

  it('the connection line says it while no host answers', async () => {
    const d = tempDir()
    // A port nothing listens on: the default one may be another serve's
    ensureServeState(d)
    recordServePort(d, await freePort())
    const state = readServeState(d)!
    holdWith(d, process.pid, work)
    const line = await describeServe({ env: { CC_DATA_DIR: d }, dataDir: d, state, entry: SOURCE_HOST, version: '1.0.0' })
    expect(line).toMatchObject({ hostRunning: false, starting: work })
    expect(JSON.parse(connectionLine(line))).toMatchObject({ starting: work })
  })

  it('a hub’s stop waits for it past the grace a start that hung gets, and stops it once it listens; a person’s stop ends it and says so', async () => {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    markStarting(d)
    const pid = sleeper()
    holdWith(d, pid, work)
    const stop = async (env: Record<string, string>) => {
      const lines: string[] = []
      await runStop({ env: { CC_DATA_DIR: d, ...env }, home: d, entry: SOURCE_HOST, writer, write: (l: string) => void lines.push(l) })
      return JSON.parse(lines.join('')) as { stop: Record<string, unknown> }
    }
    let ended = false
    fakeClock()
    // Each look of the wait asks whether the start's process lives; the stop says when it waits for the work
    const looks = vi.spyOn(process, 'kill')
    const said = vi.spyOn(process.stderr, 'write')
    const looked = () => looks.mock.calls.filter(([p, s]) => p === pid && s === 0).length
    const hubStop = stop({ CENTRALU_STOP_BY: 'hub', CENTRALU_STOP_FOR: 'update' }).then((r) => ((ended = true), r))
    try {
      // The grace runs from the stop's first look at the folder held
      await vi.waitFor(() => expect(looked()).toBeGreaterThan(0), { timeout: 10_000 * SLOW })
      pastTheGrace()
      // Past the grace the stop waits for the work, not for the start that hung: it says so, then looks again and again
      await vi.waitFor(() => expect(said.mock.calls.some(([t]) => String(t).includes('waiting for it to finish before it is stopped'))).toBe(true), { timeout: 10_000 * SLOW })
      // Past the 30 s a host has to listen once its work is done (serve-handover.mjs WORK_TO_LISTEN_MS): a stop that left
      // the wait on the work early would end the host now
      vi.setSystemTime(Date.now() + 35_000)
      const before = looked()
      await vi.waitFor(() => expect(looked()).toBeGreaterThan(before + 2), { timeout: 10_000 * SLOW })
      // No signal yet, read off the stop's own calls: the host dies a moment after one, so a stop that sent it may
      // still find the host alive here
      expect(looks.mock.calls.filter(([, s]) => s !== 0)).toEqual([])
    } finally {
      looks.mockRestore()
      said.mockRestore()
    }
    expect(ended).toBe(false)
    expect(isAlive(pid)).toBe(true)
    // Its work done, it is stopped as any host that does not answer is (this stand-in never listens), once the time a host
    // has to listen after its work has passed: the clock only ever moves on, so the records written on it stay in its past
    clearStarting(d)
    holdWith(d, pid, null)
    while (!ended) {
      await new Promise((r) => setTimeout(r, 200))
      vi.setSystemTime(Date.now() + 5_000)
    }
    vi.useRealTimers()
    expect((await hubStop).stop).toMatchObject({ ok: true, wasRunning: true })

    const other = tempDir()
    ensureServeState(other)
    recordServePort(other, await freePort())
    const second = sleeper()
    holdWith(other, second, { ...work, doing: 'update' })
    const lines: string[] = []
    await runStop({ env: { CC_DATA_DIR: other }, home: other, entry: SOURCE_HOST, writer, write: (l: string) => void lines.push(l) })
    expect(JSON.parse(lines.join('')).stop).toMatchObject({ ok: true, message: expect.stringContaining('it was updating its data for the new version, which its next start does again') })
  }, 120_000 * SLOW)
})


describe('centralu serve --detach and --stop, end to end (the host as it ships, a temporary data folder)', () => {
  /*
   * The host as a release ships it (#2144): `--detach` gives the host it starts 30 s to answer, a bound for that build.
   * Run from source, the host first loads every module through the TypeScript loader, which under a full suite's load can
   * take most of that before the host says a word (measured on one Windows machine beside 24 busy processes, 2026-11-09:
   * 24 s to the source host's first line, the bound missed in 6 of 8 runs; the bundle under the same load answered in 22 s)
   */
  let shipped: { entry: string; dir: string } | null = null
  beforeAll(async () => {
    shipped = await shippedHost()
  }, 120_000 * SLOW)
  afterAll(async () => {
    if (shipped) await removeShippedHost(shipped.dir)
  })
  const entry = () => ({ CENTRALU_HOST_ENTRY: shipped!.entry })
  const cli = (d: string, args: string[], extra: NodeJS.ProcessEnv = {}) => serveCli(d, args, { ...entry(), ...extra })
  const connection = (d: string) => serveConnection(d, entry())

  // What a test has seen end is not signalled afterwards: its number may be someone else's by then (#1308)
  let own = ownProcesses()
  const alive = (pid: number) => own.alive(pid)
  beforeEach(() => {
    own = ownProcesses()
  })
  /** Ends what a failed test left running: only the processes this data folder's files name, which this test started and has not seen end */
  function cleanup(d: string) {
    for (const file of [SERVE_PID_FILE, 'host.lock']) {
      try {
        own.end([(JSON.parse(readFileSync(join(d, file), 'utf8')) as { pid: number }).pid])
      } catch {
        // not there
      }
    }
  }

  it(
    'starts the host in the background and returns once it answers, then stops it in order on request',
    async () => {
      const d = tempDir()
      try {
        ensureServeState(d)
        const port = await freePort()
        const started = await cli(d, ['--detach', '--port', String(port)])
        expect(started.code).toBe(0)
        expect(started.line).toMatchObject({ v: 1, port, hostRunning: true, detach: { ok: true, how: HOW, already: false } })
        const pids = JSON.parse(readFileSync(join(d, SERVE_PID_FILE), 'utf8')) as { pid: number; hostPid: number }
        expect(alive(pids.pid) && alive(pids.hostPid)).toBe(true)

        // A second --detach finds it and starts nothing
        const again = await cli(d, ['--detach'])
        expect(again.line).toMatchObject({ hostRunning: true, detach: { ok: true, already: true } })

        const stopped = await cli(d, ['--stop'])
        expect(stopped.line).toEqual({ v: 1, stop: { ok: true, wasRunning: true, how: 'asked' } })
        const log = readFileSync(join(d, 'host.log'), 'utf8')
        expect(log).toContain('[agent-host] asked to stop (centralu serve --stop)')
        expect(log).toContain('[agent-host] shutting down')
        expect(alive(pids.hostPid)).toBe(false)
        expect(existsSync(join(d, SERVE_PID_FILE))).toBe(false)
        expect((await connection(d)).hostRunning).toBe(false)
        // serve.log has the launcher's start, and not the token
        const serveLog = readFileSync(join(d, 'serve.log'), 'utf8')
        // How it was started, and on Windows why not in the sign-in (#1223)
        expect(serveLog).toMatch(
          {
            setsid: /started in the background through setsid \(pid \d+/,
            wsl: /started in the background through a WMI-created wsl\.exe \(pid \d+/,
            wmi: /started in the background through WMI: the sign-in task is turned off \(CENTRALU_SIGNIN_TASK=off\) \(pid \d+/,
          }[HOW],
        )
        expect(serveLog).not.toContain(String(started.line.token))

        expect((await cli(d, ['--stop'])).line).toMatchObject({ v: 1, stop: { ok: true, wasRunning: false } })
      } finally {
        cleanup(d)
      }
    },
    120_000 * SLOW,
  )

  /*
   * #1143: the person's stop is remembered, so a linked hub does not start the host again by itself; the hub's own stop
   * (an update) is not the person's, and the next host to start here, whoever starts it, takes the mark away
   */
  it(
    'remembers the person’s --stop for --connection, not the hub’s, and the next start takes it away',
    async () => {
      const d = tempDir()
      try {
        ensureServeState(d)
        const port = await freePort()
        expect((await cli(d, ['--detach', '--port', String(port)])).line).toMatchObject({ hostRunning: true })
        expect((await cli(d, ['--stop'], { CENTRALU_STOP_BY: 'hub' })).line.stop).toMatchObject({ ok: true, wasRunning: true })
        expect(await connection(d)).not.toHaveProperty('stopped')
        expect((await cli(d, ['--detach'])).line).toMatchObject({ hostRunning: true })
        expect((await cli(d, ['--stop'])).line.stop).toMatchObject({ ok: true, wasRunning: true })
        const line = await connection(d)
        expect(line).toMatchObject({ hostRunning: false, stopped: { by: 'stop', at: expect.any(Number) } })
        // Started again (here --detach, as a hub does at the person's Start): the host removes the mark
        const again = await cli(d, ['--detach'])
        expect(again.line).toMatchObject({ hostRunning: true })
        expect(again.line).not.toHaveProperty('stopped')
        expect(existsSync(join(d, SERVE_STOPPED_FILE))).toBe(false)
        // The window's "Quit completely" (#1466): the mark says the person quit Centralu there, which the hub words that way
        expect((await cli(d, ['--stop'], { CENTRALU_STOP_BY: 'quit' })).line.stop).toMatchObject({ ok: true, wasRunning: true })
        expect(await connection(d)).toMatchObject({ hostRunning: false, stopped: { by: 'quit', at: expect.any(Number) } })
        expect((await cli(d, ['--stop'], { CENTRALU_STOP_BY: 'hub' })).line.stop).toMatchObject({ ok: true })
      } finally {
        cleanup(d)
      }
    },
    180_000 * SLOW,
  )

  /*
   * #2150: a --stop given while --detach was starting the host found nothing running (the host had not taken the folder
   * yet), said so, wrote the person's stopped mark, and the host came up after it anyway. The host here waits at a gate in
   * the data folder before it loads, so --stop is given while the start is surely in progress, and the gate opens only
   * once --stop has answered or said it waits: the order is fixed by those events, not by how fast the machine is.
   */
  it(
    'a --stop given while --detach starts the host waits for that start and stops the host, instead of answering that nothing runs',
    async () => {
      const d = tempDir()
      try {
        ensureServeState(d)
        const port = await freePort()
        // The shipped host behind a gate: `--db <data>/store.db` names the folder, where the test opens it
        const gated = join(shipped!.dir, 'gated-main.mjs')
        writeFileSync(
          gated,
          [
            "import { existsSync } from 'node:fs'",
            "import { dirname, join } from 'node:path'",
            "const gate = join(dirname(process.argv[process.argv.indexOf('--db') + 1]), 'test-gate')",
            'while (!existsSync(gate)) await new Promise((r) => setTimeout(r, 50))',
            "await import('./main.mjs')",
            '',
          ].join('\n'),
        )
        const detach = cli(d, ['--detach', '--port', String(port)], { CENTRALU_HOST_ENTRY: gated })
        // The launcher has started its host, which waits at the gate: nothing holds the folder or answers yet
        await eventually(() => existsSync(join(d, SERVE_PID_FILE)), 60_000)
        expect((await connection(d)).hostRunning).toBe(false)
        // The launcher names its own start, beside --detach's
        const launcherPid = (JSON.parse(readFileSync(join(d, SERVE_PID_FILE), 'utf8')) as { pid: number }).pid
        expect(readStarting(d).map((r: { pid: number }) => r.pid)).toContain(launcherPid)

        const stop = spawn(process.execPath, [CLI, 'serve', '--stop'], { cwd: ROOT, env: { ...cliEnv(d), ...entry() }, stdio: ['ignore', 'pipe', 'pipe'] })
        started.push(stop)
        let out = ''
        let err = ''
        stop.stdout.on('data', (b) => (out += String(b)))
        const ended = new Promise<number | null>((r) => stop.once('close', r))
        let answered = false
        void ended.then(() => (answered = true))
        await new Promise<void>((r) => {
          stop.stderr.on('data', (b) => {
            err += String(b)
            if (/waiting for it, to stop it/.test(err)) r()
          })
          void ended.then(() => r())
        })
        // Before the fix --stop had already answered here, before any host ran
        const answeredBeforeTheHost = answered
        writeFileSync(join(d, 'test-gate'), '')

        const startedLine = (await detach).line
        expect(startedLine).toMatchObject({ hostRunning: true, detach: { ok: true, already: false } })
        expect(await ended).toBe(0)
        expect(answeredBeforeTheHost).toBe(false)
        expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual({ v: 1, stop: { ok: true, wasRunning: true, how: 'asked' } })
        // The stop and the folder agree: no host, and the person's stop noted
        expect((await connection(d))).toMatchObject({ hostRunning: false, stopped: { by: 'stop' } })
        expect(readStarting(d)).toEqual([])
      } finally {
        cleanup(d)
      }
    },
    180_000 * SLOW,
  )

  // The process group is POSIX's. Windows has no group to kill at once; its counterpart is the first test above, where the
  // host started through WMI belongs to no session at all
  it.skipIf(!POSIX)(
    'outlives the process group of the session that started it',
    async () => {
      const d = tempDir()
      try {
        ensureServeState(d)
        const port = await freePort()
        // A shell standing in for the ssh session: it runs --detach, then stays, as a session would
        const session = spawn('/bin/sh', ['-c', `"${process.execPath}" "${CLI}" serve --detach --port ${port}; sleep 60`], {
          cwd: ROOT,
          env: { ...cliEnv(d), ...entry() },
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: true,
        })
        started.push(session)
        let out = ''
        session.stdout!.on('data', (b) => (out += String(b)))
        const deadline = Date.now() + 60_000
        while (!out.includes('"hostRunning":true') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100))
        expect(out).toContain('"detach":{"ok":true')
        /*
         * What lets the launcher and the host outlive the session is being outside its process group (#845). The test
         * used to kill the group, wait a fixed second and find the host answering, which a loaded machine could do
         * before a kill that reached the host had landed. The groups are read first, so no wait decides it.
         */
        const { pid, hostPid } = JSON.parse(readFileSync(join(d, SERVE_PID_FILE), 'utf8')) as { pid: number; hostPid: number }
        const groups = [pid, hostPid].map((p) => Number(spawnSync('ps', ['-o', 'pgid=', '-p', String(p)], { encoding: 'utf8' }).stdout.trim()))
        expect(groups.every((g) => g > 0)).toBe(true)
        expect(groups).not.toContain(session.pid)
        // The session ends the way sshd can end one: every process in its group, at once
        const ended = new Promise((r) => session.once('exit', r))
        process.kill(-session.pid!, 'SIGKILL')
        await ended
        expect(alive(pid) && alive(hostPid)).toBe(true)
        expect((await connection(d)).hostRunning).toBe(true)
        expect((await cli(d, ['--stop'])).line.stop).toMatchObject({ ok: true, how: 'asked' })
      } finally {
        cleanup(d)
      }
    },
    120_000 * SLOW,
  )
})

/*
 * `serve --connection`, `serve` and `serve --stop` ask the host on the recorded port with the token (#838). Another
 * account on the linked machine can hold that port while the host is down: the token goes out only after the host
 * proves it holds it, and `proof` in the line comes from the installed build, not from whatever answers.
 */
describe('asking the host on the port without handing the token to anyone else (#838)', () => {
  const TOKEN = 'serve-token-'.padEnd(43, 'x')
  // `ws` is the host's dependency, not the root's: taken from there
  type Peer = { on(e: 'message', f: (d: unknown) => void): void; send(s: string): void }
  type Wss = { on(e: 'connection', f: (ws: Peer) => void): void; once(e: 'listening', f: () => void): void; once(e: 'error', f: (err: Error) => void): void; address(): unknown; close(f: () => void): void }
  const { WebSocketServer } = createRequire(join(ROOT, 'packages/agent-host/package.json'))('ws') as { WebSocketServer: new (o: { port: number; host: string }) => Wss }
  async function squatter(port = 0) {
    const wss = new WebSocketServer({ port, host: '127.0.0.1' })
    await new Promise<void>((r, reject) => {
      wss.once('listening', () => r())
      wss.once('error', reject)
    })
    const got: string[] = []
    // It answers a prove with a guess, and a hello as a host would
    wss.on('connection', (ws) => ws.on('message', (d) => {
      got.push(String(d))
      const f = JSON.parse(String(d)) as { kind: string; nonce?: string }
      ws.send(JSON.stringify(f.kind === 'prove' ? { kind: 'proof', nonce: f.nonce, mac: 'A'.repeat(43) } : { kind: 'hello_ok', protocolVersion: PROTOCOL_VERSION, resyncRequired: false, currentSeq: 0 }))
    }))
    return { port: (wss.address() as { port: number }).port, got, close: () => new Promise<void>((r) => wss.close(() => r())) }
  }

  it('a program on the port gets a nonce, never the token, from the probe and from --stop', async () => {
    const s = await squatter()
    try {
      const probe = await probeHost({ port: s.port, token: TOKEN, protocolVersion: PROTOCOL_VERSION })
      expect(probe).toEqual({ running: false, unproven: true })
      expect(await askHostToStop({ port: s.port, token: TOKEN, protocolVersion: PROTOCOL_VERSION })).toMatchObject({ ok: false })
      expect(s.got.join('\n')).not.toContain(TOKEN)
      expect(s.got.map((g) => JSON.parse(g).kind)).toEqual(['prove', 'prove'])
      // Not this folder's host: no live lock holder
      expect(heldHere(probe, tempDir())).toBe(false)
    } finally {
      await s.close()
    }
  })

  /*
   * A hub's ssh forwards 127.0.0.1:DEFAULT_SERVE_PORT to a linked machine's serve host, so on a hub a stranger answers
   * on the default port. A folder with no recorded port is probed there; its answer is not this folder's, even while
   * a live process holds the folder's lock (the Centralu app, a keeper, another serve).
   */
  it('a program on the default port is not this folder’s serve: a folder with no recorded port that another host owns says so', async () => {
    // The default port may be held already (on a hub it is ssh): that is such a stranger too
    const s = await squatter(DEFAULT_SERVE_PORT).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'EADDRINUSE') return null
      throw e
    })
    const d = tempDir()
    // This test process stands in for the Centralu app that owns the folder
    const held = acquireInstanceLock(join(d, 'store.db'))
    expect(held.ok).toBe(true)
    try {
      expect(readServeState(d)).toBeNull()
      const run = serve(d, ['--port', String(await freePort())])
      expect(await run.exited).toBe(1)
      expect(run.out.stderr).not.toContain('is already running')
      expect(run.out.stderr).toContain(`belongs to another Centralu host (pid ${process.pid})`)
      // --connection and --stop read the same probe: nothing of this folder's runs
      expect((await cli(d, ['--connection'])).line).toMatchObject({ hostRunning: false, port: DEFAULT_SERVE_PORT })
      expect((await cli(d, ['--stop'])).line.stop).toMatchObject({ ok: true, wasRunning: false })
      if (s) expect(s.got.map((g) => JSON.parse(g).kind)).not.toContain('hello')
    } finally {
      if (held.ok) held.release()
      await s?.close()
    }
  }, 90_000 * SLOW)

  /*
   * #1722: serve.json names the port, a stranger answers there (a hub's ssh forward to a linked machine's serve) and
   * another process holds the folder's lock. The lock holder is a separate child process, as the app's host is: a
   * launcher that signals it must not take the test down with it (#1721 review).
   */
  function lockHolderProcess(dir: string, by?: 'app' | 'keeper' | 'serve') {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' })
    started.push(child)
    const pid = child.pid!
    const exited = new Promise<void>((r) => child.once('exit', () => r()))
    writeFileSync(join(dir, 'host.lock'), JSON.stringify({ pid, started: processStartTime(pid), at: Date.now(), ...(by ? { by } : {}) }))
    return { pid, exited, alive: () => child.exitCode === null && child.signalCode === null }
  }

  it.each([['app'], ['keeper'], [undefined]] as const)(
    'a program on the recorded port is not this folder’s serve while another host holds the lock (started by %s): --stop names it and leaves it',
    async (by) => {
      const s = await squatter()
      const d = tempDir()
      const holder = lockHolderProcess(d, by)
      try {
        ensureServeState(d)
        recordServePort(d, s.port)
        const stopped = (await cli(d, ['--stop'])).line.stop
        expect(stopped).toMatchObject({ ok: true, wasRunning: false, heldByOther: true })
        expect(stopped.message).toContain(`belongs to another Centralu host (pid ${holder.pid})`)
        expect(holder.alive()).toBe(true)
        expect(s.got.map((g) => JSON.parse(g).kind)).not.toContain('hello')
        // The same answer for the other two commands that read the probe
        expect(await connection(d)).toMatchObject({ hostRunning: false, port: s.port })
      } finally {
        await s.close()
      }
    },
    90_000 * SLOW,
  )

  /*
   * The guard inside stopServedHost, past the probe: the host answers with this folder's key, so the folder counts as held
   * here, but the lock says the app's or the keeper's host holds it. Asking it to stop is the most that may happen; no
   * signal, however long it stays up (#1722 review).
   */
  it.skipIf(!POSIX).each([['app'], ['keeper']] as const)('a host that proves the key but is held by the %s is asked to stop and never signalled', async (by) => {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    const holder = lockHolderProcess(d, by)
    const server = new HostServer({ rights: METHOD_RIGHTS, port: readServeState(d).port!, ...serveHostCredentials(d), onRpc: async () => ({}), build: { commit: 'c', protocolVersion: PROTOCOL_VERSION, version: '1.0.0' } })
    await server.listen()
    const signals: Array<[number, string]> = []
    try {
      const stopped = await stopServedHost({ dataDir: d, entry: SOURCE_HOST, platform: 'linux', timeoutMs: 300, graceMs: 300, kill: (pid: number, sig: string) => void signals.push([pid, sig]) })
      expect(signals).toEqual([])
      expect(holder.alive()).toBe(true)
      expect(stopped).toMatchObject({ ok: false, wasRunning: true })
      expect(stopped.message).toContain(`pid ${holder.pid}`)
    } finally {
      await server.close()
    }
  }, 30_000 * SLOW)

  /*
   * A record whose writer cannot be identified (its creation unreadable, as another logon's process on Windows, and no
   * start time recorded) names any process that got a dead host's pid, however young the record: waited on, never signalled
   */
  it('a stop never signals a process host.lock names that it cannot identify as its writer, however young the record', async () => {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    const stranger = lockHolderProcess(d, 'serve')
    writeFileSync(join(d, 'host.lock'), JSON.stringify({ pid: stranger.pid, started: null, at: Date.now(), by: 'serve' }))
    const signals: Array<[number, string]> = []
    const stopped = await stopServedHost({ dataDir: d, entry: SOURCE_HOST, timeoutMs: 300, graceMs: 300, kill: (pid: number, sig: string) => void signals.push([pid, sig]), createdAt: () => null })
    expect(signals).toEqual([])
    expect(stopped).toMatchObject({ ok: true, wasRunning: false })
    expect(stopped.message).toContain('centralu serve is not running')
    expect(stranger.alive()).toBe(true)
  }, 30_000 * SLOW)

  /*
   * What stays stoppable (#838): a host that cannot prove the key (still on the key it had before --rotate-token) which
   * serve started, as its lock says.
   */
  it('a host that cannot prove the key is stopped by signal when its lock says serve started it', async () => {
    const s = await squatter()
    const d = tempDir()
    const holder = lockHolderProcess(d, 'serve')
    try {
      ensureServeState(d)
      recordServePort(d, s.port)
      const stopped = await cli(d, ['--stop'])
      expect(stopped.line.stop).toMatchObject({ ok: true, wasRunning: true, how: POSIX ? 'signal' : 'ended' })
      await holder.exited
      expect(holder.alive()).toBe(false)
    } finally {
      await s.close()
    }
  }, 90_000 * SLOW)

  /*
   * #1903: a host that took the folder's lock and then hung before it listened. Nothing answers on the port, so the
   * probe alone said "not running" and signalled nothing; the version started next then failed on the lock this one
   * keeps. The lock names it and says serve started it, so it is stopped by that pid.
   */
  it('a host that holds the lock but never listened is stopped by the pid its lock names', async () => {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    const holder = lockHolderProcess(d, 'serve')
    const stopped = await cli(d, ['--stop'])
    expect(stopped.line.stop).toMatchObject({ ok: true, wasRunning: true, how: POSIX ? 'signal' : 'ended' })
    await holder.exited
    expect(holder.alive()).toBe(false)
  }, 90_000 * SLOW)

  /*
   * #1906 review: a host that listens but whose event loop is stalled answers no probe within 2 s either. It is running,
   * with turns and terminals, so it is not ended without its shutdown: only a port where nothing listens counts. And the
   * hand-over's stop (`ifIdle`), which asks again for 30 minutes, never ends a host it could not ask.
   */
  it.each([[false], [true]])('a host that listens but answers nothing in time is not ended (ifIdle %s)', async (ifIdle) => {
    const d = tempDir()
    ensureServeState(d)
    const held: Array<{ destroy(): void }> = []
    // Takes each connection and never answers it, as a host whose event loop is blocked
    const stalled = createServer((socket) => void held.push(socket))
    await new Promise<void>((r) => stalled.listen(0, '127.0.0.1', () => r()))
    try {
      recordServePort(d, (stalled.address() as { port: number }).port)
      const holder = lockHolderProcess(d, 'serve')
      const signals: Array<[number, string]> = []
      const stopped = await stopServedHost({ dataDir: d, entry: SOURCE_HOST, ifIdle, timeoutMs: 300, graceMs: 300, kill: (pid: number, sig: string) => void signals.push([pid, sig]) })
      expect(signals).toEqual([])
      expect(holder.alive()).toBe(true)
      expect(stopped).toMatchObject({ ok: true, wasRunning: false })
    } finally {
      for (const s of held) s.destroy()
      await new Promise<void>((r) => stalled.close(() => r()))
    }
  }, 60_000 * SLOW)

  it('the hand-over’s stop does not end a lock holder that never listened either: it is not idle, it is not answering', async () => {
    const d = tempDir()
    ensureServeState(d)
    recordServePort(d, await freePort())
    const holder = lockHolderProcess(d, 'serve')
    const signals: Array<[number, string]> = []
    const stopped = await stopServedHost({ dataDir: d, entry: SOURCE_HOST, ifIdle: true, timeoutMs: 300, graceMs: 300, kill: (pid: number, sig: string) => void signals.push([pid, sig]) })
    expect(signals).toEqual([])
    expect(holder.alive()).toBe(true)
    expect(stopped).toMatchObject({ ok: false, wasRunning: true })
  }, 60_000 * SLOW)

  // On Windows no signal reaches the launcher, so the host is ended and the launcher goes with it (#1723)
  it('a real serve that kept its old key through --rotate-token is still stopped, and nothing else is signalled', async () => {
    const d = tempDir()
    const run = serve(d, ['--port', String(await freePort())])
    await run.until(/listening on 127\.0\.0\.1:\d+/)
    const hostPid = (JSON.parse(readFileSync(join(d, 'host.lock'), 'utf8')) as { pid: number }).pid
    // Prints no JSON line: not `cli`
    expect(spawnSync(process.execPath, [CLI, 'serve', '--rotate-token'], { cwd: ROOT, env: cliEnv(d) }).status).toBe(0)
    const stopped = await cli(d, ['--stop'])
    expect(stopped.line.stop).toMatchObject({ ok: true, wasRunning: true, how: POSIX ? 'signal' : 'ended' })
    await run.exited
    expect(() => process.kill(hostPid, 0)).toThrow()
  }, 120_000 * SLOW)

  it('the real host proves it and then gets the hello', async () => {
    const server = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: TOKEN, onRpc: async () => ({}), build: { commit: 'c', protocolVersion: PROTOCOL_VERSION, version: '9.9.9' } })
    const port = await server.listen()
    try {
      expect(await probeHost({ port, token: TOKEN, protocolVersion: PROTOCOL_VERSION })).toEqual({ running: true, protocolVersion: PROTOCOL_VERSION, version: '9.9.9' })
    } finally {
      await server.close()
    }
  })

  /*
   * A refusal for another protocol names the host's in `data` for a program to read (server.ts), and in the sentence
   * for a person. `--stop` read `data` first; the probe behind `--connection` read only the sentence, so a rewording
   * there would have reported no protocol. Both read it the same way now.
   */
  it('reads the host protocol a version_mismatch names in its data, in the probe as in --stop', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((r) => wss.once('listening', () => r()))
    // It proves it holds the token, then refuses the hello for its protocol
    wss.on('connection', (ws) => ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as { kind: string; nonce?: string }
      if (f.kind === 'prove') return ws.send(JSON.stringify({ kind: 'proof', nonce: f.nonce, mac: createHmac('sha256', TOKEN).update(`centralu host proof v1\0${f.nonce}`).digest('base64url') }))
      ws.send(JSON.stringify({ kind: 'res', id: null, ok: false, error: { code: 'version_mismatch', message: 'Update Centralu.', retryable: false, data: { protocolVersion: 7 } } }))
    }))
    const port = (wss.address() as { port: number }).port
    try {
      expect(await probeHost({ port, token: TOKEN, protocolVersion: PROTOCOL_VERSION })).toEqual({ running: true, protocolVersion: 7 })
      expect(await askHostToStop({ port, token: TOKEN, protocolVersion: PROTOCOL_VERSION })).toMatchObject({ ok: false, protocolVersion: 7 })
    } finally {
      await new Promise<void>((r) => wss.close(() => r()))
    }
  })
})

/*
 * A host.lock a dead host left names a pid another process of the same user may have now (#838 review): counted as the
 * folder's host, `--stop` would signal that stranger. Only the process that started when the lock says counts.
 */
describe('the pid host.lock names', () => {
  it('reads it as a host writes it, and nothing else', () => {
    const d = tempDir()
    expect(lockHolderPid(d)).toBeNull()
    const at = (text: string) => {
      writeFileSync(join(d, 'host.lock'), text)
      return lockHolderPid(d)
    }
    expect(at(JSON.stringify({ pid: 4242, started: 'Thu Oct 16 10:00:00 2026' }))).toBe(4242)
    expect(at(JSON.stringify({ pid: 4242 }))).toBe(4242)
    for (const bad of ['0', '{"pid":0}', '{"pid":-3}', '{"pid":"4242"}', '{"pid":4.5}', '"4242"', '4242', '4.0', 'null', 'not a lock', '']) expect(at(bad), bad).toBeNull()
  })

  // So a serve refused on a folder says whose host holds it (#1223): what it says, never what it does not
  it('reads who started that host when the lock says, and nothing it does not know', () => {
    const d = tempDir()
    const at = (v: unknown) => {
      writeFileSync(join(d, 'host.lock'), JSON.stringify(v))
      return lockHolder(d)
    }
    expect(at({ pid: 4242, started: null, by: 'app', at: 1 })).toEqual({ pid: 4242, started: null, at: 1, by: 'app' })
    expect(at({ pid: 4242, started: null, by: 'serve', from: { hub: 'Mac' } })).toEqual({ pid: 4242, started: null, by: 'serve' })
    expect(at({ pid: 4242, started: null, by: 'robot' })).toEqual({ pid: 4242, started: null })
  })
})

/*
 * Windows has no `ps`, and its host records no start time, only `at`: the process that wrote the lock was created by then
 * (#1723). Before, `--stop` after `--rotate-token` found no host held the folder and left it listening.
 */
describe('the folder’s host on a system with no ps', () => {
  const lock = (d: string, v: unknown) => writeFileSync(join(d, 'host.lock'), JSON.stringify(v))
  const at = 1_000_000

  it('is the live process created by the time the lock was written, and not one given its number later', () => {
    const d = tempDir()
    lock(d, { pid: process.pid, started: null, at, by: 'serve' })
    const noPs = () => null
    expect(lockHolderIsAlive(d, noPs, () => at - 5_000)).toBe(true)
    // Within a clock tick of it: the two readings of the clock
    expect(lockHolderIsAlive(d, noPs, () => at + 16)).toBe(true)
    // Created later: the host that wrote the lock died and its number went to another process
    expect(lockHolderIsAlive(d, noPs, () => at + 17)).toBe(false)
    expect(lockHolderIsAlive(d, noPs, () => at + 1_000)).toBe(false)
    expect(lockHolderIsAlive(d, noPs, () => at + 60_000)).toBe(false)
    // A lock written in the future (a clock set back since) proves nothing, whenever the process was created
    for (const future of [Date.now() + 3_600_000, 1e20]) {
      lock(d, { pid: process.pid, started: null, at: future, by: 'serve' })
      expect(lockHolderIsAlive(d, noPs, () => 0)).toBe(false)
    }
    lock(d, { pid: process.pid, started: null, at, by: 'serve' })
    // Cannot be told when it was created, or when the lock was written
    expect(lockHolderIsAlive(d, noPs, () => null)).toBe(false)
    lock(d, { pid: process.pid, started: null, by: 'serve' })
    expect(lockHolderIsAlive(d, noPs, () => 0)).toBe(false)
    // Not alive at all
    lock(d, { pid: 2 ** 22 + 12345, started: null, at, by: 'serve' })
    expect(lockHolderIsAlive(d, noPs, () => at - 5_000)).toBe(false)
  })

  it.skipIf(POSIX)('reads when a process of its own was created, within the lock the host wrote for it', () => {
    const created = processCreatedAt(process.pid)
    expect(created).toBeGreaterThan(0)
    expect(Math.abs(created! - (Date.now() - process.uptime() * 1000))).toBeLessThan(5_000)
    const d = tempDir()
    lock(d, { pid: process.pid, started: null, at: Date.now(), by: 'serve' })
    expect(heldHere({ running: false, unproven: true }, d)).toBe(true)
    // A stale lock naming this live process, written before it was created: not its host, so `--stop` leaves it alone
    lock(d, { pid: process.pid, started: null, at: created! - 1_000, by: 'serve' })
    expect(lockHolderIsAlive(d)).toBe(false)
    expect(heldHere({ running: false, unproven: true }, d)).toBe(false)
  })

  // A CI runner's shell is PowerShell 7: every lock held on Windows read as dead, and `--stop` left a hung host (#1906)
  it.skipIf(POSIX)('reads it when started under PowerShell 7, whose module path Windows PowerShell inherits', () => {
    vi.stubEnv('PSModulePath', pwsh7ModulePath(tempDir()))
    try {
      expect(processCreatedAt(process.pid)).toBeGreaterThan(0)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.skipIf(!POSIX)('knows nothing of a creation time where ps tells the start', () => {
    expect(processCreatedAt(process.pid)).toBeNull()
  })
})

describe.skipIf(!POSIX)('the folder’s host, by the lock and the start time it records', () => {
  const lock = (d: string, v: unknown) => writeFileSync(join(d, 'host.lock'), typeof v === 'string' ? v : JSON.stringify(v))

  it('is the live process that started when host.lock says, and nothing else', () => {
    const d = tempDir()
    const started = processStartTime(process.pid)
    expect(started).toEqual(expect.any(String))
    lock(d, { pid: process.pid, started })
    expect(lockHolderIsAlive(d)).toBe(true)
    // Alive, but nothing says serve started it (the app, a keeper, or a host started by hand): not serve's
    expect(heldHere({ running: false, unproven: true }, d)).toBe(false)
    expect(foreignHolder(d)).toEqual({ pid: process.pid, started })
    lock(d, { pid: process.pid, started, by: 'app' })
    expect(heldHere({ running: false, unproven: true }, d)).toBe(false)
    expect(foreignHolder(d)).toMatchObject({ pid: process.pid, by: 'app' })
    lock(d, { pid: process.pid, started, by: 'serve' })
    expect(heldHere({ running: false, unproven: true }, d)).toBe(true)
    expect(foreignHolder(d)).toBeNull()
    // A lock without 'by' is not serve's, whatever serve.pid names
    lock(d, { pid: process.pid, started })
    writeFileSync(join(d, SERVE_PID_FILE), JSON.stringify({ pid: 1, hostPid: process.pid, port: 1 }))
    expect(startedByServe(d)).toBe(false)
    lock(d, { pid: process.pid, started, by: 'serve' })
    // An answer on a port serve.json does not name (the default one) is not this folder's, lock holder or not
    expect(heldHere({ running: false, unproven: true }, d, undefined, false)).toBe(false)
    expect(heldHere({ running: true }, d, undefined, false)).toBe(true)
    // The same pid, started at another time: the pid was reused
    lock(d, { pid: process.pid, started: 'Thu Jan  1 00:00:00 1970' })
    expect(lockHolderIsAlive(d)).toBe(false)
    expect(heldHere({ running: false, unproven: true }, d)).toBe(false)
    // No start time (its host found no `ps`): cannot be told apart, so not counted
    lock(d, { pid: process.pid, started: null, by: 'serve' })
    expect(lockHolderIsAlive(d)).toBe(false)
    // A proven host is the host whatever the lock says
    expect(heldHere({ running: true }, d)).toBe(true)
  })
})
