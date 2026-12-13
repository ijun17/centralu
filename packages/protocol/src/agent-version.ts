import { isNewerVersion } from './semver.js'

export function parseCliVersion(text: string): string | null {
  const m = /(?:^|[^\d.])(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(text)
  return m?.[1] ?? null
}

export function runsOlderCli(
  running: string | null | undefined,
  installed: string | null | undefined,
): boolean {
  if (!running || !installed) return false
  return isNewerVersion(installed, running)
}
