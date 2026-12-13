import { join } from 'node:path'
import { pairServe, readServeState } from './serve-files.mjs'
import { DEFAULT_SERVE_PORT } from './serve-port.mjs'
import { askHostRpc, probeHost, protocolVersionOf } from './serve-host.mjs'
import { serveFolder } from './serve-run.mjs'
import { runDetach } from './serve-detach.mjs'
import { startInSignIn } from './serve-autostart.mjs'
import { say, sleep } from './serve-util.mjs'

export async function runWindow({
  env,
  home,
  entry,
  version,
  cliPath,
  platform = process.platform,
  write = (line) => process.stdout.write(line),
  stdin = process.stdin,
  detach = runDetach,
  signIn = startInSignIn,
  pollMs = 5_000,
  misses = 3,
  ask = askHostRpc,
}) {
  const { dataDir } = serveFolder({ env, home, cliPath, platform })
  const protocolVersion = protocolVersionOf(entry) ?? 0
  const probe = () => {
    const state = readServeState(dataDir)
    return state ? probeHost({ port: state.port ?? DEFAULT_SERVE_PORT, token: state.token, proofKey: state.proofKey, protocolVersion }) : Promise.resolve({ running: false })
  }

  let host = await probe()
  if (!host.running) {
    say(`no Centralu host runs for ${dataDir}: starting one in this Windows sign-in, which keeps running for a linked hub when the window closes`)
    let answer = null
    await detach({ env, home, entry, version, cliPath, platform, workCapMs: Infinity, write: (line) => (answer = line) })
    const d = parseLine(answer)
    if (!d?.hostRunning) {
      say(`could not start the host: ${d?.detach?.message ?? 'centralu serve --detach did not answer'}`)
      return 1
    }
    host = await probe()
    if (!host.running) {
      say('the host started, then did not answer')
      return 1
    }
  } else if (host.logon === 'network') {
    const s = await signIn({ dataDir, env, home, platform }).catch((e) => ({ started: false, reason: 'error', message: e.message }))
    say(
      s.started
        ? 'the host runs in a network logon (started over ssh): this window uses it, and it moves into this sign-in once nothing runs there'
        : `the host runs in a network logon (started over ssh), and could not be moved into this sign-in (${s.message ?? s.reason})`,
    )
  }

  const token = pairServe(dataDir, 'window', platform, Date.now(), 'window').token
  const state = readServeState(dataDir)
  write(`${JSON.stringify({ ready: true, port: state.port ?? DEFAULT_SERVE_PORT, token, db: join(dataDir, 'store.db') })}\n`)

  const tellEnding = async (line) => {
    const op = parseLine(line)
    if (op?.op !== 'system-ending') return
    if (op.logoff === true && op.cancelled !== true && (await probe()).logon === 'network') return
    const { port, proofKey } = readServeState(dataDir) ?? {}
    const sent = await ask({ port: port ?? DEFAULT_SERVE_PORT, token, proofKey, protocolVersion, method: 'host.systemEnding', params: op.cancelled === true ? { cancelled: true } : {} })
    if (!sent) say('the host did not take the notice that the system is ending')
  }

  return await new Promise((resolve) => {
    let done = false
    const finish = (code) => {
      if (done) return
      done = true
      resolve(code)
    }
    let told = Promise.resolve()
    stdin.on('data', lineReader((line) => void (told = told.then(() => tellEnding(line)).catch(() => {}))))
    stdin.once('end', () => finish(0))
    stdin.once('close', () => finish(0))
    stdin.resume()
    void (async () => {
      let missed = 0
      while (!done) {
        await sleep(pollMs)
        if (done) return
        missed = (await probe()).running ? 0 : missed + 1
        if (missed >= misses) {
          say(`the host for ${dataDir} stopped answering; the window starts this again`)
          finish(1)
        }
      }
    })()
  })
}

function parseLine(text) {
  try {
    return JSON.parse(String(text ?? '').trim().split('\n').at(-1))
  } catch {
    return null
  }
}

function lineReader(onLine) {
  let rest = ''
  return (chunk) => {
    rest += String(chunk)
    let i
    while ((i = rest.indexOf('\n')) >= 0) {
      onLine(rest.slice(0, i))
      rest = rest.slice(i + 1)
    }
    if (rest.length > 64 * 1024) rest = ''
  }
}
