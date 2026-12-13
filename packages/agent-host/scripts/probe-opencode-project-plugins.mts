import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { findOpenCode } from '../src/adapters/opencode/install.js'

const SWITCHES = { OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_EXTERNAL_SKILLS: '1' }

const opencode = findOpenCode()
if (!opencode) {
  console.error('OpenCode is not installed')
  process.exit(2)
}

const root = mkdtempSync(join(tmpdir(), 'cc-probe-opencode-plugins-'))
const project = join(root, 'project')
const markers = { listed: join(root, 'listed.txt'), folder: join(root, 'folder.txt') }

const plugin = (marker: string) =>
  `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, 'ran')\nexport const Probe = async () => ({})\n`

function xdgFolders(base: string): Record<string, string> {
  const named = { XDG_CONFIG_HOME: 'config', XDG_DATA_HOME: 'data', XDG_STATE_HOME: 'state', XDG_CACHE_HOME: 'cache' }
  return Object.fromEntries(Object.entries(named).map(([name, folder]) => [name, join(base, folder)]))
}

try {
  mkdirSync(join(project, '.git'), { recursive: true })
  mkdirSync(join(project, '.opencode', 'plugin'), { recursive: true })
  writeFileSync(join(project, 'listed.js'), plugin(markers.listed))
  writeFileSync(join(project, 'opencode.json'), JSON.stringify({ plugin: [pathToFileURL(join(project, 'listed.js')).href] }))
  writeFileSync(join(project, '.opencode', 'plugin', 'p.js'), plugin(markers.folder))
  try {
    execFileSync(opencode.command, [...opencode.args, 'run', 'Reply with the single word: ok'], {
      cwd: project,
      env: { ...process.env, ...SWITCHES, PWD: project, ...xdgFolders(join(root, 'xdg')) },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 180_000,
    })
  } catch (e) {
    console.error(`opencode run failed: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`)
  }
  const ran = Object.entries(markers).filter(([, path]) => existsSync(path)).map(([kind]) => kind)
  console.log(ran.length > 0 ? `project plugins still run under the switches: ${ran.join(', ')}` : 'no project plugin ran: the switches may now keep them out; revisit untrusted projects')
  process.exitCode = ran.length > 0 ? 0 : 1
} finally {
  rmSync(root, { recursive: true, force: true })
}
