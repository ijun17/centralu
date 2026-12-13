#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { cleanupOnExit } from './keeper-test-processes.mjs'
import { BIN, buildKeeper, cleanup, countFailure, failures, HOST_SRC, log } from './keeper-integration-harness.mjs'
import { scenarioBackgroundOff, scenarioBackgroundOn, scenarioBusyHoldsIdle, scenarioKeeperDies, scenarioStop } from './keeper-integration-lifecycle.mjs'
import { scenarioUpdate } from './keeper-integration-relaunch.mjs'
import { scenarioFrontDoor } from './keeper-integration-front-door.mjs'

process.env.CC_KEEPER_TEST_WINDOW_EXE = process.execPath

async function main() {
  if (!process.argv.includes('--no-build')) {
    buildKeeper()
  }
  if (!existsSync(BIN)) throw new Error(`no binary at ${BIN}`)
  if (!existsSync(join(HOST_SRC, 'main.mjs'))) throw new Error(`no bundled host at ${HOST_SRC}`)
  const scenarios = {
    'background-off': scenarioBackgroundOff,
    'background-on': scenarioBackgroundOn,
    stop: scenarioStop,
    update: scenarioUpdate,
    'busy-holds-idle': scenarioBusyHoldsIdle,
    'keeper-dies': scenarioKeeperDies,
    'front-door': scenarioFrontDoor,
  }
  const at = process.argv.indexOf('--only')
  const only = at >= 0 ? process.argv[at + 1].split(',') : Object.keys(scenarios)
  for (const name of only) {
    if (!scenarios[name]) throw new Error(`no scenario ${name}; there are ${Object.keys(scenarios).join(', ')}`)
    await scenarios[name]()
  }
}

cleanupOnExit(cleanup, log)
try {
  await main()
} catch (e) {
  countFailure()
  log(`\nerror: ${e?.stack ?? e}`)
  cleanup(true)
} finally {
  cleanup()
}
log(failures === 0 ? '\nall keeper checks passed' : `\n${failures} keeper check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
