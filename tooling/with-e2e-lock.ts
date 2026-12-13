import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { relative, resolve } from 'node:path'
import { AFFECTED, changedFiles, changedFilesOf, configOf, configReached, engineOutput, mergeBase, reachesScreen, readListing, runAffected, specFilter, specsReaching, unseenByImports, withoutShard, type Engine, type Listing } from './e2e-affected.js'
import { acquireLock, passesSignalOn, runsInTurn, signalExit, withoutSeparator, type Held } from './e2e-lock.js'
import { tellMainServer } from './dev-server-checkout.js'

const [program, ...rest] = process.argv.slice(2)
const args = withoutSeparator(rest)
if (program !== 'playwright' && program !== 'node') {
  console.error('usage: with-e2e-lock.ts playwright <playwright arguments> | with-e2e-lock.ts node <node arguments>')
  process.exit(2)
}
const affected = program === 'playwright' && args.includes(AFFECTED)
const given = affected ? changedFilesOf(process.env.CC_CHANGED_FILES) : null
const base = affected && !given ? mergeBase() : null
const changed = given ?? (base ? changedFiles(base, process.cwd()) : null)
if (affected && !changed) {
  console.error(`e2e: ${AFFECTED} needs origin/main in this checkout, to know what the branch changed`)
  process.exit(2)
}
const cli = createRequire(import.meta.url).resolve('@playwright/test/cli')
const commandArgs = args.filter((a) => a !== AFFECTED)
const argv = program === 'playwright' ? [cli, ...commandArgs] : commandArgs

const waiting = new AbortController()
let stoppedBy: 'SIGINT' | 'SIGTERM' | null = null
const stopWaiting = (signal: 'SIGINT' | 'SIGTERM') => () => {
  stoppedBy = signal
  waiting.abort()
}
const onInt = stopWaiting('SIGINT')
const onTerm = stopWaiting('SIGTERM')
process.once('SIGINT', onInt)
process.once('SIGTERM', onTerm)

let held: Held
try {
  held = await acquireLock({ command: [program, ...args].join(' '), signal: waiting.signal })
} catch (err) {
  console.error(`e2e lock: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(stoppedBy === null ? 1 : signalExit(stoppedBy))
}
let child: ReturnType<typeof spawn> | null = null
let passedOn: 'SIGINT' | 'SIGTERM' | null = null
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    passedOn ??= signal
    if (passesSignalOn()) child?.kill(signal)
  })
}
process.off('SIGINT', onInt)
process.off('SIGTERM', onTerm)
console.error('e2e lock: taken')

try {
  if (program === 'playwright') await tellMainServer(commandArgs, configOf, process.env)
} catch (err) {
  held.release()
  console.error(`e2e: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}

const inTurn = runsInTurn(held)

function runOnce(more: string[] = [], env: Record<string, string> = {}): Promise<number> {
  return inTurn(() => {
    child = spawn(process.execPath, [...argv, ...more], { stdio: 'inherit', env: { ...process.env, ...env } })
    if (passedOn !== null && passesSignalOn()) child.kill(passedOn)
    child.on('error', (err) => {
      held.release()
      console.error(`e2e lock: could not start ${program}: ${err.message}`)
      process.exit(1)
    })
    const done = new Promise<number>((resolve) => {
      child?.on('close', (exitCode, signal) => resolve(passedOn !== null ? signalExit(passedOn) : exitCode ?? signalExit(signal)))
    })
    return { pid: child.pid, done }
  })
}

function listing(engine: Engine | null): Promise<Listing | { why: string }> {
  return new Promise((resolve) => {
    const list = spawn(process.execPath, [...withoutShard(argv), '--list', '--reporter=json'], { stdio: ['ignore', 'pipe', 'pipe'], env: engine ? { ...process.env, E2E_BROWSER: engine } : process.env })
    let out = ''
    let err = ''
    list.stdout.on('data', (d: Buffer) => (out += d.toString()))
    list.stderr.on('data', (d: Buffer) => (err += d.toString()))
    list.on('error', (e) => resolve({ why: e.message }))
    list.on('close', () => {
      const listed = readListing(out)
      resolve('why' in listed && err.trim() ? { why: `${listed.why}
${err.trim()}` } : listed)
    })
  })
}

const code = changed
  ? await (async () => {
      const root = process.cwd()
      const changedPaths = changed.map((f) => resolve(root, f))
      const everySpec = given !== null && unseenByImports(given)
      if (everySpec) console.error('e2e: a changed file is not code, so no import walk sees what reads it: every spec is affected.')
      return runAffected({
        base: base ?? 'main',
        config: () => configReached(resolve(root, configOf(commandArgs)), changedPaths, root).map((f) => relative(root, f)),
        list: listing,
        pick: (specs) => (everySpec ? specs : specsReaching(specs, changedPaths, root)),
        run: (engine, specs) => runOnce([engineOutput(commandArgs, engine), ...(specs ?? []).map(specFilter)], { E2E_BROWSER: engine }),
        stopCode: () => (passedOn === null ? null : signalExit(passedOn)),
        screen: () => reachesScreen(changed, root),
        say: (line) => console.error(line),
      })
    })()
  : await runOnce()
held.release()
process.exit(code)
