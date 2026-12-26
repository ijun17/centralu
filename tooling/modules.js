export const HOST = 'packages/agent-host/'

export const MODULES = [
  { id: 'base/kernel', base: true, open: true, home: 'src/kernel/' },
  { id: 'base/agents', base: true, open: true, home: 'src/adapters/', files: ['src/tool-launch.ts', 'src/tool-run.ts', 'src/tool-sign-ins.ts'] },
  { id: 'base/store', base: true, open: true, home: 'src/dev-services/store/', files: ['src/dev-services/schema-doc.ts', 'src/dev-services/store.ts'] },
  { id: 'base/os', base: true, open: true, home: 'src/os/', files: ['src/dev-services/attachments.ts', 'src/dev-services/entry-sizes.ts', 'src/dev-services/exec-error.ts', 'src/dev-services/file-search.ts', 'src/dev-services/fs.ts', 'src/dev-services/git-attrib.ts', 'src/dev-services/git-exec.ts', 'src/dev-services/git-hidden-work.ts', 'src/dev-services/git-worktree.ts', 'src/dev-services/git-write.ts', 'src/dev-services/git.ts', 'src/dev-services/grouped-child.ts', 'src/dev-services/image-bytes.ts', 'src/dev-services/is-there.ts', 'src/dev-services/link-walk.ts', 'src/dev-services/path-guard.ts', 'src/dev-services/proc-table.ts', 'src/dev-services/secret-files.ts', 'src/dev-services/watch.ts', 'src/os.ts'] },
  { id: 'base/transport', base: true, open: true, home: 'src/transport/' },
  { id: 'base/lifecycle', base: true, open: true, home: 'src/lifecycle/', also: ['src/keeper/'], files: ['src/data-dir.ts', 'src/dev-services/data-folder.ts', 'src/dev-services/instance-lock.ts', 'src/drain.ts', 'src/elevation.ts', 'src/env-path.ts', 'src/exit-after-drain.ts', 'src/idle.ts', 'src/log-file.ts', 'src/memory-probe.ts', 'src/timing.ts'] },
  { id: 'base/link', base: true, open: true, home: 'src/links/', files: ['src/rpc/declare.ts'] },
  { id: 'sessions', home: 'src/sessions/', testDoor: ['src/sessions/assistant-commands.test-helpers.ts', 'src/sessions/host-mail.test-helpers.ts', 'src/sessions/input-host.test-helpers.ts', 'src/sessions/manager.test-helpers.ts', 'src/sessions/other-modules.test-helpers.ts', 'src/sessions/trusted-project.test-helpers.ts'] },
  { id: 'sessions/context', home: 'src/sessions/context/' },
  { id: 'sessions/archive', home: 'src/sessions/archive/' },
  { id: 'sessions/handoff', home: 'src/sessions/handoff/' },
  { id: 'sessions/children', home: 'src/sessions/children/' },
  { id: 'sessions/cards', home: 'src/sessions/cards/' },
  { id: 'sessions/worktree', home: 'src/sessions/worktree/' },
  { id: 'sessions/assistant', home: 'src/sessions/assistant/' },
  { id: 'sessions/remote', home: 'src/sessions/remote/', testDoor: ['src/sessions/remote/linked-reader.test-helpers.ts'] },
  { id: 'projects', home: 'src/projects/', testDoor: ['src/projects/projects.test-helpers.ts'] },
  { id: 'projects/workspace', home: 'src/projects/workspace/' },
  { id: 'mail', home: 'src/mail/', testDoor: ['src/mail/mail.test-helpers.ts'] },
  { id: 'miniapps/main', home: 'src/miniapps/', also: ['app-runtime/src/'], testDoor: ['src/miniapps/miniapps.test-helpers.ts', 'src/miniapps/linked/miniapps-across.test-helpers.ts', 'src/miniapps/reach/session-miniapps.test-helpers.ts', 'src/miniapps/runtime/miniapp-template.test-helpers.ts', 'src/miniapps/runtime/test-helpers.ts', 'src/miniapps/runtime/zip.test-helpers.ts'] },
  { id: 'miniapps/hooks', home: 'src/miniapps/hooks/' },
  { id: 'miniapps/used-in', home: 'src/miniapps/used-in/', testDoor: ['src/miniapps/used-in/used-in.test-helpers.ts'] },
  { id: 'miniapps/resources', home: 'src/miniapps/resources/' },
  { id: 'reports', home: 'src/reports/' },
  { id: 'machines', home: 'src/machines/', testDoor: ['src/machines/machines.test-helpers.ts'] },
  { id: 'preferences', home: 'src/preferences/', testDoor: ['src/preferences/preferences.test-helpers.ts'] },
  { id: 'updates', home: 'src/updates/', testDoor: ['src/updates/updates.test-helpers.ts'] },
  { id: 'usage', home: 'src/usage/', testDoor: ['src/usage/usage.test-helpers.ts'] },
  { id: 'terminal', home: 'src/terminal/', testDoor: ['src/terminal/terminal.test-helpers.ts'] },
  { id: 'window', files: ['src/host-request-targets.ts', 'src/host-requests.ts', 'src/rpc.ts', 'src/rpc/at-once.ts', 'src/rpc/host-runtime.ts', 'src/rpc/host.ts', 'src/rpc/method-rights-doc.ts', 'src/rpc/tools.ts', 'src/rpc/whole-host.ts', 'src/rpc/window.ts', 'src/sessions/window-rpc.ts', 'src/ui-crash-log.ts'] },
  { id: 'mcp', home: 'src/tools/' },
  { id: 'assembly', testDoor: ['src/assembly.test-helpers.ts', 'src/test-host.ts'], files: ['src/assembly.ts', 'src/main.ts', 'src/test-host.ts', 'src/wire-host.ts'] },
]

export const STRICT = ['sessions', 'sessions/remote', 'sessions/context', 'sessions/archive', 'sessions/handoff', 'sessions/children', 'sessions/cards', 'sessions/worktree', 'sessions/assistant', 'projects', 'projects/workspace', 'mail', 'miniapps/main', 'miniapps/hooks', 'miniapps/used-in', 'miniapps/resources', 'reports', 'machines', 'preferences', 'updates', 'usage', 'terminal']

export const MINIAPP_RUNTIME = ['rules', 'found', 'process', 'runtime', 'broker'].map((f) => `${HOST}src/miniapps/${f}/`)
export const MINIAPP_CONTRACT = `${HOST}src/miniapps/rules/contract`

export const BLIND = ['base/agents', 'base/kernel', 'base/store', 'base/lifecycle', 'base/link']

const CODE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/
const TEST = /\.test(?:-helpers)?\.[cm]?tsx?$/

export const isHostCode = (path) => path.startsWith(HOST) && /^(?:src|app-runtime\/src)\//.test(path.slice(HOST.length)) && CODE.test(path) && !path.endsWith('.d.ts')
export const isTest = (path) => TEST.test(path)
export const stemOf = (path) => path.replace(TEST, '').replace(CODE, '')
export const foldersOf = (m) => [...(m.home ? [m.home] : []), ...(m.also ?? [])]

export function moduleMap({ modules, strict = [], blind = [] }) {
  const byId = new Map(modules.map((m) => [m.id, m]))
  const named = new Map(modules.flatMap((m) => (m.files ?? []).map((f) => [stemOf(f), m.id])))
  function moduleOf(path) {
    if (!isHostCode(path)) return null
    const p = path.slice(HOST.length)
    const byName = named.get(stemOf(p))
    if (byName) return byName
    let found = null
    let length = 0
    for (const m of modules) for (const folder of foldersOf(m)) if (p.startsWith(folder) && folder.length > length) [found, length] = [m.id, folder.length]
    return found
  }
  function parentOf(id) {
    const cut = id.lastIndexOf('/')
    return cut > 0 && byId.has(id.slice(0, cut)) ? id.slice(0, cut) : null
  }
  function doorOf(id, forTests = false) {
    const m = byId.get(id)
    const door = m?.home ? [`${m.home}port.ts`, `${m.home}index.ts`] : []
    return [...door, ...(forTests ? (m?.testDoor ?? []) : [])].map((p) => HOST + p)
  }
  return { modules, byId, strict, blind, moduleOf, parentOf, doorOf }
}

export const MAP = moduleMap({ modules: MODULES, strict: STRICT, blind: BLIND })
