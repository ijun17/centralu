import { join } from 'node:path'
import { APP_NAME } from '../packages/protocol/src/brand.js'
import { resolveAppVersion, ROOT } from './app-version.mjs'
import { runSteps } from './stamp-version.mjs'

const root = ROOT as string
const run = runSteps as (root: string, version: string, steps: [string, string[]][], o: { stamped: number; env: NodeJS.ProcessEnv }) => Promise<void>

let version: string
try {
  version = (resolveAppVersion as () => string)()
} catch (e) {
  console.error(`app: ${(e as Error).message}`)
  process.exit(1)
}

const bundle = join(root, 'apps/desktop/src-tauri/target/release/bundle/macos', `${APP_NAME}.app`)
console.log(`Building ${APP_NAME} ${version}`)
try {
  await run(
    root,
    version,
    [
      ['pnpm', ['--filter', '@cc/desktop', 'exec', 'tauri', 'build']],
      ['pnpm', ['exec', 'tsx', 'scripts/bundle-stage.mts', bundle]],
      ['open', [bundle]],
    ],
    { stamped: 1, env: { ...process.env, CENTRALU_VERSION: version } },
  )
} catch (e) {
  console.error(`app: ${(e as Error).message}`)
  process.exitCode = 1
}
