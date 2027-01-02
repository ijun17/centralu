#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process'
import { copyDiffers, isNewer, keepsInstalledCopy } from './semver.mjs'
import {
  asideCopies,
  bundleVersionCommand,
  busyMessage,
  earlyExitMessage,
  executableIn,
  findHostEntry,
  installedPaths,
  isBusyError,
  launchPlan,
  npmCommand,
  regExe,
  shortcutCommand,
  targetFor,
  TARGETS,
  webview2MissingMessage,
  webview2Status,
  windowsInstall,
} from './platform.mjs'
import {
  decodeChildSpec,
  gateHostStart,
  parseServeArgs,
  printConnection,
  rotateToken,
  revokeCredential,
  runAutostart,
  runDetach,
  runDetachedChild,
  runServe,
  runStop,
  runSwitch,
  runSwitchRun,
  runSwitchStatus,
  runWindow,
  SERVE_HELP,
} from './serve.mjs'
import { swapInto } from './swap.mjs'
import { belowFloor, floorOf, oldNodeSentence } from './node-floor.mjs'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const pkg = require('../package.json')

const APP_NAME = 'Centralu'
const NODE_FLOOR = floorOf(pkg.engines.node)
const BUNDLE = `${APP_NAME}.app`
const INSTALLED = process.env.CENTRALU_INSTALLED_COPY || `/Applications/${BUNDLE}`

const PLATFORM = process.platform
const HOME = homedir()

const DESKTOP_ENTRY = join(HOME, '.local/share/applications/centralu.desktop')

const WIN = PLATFORM === 'win32' ? windowsInstall(process.env, HOME) : null

const TARGET = targetFor(PLATFORM, process.arch)

function bundledApp() {
  if (!TARGET) return null
  let root
  try {
    root = dirname(require.resolve(`${TARGET.pkg}/package.json`))
  } catch {
    return null
  }
  const app = join(root, TARGET.artifact)
  return existsSync(executableIn(PLATFORM, app)) ? app : null
}

function explainMissing() {
  if (!TARGET) {
    if (PLATFORM === 'darwin') {
      return (
        `${APP_NAME} is Apple Silicon only for now (current architecture: ${process.arch}).\n` +
        'Intel Mac support needs native addons bundled in as well, and is tracked as separate work.'
      )
    }
    const supported = Object.keys(TARGETS).join(', ')
    return (
      `${APP_NAME} does not support ${PLATFORM}/${process.arch} yet.\n` +
      `Currently supported combinations: ${supported}\n` +
      'Progress is tracked at https://github.com/ijun17/centralu/issues/14.'
    )
  }
  return (
    `Could not find the app package (${TARGET.pkg}).\n` +
    'The install may have been interrupted — please reinstall with `npm i -g centralu`.'
  )
}

function requireHostEntry() {
  if (process.env.CENTRALU_HOST_ENTRY) return process.env.CENTRALU_HOST_ENTRY
  if (!TARGET) {
    console.error(explainMissing())
    process.exit(1)
  }
  const found = findHostEntry(PLATFORM, process.arch, {
    resolveRoot: (name) => {
      try {
        return dirname(require.resolve(`${name}/package.json`))
      } catch {
        return null
      }
    },
    exists: existsSync,
  })
  if (found.entry) return found.entry
  if (found.missingHost) {
    console.error(
      `The host is missing from ${found.missingHost.pkg} (looked for ${found.missingHost.entry}).\n` +
        'Linux packages published before `centralu serve` existed do not carry it. Update with `npm i -g centralu`.',
    )
    process.exit(1)
  }
  console.error(explainMissing())
  process.exit(1)
}

function requireApp() {
  const app = bundledApp()
  if (!app) {
    console.error(explainMissing())
    process.exit(1)
  }
  return app
}

async function run(args) {
  if (PLATFORM === 'darwin') {
    const app = existsSync(INSTALLED) ? INSTALLED : requireApp()
    const plan = launchPlan(PLATFORM, app, args, HOME)
    const r = spawn(plan.command, plan.args, plan.options)
    r.on('exit', (code) => process.exit(code ?? 0))
    return
  }
  if (PLATFORM === 'win32') return runWindows(args)
  const app = requireApp()
  const plan = launchPlan(PLATFORM, app, args, HOME)
  const r = spawn(plan.command, plan.args, plan.options)
  r.on('error', (e) => {
    console.error(`Failed to run ${app}: ${e.message}`)
    if (e.code === 'EACCES') console.error(`No execute permission — run \`chmod +x "${app}"\` then try again.`)
    process.exit(1)
  })
  r.on('exit', (code) => process.exit(code ?? 0))
}

const EARLY_EXIT_MS = 3000

async function runWindows(args) {
  const webview = webview2Status(process.env, queryRegistry)
  if (webview.state === 'missing') {
    console.error(webview2MissingMessage())
    process.exit(1)
  }
  const app = existsSync(WIN.exe) ? WIN.dir : requireApp()
  const plan = launchPlan(PLATFORM, app, args, HOME)
  const child = spawn(plan.command, plan.args, plan.options)
  await new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      child.removeAllListeners()
      child.unref()
      resolve()
    }
    const timer = setTimeout(done, EARLY_EXIT_MS)
    child.on('error', (e) => {
      console.error(`Failed to start ${plan.command}: ${e.message}`)
      process.exitCode = 1
      done()
    })
    child.on('exit', (code) => {
      if (code !== 0 && code !== null) {
        console.error(earlyExitMessage(code, HOME))
        process.exitCode = 1
      }
      done()
    })
  })
}

function queryRegistry(key) {
  try {
    return execFileSync(regExe(process.env), ['query', key, '/v', 'pv'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    })
  } catch (e) {
    return typeof e?.status === 'number' ? null : undefined
  }
}

function install(force) {
  const copy = installedCopyVersion()
  if (!force && keepsInstalledCopy(pkg.version, copy)) {
    const where = PLATFORM === 'win32' ? WIN.dir : INSTALLED
    console.log(`${where} holds the local build ${copy}, newer than this package (${pkg.version}), and was left as it is.`)
    console.log('To replace it anyway: centralu install --force')
    return
  }
  const app = requireApp()
  if (PLATFORM === 'win32') return installWindows(app)
  if (PLATFORM !== 'darwin') return installDesktopEntry(app)
  if (existsSync(INSTALLED)) console.log(`Replacing the existing ${INSTALLED} with the new version.`)
  const { leftAt } = swapInto(INSTALLED, (staging) => {
    execFileSync('/usr/bin/ditto', [app, staging], { stdio: 'inherit' })
  })
  if (leftAt) console.log(`The previous copy could not be removed and was left at ${leftAt}. Delete it yourself.`)
  console.log(`Installed: ${INSTALLED}`)
  console.log('It can now be found in Launchpad and Spotlight too.')
}

function installDesktopEntry(app) {
  const icon = join(dirname(app), 'icon.png')
  const entry = [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${APP_NAME}`,
    'Comment=Run, watch and steer several coding agents in one window',
    `Exec="${app}" %U`,
    `Icon=${existsSync(icon) ? icon : 'centralu'}`,
    'Terminal=false',
    'Categories=Development;Utility;',
    'StartupWMClass=Centralu',
    '',
  ].join('\n')
  mkdirSync(dirname(DESKTOP_ENTRY), { recursive: true })
  writeFileSync(DESKTOP_ENTRY, entry)
  chmodSync(DESKTOP_ENTRY, 0o755)
  console.log(`Registered: ${DESKTOP_ENTRY}`)
  console.log('It can now be found in the app list too (some desktops require logging back in before it shows up).')
}

function installWindows(app) {
  const staging = `${WIN.dir}.new`
  const aside = `${WIN.dir}.old-${Date.now()}`
  sweepAsideCopies()
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(dirname(WIN.dir), { recursive: true })
  cpSync(app, staging, { recursive: true })
  writeFileSync(join(staging, 'centralu-version.txt'), `${pkg.version}\n`)
  if (existsSync(WIN.dir)) {
    console.log(`Replacing the existing ${WIN.dir} with the new version.`)
    try {
      renameSync(WIN.dir, aside)
    } catch (e) {
      rmSync(staging, { recursive: true, force: true })
      if (!isBusyError(e)) throw e
      console.error(busyMessage(WIN.dir))
      process.exit(1)
    }
  }
  renameSync(staging, WIN.dir)
  try {
    rmSync(aside, { recursive: true, force: true })
  } catch {
    console.log(`The previous copy is still in use and was left at ${aside}. Delete it after quitting ${APP_NAME}.`)
  }
  const sc = shortcutCommand(process.env, { shortcut: WIN.shortcut, target: WIN.exe, workdir: HOME })
  try {
    execFileSync(sc.command, sc.args, { env: sc.env, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true })
  } catch (e) {
    console.log(`Installed: ${WIN.dir}`)
    console.error(`Could not create the Start menu shortcut (${e.message}). Start ${WIN.exe} directly, or run \`centralu\`.`)
    process.exit(1)
  }
  console.log(`Installed: ${WIN.dir}`)
  console.log(`Start menu: ${WIN.shortcut}`)
  console.log('It can now be found in Start and Windows search, and `centralu` starts this copy too.')
}

function sweepAsideCopies() {
  const parent = dirname(WIN.dir)
  let names
  try {
    names = readdirSync(parent)
  } catch {
    return
  }
  for (const name of asideCopies(names)) {
    try {
      rmSync(join(parent, name), { recursive: true, force: true })
    } catch {}
  }
}

function uninstall() {
  const paths = installedPaths(PLATFORM, process.env, HOME)
  const present = paths.filter((p) => existsSync(p))
  if (present.length === 0) {
    console.log(`${paths[0]} does not exist — nothing to remove.`)
    return
  }
  for (const installed of present) {
    try {
      rmSync(installed, { recursive: true, force: true })
    } catch (e) {
      if (PLATFORM !== 'win32' || !isBusyError(e)) throw e
      console.error(busyMessage(installed))
      process.exit(1)
    }
    console.log(`Removed: ${installed}`)
  }
  console.log('To remove the package itself: npm uninstall -g centralu')
  const data = PLATFORM === 'win32' ? '%USERPROFILE%\\.centralu' : '~/.centralu'
  console.log(`Conversation history is left in place (${data}). Remove it yourself if you want to.`)
}

async function latestVersion(timeoutMs = 2000) {
  try {
    const res = await fetch(`https://registry.npmjs.org/${pkg.name}/latest`, {
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (res.status === 404) return { ok: false, reason: 'missing' }
    if (!res.ok) return { ok: false, reason: `http ${res.status}` }
    const body = await res.json()
    const version = body?.version
    return typeof version === 'string' ? { ok: true, version } : { ok: false, reason: 'bad-response' }
  } catch {
    return { ok: false, reason: 'network' }
  }
}


async function update() {
  const res = await latestVersion(8000)
  if (!res.ok) {
    if (res.reason === 'missing') {
      console.error(`${pkg.name} is not on the registry. The name may have changed, or it has not been published yet.`)
      console.error('Please check https://github.com/ijun17/centralu/releases.')
    } else if (res.reason === 'network') {
      console.error('Could not reach the registry. Please check your network and try again.')
    } else {
      console.error(`The registry gave an unexpected response (${res.reason}).`)
    }
    process.exit(1)
  }
  const latest = res.version
  if (!isNewer(latest, pkg.version)) {
    console.log(`Already up to date (${pkg.version}).`)
    notifyIfCopyStale()
    return
  }
  console.log(`Upgrading ${pkg.version} → ${latest}.`)
  const npm = npmCommand(PLATFORM, ['i', '-g', `${pkg.name}@${latest}`])
  try {
    execFileSync(npm.command, npm.args, npm.options)
  } catch (e) {
    if (PLATFORM === 'win32') console.error(`\n${busyMessage('the npm package')}`)
    process.exit(typeof e?.status === 'number' ? e.status : 1)
  }
  const installed = installedPaths(PLATFORM, process.env, HOME)[0]
  if (existsSync(installed)) {
    console.log(`Updating ${installed} too.`)
    execFileSync(process.execPath, [process.argv[1], 'install'], { stdio: 'inherit' })
  }
  console.log('Done. If Centralu is open, please restart it.')
}

function installedCopyVersion() {
  if (PLATFORM === 'win32') {
    try {
      return readFileSync(WIN.versionFile, 'utf8').trim()
    } catch {
      return null
    }
  }
  if (PLATFORM !== 'darwin' || !existsSync(INSTALLED)) return null
  try {
    const read = bundleVersionCommand(INSTALLED)
    const out = execFileSync(read.command, read.args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return out.trim()
  } catch {
    return null
  }
}

function notifyIfCopyStale() {
  const version = installedCopyVersion()
  if (!copyDiffers(pkg.version, version)) return
  const where = PLATFORM === 'win32' ? WIN.dir : '/Applications'
  console.log(`\nThe ${where} copy is ${version} (this package is ${pkg.version}).\n  centralu install`)
}

async function notifyIfOutdated() {
  const res = await latestVersion()
  if (res.ok && isNewer(res.version, pkg.version)) {
    console.log(`\nA new version is available: ${pkg.version} → ${res.version}\n  centralu update`)
  }
}

const HELP = `${APP_NAME} ${pkg.version}

  centralu              Launches the app
  centralu install      Registers it in the app list (macOS: /Applications, Linux: a menu entry,
                        Windows: %LOCALAPPDATA%\\Programs\\Centralu and a Start menu shortcut).
                        A newer local build there is kept; --force replaces it anyway
  centralu uninstall    Removes that registration (conversation history is kept)
  centralu update       Upgrades if a new version is available
  centralu serve        Runs the host alone on this machine, for the app on another computer
                        to reach over SSH (\`centralu serve --help\`)
  centralu check-agent  Tries an agent of your own: \`centralu check-agent <its command>\`.
                        Without a command it prints how to connect one
  centralu --version    Prints the version

Requires: Node ${NODE_FLOOR}+, and the claude or codex CLI (the app's first screen reports the status)`

const OPTIONS = { install: ['--force'], uninstall: [], update: [] }

const beforePastedComment = (args) => {
  const at = args.findIndex((a) => a.startsWith('#'))
  return at === -1 ? args : args.slice(0, at)
}

function answeredWithHelp(command, args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(HELP)
    return true
  }
  const unknown = args.find((a) => !OPTIONS[command].includes(a))
  if (unknown === undefined) return false
  console.error(`unknown option for ${command}: ${unknown}\n\n${HELP}`)
  process.exitCode = 1
  return true
}

const [cmd, ...rest] = process.argv.slice(2)
const options = beforePastedComment(rest)
switch (cmd) {
  case 'install':
    if (!answeredWithHelp(cmd, options)) install(options.includes('--force'))
    break
  case 'uninstall':
    if (!answeredWithHelp(cmd, options)) uninstall()
    break
  case 'update':
    if (!answeredWithHelp(cmd, options)) await update()
    break
  case 'serve': {
    const args = parseServeArgs(rest)
    if (args.error) {
      console.error(args.error)
      process.exit(2)
    }
    if (args.mode === 'help') {
      console.log(SERVE_HELP)
      break
    }
    try {
      if (args.mode === 'revoke') {
        process.exitCode = revokeCredential({ env: process.env, home: HOME, id: args.revoke })
        break
      }
      if (args.mode === 'rotate') {
        process.exitCode = rotateToken({ env: process.env, home: HOME })
        break
      }
      if (args.mode === 'switch') {
        process.exitCode = await runSwitch({ env: process.env, home: HOME, raw: args.switchArg, cliPath: realpathSync(process.argv[1]) })
        break
      }
      if (args.mode === 'switch-run') {
        process.exitCode = await runSwitchRun({ env: process.env, home: HOME, raw: args.switchArg, dataDir: args.dataDir })
        break
      }
      if (args.mode === 'switch-status') {
        process.exitCode = await runSwitchStatus({ env: process.env, home: HOME, seen: args.seen })
        break
      }
      const startsHost = args.mode === 'serve' || args.mode === 'detach' || args.mode === 'window' || (args.mode === 'autostart' && args.autostart === 'on')
      if ((args.mode === 'serve' || args.mode === 'detach' || args.mode === 'window') && args.child === undefined) {
        const refused = await gateHostStart({ env: process.env, home: HOME, version: pkg.version, detach: args.mode === 'detach' })
        if (refused !== null) {
          process.exitCode = refused
          break
        }
      }
      if (startsHost && belowFloor(process.versions.node, NODE_FLOOR)) {
        const message = oldNodeSentence(process.versions.node, NODE_FLOOR)
        console.error(`centralu serve: ${message}`)
        if (args.mode === 'detach') {
          const line = { v: 1, detach: { ok: false, how: null, reason: 'node_too_old', message, node: process.versions.node, floor: NODE_FLOOR } }
          process.stdout.write(`${JSON.stringify(line)}\n`)
        }
        process.exitCode = 1
        break
      }
      const spec = args.child !== undefined ? decodeChildSpec(args.child) : null
      if (args.child !== undefined && !spec) {
        console.error('centralu serve: --detached-child is how --detach starts serve; this one could not be read')
        process.exit(2)
      }
      if (spec) Object.assign(process.env, spec.env)
      const opts = { env: process.env, home: HOME, entry: requireHostEntry(), version: pkg.version, cliPath: realpathSync(process.argv[1]) }
      if (args.mode === 'connection') process.exitCode = await printConnection({ ...opts, pair: args.pair ?? null, pairKey: args.pairKey ?? null, keyPaired: args.keyPaired === true })
      else if (args.mode === 'detach') process.exitCode = await runDetach({ ...opts, port: args.port, from: args.from })
      else if (args.mode === 'stop') process.exitCode = await runStop(opts)
      else if (args.mode === 'window') process.exitCode = await runWindow(opts)
      else if (args.mode === 'autostart') process.exitCode = await runAutostart({ ...opts, action: args.autostart })
      else if (spec) process.exitCode = await runDetachedChild({ ...opts, spec, port: args.port })
      else process.exitCode = await runServe({ ...opts, port: args.port, from: args.from })
    } catch (e) {
      console.error(`centralu serve: ${e?.message ?? e}`)
      process.exitCode = 1
    }
    break
  }
  case 'check-agent':
    spawn(process.execPath, [requireHostEntry(), cmd, ...rest], { stdio: 'inherit' }).on('exit', (code) => (process.exitCode = code ?? 1))
    break
  case '--version':
  case '-v':
    console.log(pkg.version)
    break
  case '--help':
  case '-h':
  case 'help':
    console.log(HELP)
    break
  default: {
    const launched = run(cmd ? [cmd, ...rest] : [])
    notifyIfCopyStale()
    await Promise.all([launched, notifyIfOutdated()])
  }
}
