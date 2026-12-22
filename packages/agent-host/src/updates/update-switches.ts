import type { SettingsRecords } from '../dev-services/store/settings.js'
import { isInside, samePath, type OsFamily } from '../os/rules.js'
import { OFFLINE_UPDATES_ENV } from './updates-machine.js'
import { installsByItself } from './updates.js'

export const AUTO_UPDATE_CHECK_KEY = 'updates.auto'
export const AUTO_APPLY_UPDATES_KEY = 'updates.autoApply'

export function updateSwitches(settings: Pick<SettingsRecords, 'appSetting' | 'flag'>, { installByDefault }: { installByDefault: boolean }) {
  const auto = settings.flag(AUTO_UPDATE_CHECK_KEY, true)
  const stored = settings.flag(AUTO_APPLY_UPDATES_KEY, false)
  return {
    auto,
    autoApply: {
      read: () => (settings.appSetting(AUTO_APPLY_UPDATES_KEY) === null ? installByDefault && auto.read() : stored.read()),
      write: stored.write,
    },
  }
}

export type InstallFacts = {
  build: string
  startedBy: 'app' | 'keeper' | 'serve' | null
  bundlePath: string | null
  installedCopy: string
  env: Record<string, string | undefined>
  family: OsFamily
}

export function installsByDefault(f: InstallFacts): boolean {
  if (f.build === 'dev' || inCi(f.env)) return false
  if (f.startedBy === 'app') return true
  return f.startedBy === 'keeper' && f.bundlePath !== null && samePath(f.bundlePath, f.installedCopy, f.family)
}

export function copyFollowsHost(f: Pick<InstallFacts, 'build' | 'startedBy' | 'env' | 'family'> & { entry: string | undefined; hubInstall: string; swapMayPrompt: boolean }): boolean {
  if (f.build === 'dev' || inCi(f.env) || f.startedBy !== 'serve' || !f.entry || f.swapMayPrompt) return false
  return isInside(f.hubInstall, f.entry, f.family) && !samePath(f.hubInstall, f.entry, f.family)
}

export function updatesAgentClis(f: { build: string; version: string; env: Record<string, string | undefined> }): boolean {
  return installsByItself(f.build, f.version) && !inCi(f.env) && f.env[OFFLINE_UPDATES_ENV] !== '1'
}

function inCi(env: Record<string, string | undefined>): boolean {
  return env.CI !== undefined && env.CI !== '' && env.CI !== '0' && env.CI.toLowerCase() !== 'false'
}
