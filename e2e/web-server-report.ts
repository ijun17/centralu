import { existsSync, readFileSync, rmSync } from 'node:fs'
import { errorMessage } from '@cc/protocol'

export interface ServerDeath {
  url: string
  how: string
  restarted: boolean
}

export function deathLines(deaths: ServerDeath[], github: boolean): string[] {
  return deaths.map((d) => {
    const text = `the dev server at ${d.url} died mid-run (${d.how}) and ${d.restarted ? 'was started again' : 'was not started again'}; the tests talking to it then may have failed for that (#651)`
    return github ? `::warning title=e2e dev server died::${text}` : `[e2e] ${text}`
  })
}

export function readDeaths(file: string): ServerDeath[] {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as ServerDeath)
}

export default async function reportServerDeaths(): Promise<void> {
  const builds = process.env.E2E_WEB_BUILDS
  if (builds) {
    try {
      rmSync(builds, { recursive: true, force: true, maxRetries: 3 })
    } catch (e) {
      console.log(`[e2e] left this run's builds in ${builds}: ${errorMessage(e)}`)
    }
  }
  const file = process.env.E2E_WEB_SERVER_EVENTS
  if (!file) return
  for (const line of deathLines(readDeaths(file), process.env.GITHUB_ACTIONS === 'true')) console.log(line)
  rmSync(file, { force: true })
}
