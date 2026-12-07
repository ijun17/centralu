/**
 * The host's modules (docs/architecture.md §2): every code file of packages/agent-host is in exactly one. Read by the dependency
 * rules (tooling/dependency-cruiser.cjs), docs/generated/module-graph.md and the move script (tooling/module-move.ts).
 */

/** Where the paths below start */
export const HOST = 'packages/agent-host/'

/**
 * A module: `home` is its folder, where tooling/module-move.ts puts its files; `also` are folders of it that stay where they are;
 * `files` are its files outside those, listed by name until its move. A test or test helper (`x.test.ts`, `x.test-helpers.ts`)
 * is in the module of the file it is named after, or else the module of its folder. `base`: the layers the modules stand on,
 * which take no module (base-blind-to-modules); `open`: a base layer with no front door. A sub-module (`sessions/context`)
 * uses its parent freely; its siblings reach it only through the parent.
 */
export const MODULES = [
  { id: 'base/kernel', base: true, home: 'src/kernel/', files: ['src/bytes-text.ts', 'src/call-shape.ts', 'src/cli-version.ts', 'src/find.ts', 'src/json-value.ts', 'src/mail/across-fact.ts', 'src/mail/address.ts', 'src/mail/ids.ts', 'src/mail/wake-text.ts', 'src/notice.ts', 'src/place-labels.ts', 'src/rpc-error.ts', 'src/session-ref.ts', 'src/stream-text.ts', 'src/tool-answers.ts', 'src/usage-clock.ts', 'src/uuid.ts', 'src/zip.ts'] },
  { id: 'base/agents', base: true, open: true, home: 'src/adapters/', files: ['src/tool-launch.ts', 'src/tool-run.ts', 'src/tool-sign-ins.ts'] },
  { id: 'base/store', base: true, open: true, home: 'src/dev-services/store/', files: ['src/dev-services/schema-doc.ts', 'src/dev-services/store.ts'] },
  { id: 'base/os', base: true, open: true, home: 'src/os/', files: ['src/dev-services/entry-sizes.ts', 'src/dev-services/exec-error.ts', 'src/dev-services/grouped-child.ts', 'src/dev-services/link-walk.ts', 'src/dev-services/path-guard.ts', 'src/dev-services/proc-table.ts', 'src/os.ts'] },
  { id: 'base/transport', base: true, open: true, home: 'src/transport/' },
  { id: 'base/lifecycle', base: true, open: true, home: 'src/lifecycle/', also: ['src/keeper/'], files: ['src/data-dir.ts', 'src/dev-services/data-folder.ts', 'src/dev-services/instance-lock.ts', 'src/drain.ts', 'src/elevation.ts', 'src/env-path.ts', 'src/exit-after-drain.ts', 'src/idle.ts', 'src/log-file.ts', 'src/timing.ts'] },
  { id: 'base/link', base: true, open: true, home: 'src/links/' },
  { id: 'sessions', home: 'src/sessions/', files: ['src/dev-services/message-image.ts', 'src/rpc/sessions/rpc.ts'] },
  { id: 'sessions/context', home: 'src/sessions/context/', files: ['src/rpc/sessions/context/rpc.ts','src/sessions/auto-compact.ts', 'src/sessions/context-meter.ts', 'src/sessions/context-nudges.ts', 'src/sessions/self-compaction.ts', 'src/sessions/then-keep.ts'] },
  { id: 'sessions/archive', home: 'src/sessions/archive/', files: ['src/rpc/sessions/archive/rpc.ts','src/sessions/housekeeping-flow.ts', 'src/sessions/session-purge.ts', 'src/sessions/session-trash.ts', 'src/sessions/starred.ts', 'src/sessions/trash-flow.ts'] },
  { id: 'sessions/handoff', home: 'src/sessions/handoff/', files: ['src/dev-services/handoff-notes.ts', 'src/mail/handoff.ts', 'src/rpc/sessions/handoff/rpc.ts', 'src/sessions/handoff-children.ts', 'src/sessions/handoff-flow.ts', 'src/sessions/handoff-heirs.ts', 'src/sessions/handoff-notes.ts'] },
  { id: 'sessions/children', home: 'src/sessions/children/', files: ['src/sessions/child-ownership.ts', 'src/sessions/delegation-flow.ts', 'src/sessions/delegation-host.ts', 'src/sessions/levels.ts', 'src/sessions/start-agent-flow.ts', 'src/sessions/start-agent-terms.ts', 'src/sessions/start-agent.ts', 'src/sessions/start-facts.ts'] },
  { id: 'sessions/cards', home: 'src/sessions/cards/', files: ['src/rpc/sessions/cards/rpc.ts','src/sessions/api-answers.ts', 'src/sessions/approval-rules.ts', 'src/sessions/card-rest.ts', 'src/sessions/host-cards.ts', 'src/sessions/turn-answer.ts'] },
  { id: 'sessions/worktree', home: 'src/sessions/worktree/', files: ['src/dev-services/worktree-dependencies.ts', 'src/dev-services/worktree-recovery.ts', 'src/rpc/sessions/worktree/rpc.ts', 'src/sessions/worktree-sessions.ts'] },
  { id: 'sessions/assistant', home: 'src/sessions/assistant/', files: ['src/rpc/sessions/assistant/rpc.ts','src/sessions/assistant-home.ts', 'src/sessions/assistant-proposals.ts', 'src/sessions/assistant-seat.ts', 'src/sessions/assistant-slot.ts'] },
  { id: 'sessions/remote', home: 'src/sessions/remote/', files: ['src/links/linked-sessions.ts', 'src/rpc/sessions/remote/rpc.ts', 'src/sessions/linked-host.ts', 'src/sessions/remote-agents.ts', 'src/sessions/remote-sessions.ts', 'src/sessions/sessions-across.ts'] },
  { id: 'projects', home: 'src/projects/', files: ['src/dev-services/project-clone.ts', 'src/dev-services/project-files.ts', 'src/dev-services/project-folder.ts', 'src/links/pending-project-deletes.ts', 'src/rpc/projects/rpc.ts', 'src/sessions/listed-project.ts', 'src/sessions/project-creation.ts', 'src/sessions/project-lookup.ts', 'src/sessions/project-match.ts', 'src/sessions/project-registry.ts', 'src/sessions/trust-flow.ts'] },
  { id: 'projects/workspace', home: 'src/projects/workspace/', files: ['src/dev-services/attachments.ts', 'src/dev-services/file-search.ts', 'src/dev-services/fs.ts', 'src/dev-services/git-attrib.ts', 'src/dev-services/git-exec.ts', 'src/dev-services/git-pr.ts', 'src/dev-services/git-worktree.ts', 'src/dev-services/git-write.ts', 'src/dev-services/git.ts', 'src/dev-services/watch.ts', 'src/rpc/projects/workspace/rpc.ts'] },
  { id: 'mail', home: 'src/mail/', files: ['src/links/mail-peers.ts', 'src/links/mail-switch.ts', 'src/rpc/mail/rpc.ts', 'src/sessions/hub-sender.ts', 'src/sessions/mail-accept.ts', 'src/sessions/mail-sessions.ts'] },
  { id: 'apps', home: 'src/apps/', also: ['app-runtime/src/'], files: ['src/app-change-events.ts', 'src/app-home-view.ts', 'src/app-list-events.ts', 'src/app-permission-book.ts', 'src/app-run-ledger.ts', 'src/app-view-source.ts', 'src/inline-views.ts', 'src/links/apps-across.ts', 'src/links/linked-app-calls.ts', 'src/links/linked-apps.ts', 'src/links/linked-views.ts', 'src/rpc/apps/rpc.ts', 'src/sessions/app-access.ts', 'src/sessions/app-call-bounds.ts', 'src/sessions/app-lookup.ts', 'src/sessions/app-results.ts', 'src/sessions/app-sessions.ts', 'src/sessions/app-upkeep-flow.ts', 'src/sessions/linked-session-apps.ts', 'src/sessions/session-apps.ts', 'src/user-app-adoption.ts', 'src/view-handover.ts', 'src/views/csp.ts', 'src/views/drag-relay.ts', 'src/views/home-view.ts', 'src/views/origin-ports.ts', 'src/views/proxy-page.ts', 'src/views/view-document.ts', 'src/views/view-host.ts'] },
  { id: 'machines', home: 'src/machines/', files: ['src/links/autostart.ts', 'src/links/dev-build.ts', 'src/links/hub-auto.ts', 'src/links/install.ts', 'src/links/linked-machine-ops.ts', 'src/links/links-registry.ts', 'src/links/remote-dev.ts', 'src/links/remote-install.mjs', 'src/links/ssh-config.ts', 'src/links/update.ts', 'src/rpc/machines/rpc.ts', 'src/sessions/machine-flow.ts', 'src/this-machine.ts'] },
  { id: 'preferences', home: 'src/preferences/', files: ['src/links/hub-settings.ts', 'src/rpc/preferences/rpc.ts', 'src/sessions/opened-settings.ts', 'src/sessions/preferences-coverage.ts', 'src/sessions/preferences-flow.ts', 'src/sessions/ui-preferences.ts', 'src/themes.ts'] },
  { id: 'updates', home: 'src/updates/', files: ['src/agent-versions.ts', 'src/keeper-control.ts', 'src/keeper-link.ts', 'src/lifecycle/update-ended.ts', 'src/lifecycle/update-resume.ts', 'src/lifecycle/update-stopped.ts', 'src/rpc/updates/rpc.ts', 'src/sessions/updates-asked.ts', 'src/update-apply.ts', 'src/update-switches.ts', 'src/updates-machine.ts', 'src/updates.ts'] },
  { id: 'usage', home: 'src/usage/', files: ['src/rpc/usage/rpc.ts','src/sessions/cache-cost.ts', 'src/sessions/cache-ledger.ts', 'src/sessions/usage-history.ts', 'src/sessions/usage-recorder.ts'] },
  { id: 'terminal', home: 'src/terminal/', files: ['src/dev-services/broker-pty.ts', 'src/dev-services/commands.ts', 'src/dev-services/pty-broker.mjs', 'src/dev-services/pty-slot.ts', 'src/dev-services/strays.ts', 'src/dev-services/terminal.ts', 'src/rpc/terminal/rpc.ts'] },
  { id: 'window', files: ['src/host-request-targets.ts', 'src/host-requests.ts', 'src/rpc.ts', 'src/rpc/declare.ts', 'src/rpc/host.ts', 'src/rpc/method-rights-doc.ts', 'src/rpc/routes-doc.ts', 'src/rpc/tools.ts', 'src/rpc/window.ts', 'src/sessions/window-rpc.ts', 'src/ui-crash-log.ts'] },
  { id: 'mcp', home: 'src/tools/', files: ['src/adapters/contract/centralu-tools.ts'] },
  // The tests that start the whole host take the assembly through its test builder only, so no coupling hides in a test
  { id: 'assembly', testDoor: ['src/host-session-manager.ts'], files: ['src/host-session-manager.ts', 'src/main.ts', 'src/sessions/manager.ts'] },
]

/** The modules whose front door (and, for a sub-module, its siblings' reach) is an error: each one at its step in the plan */
export const STRICT = []

/** The base modules whose reach into a module (base-blind-to-modules, store-blind-to-modules) is an error */
export const BLIND = []

const CODE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/
const TEST = /\.test(?:-helpers)?\.[cm]?tsx?$/

/** A code file of the host: what a module holds */
export const isHostCode = (path) => path.startsWith(HOST) && /^(?:src|app-runtime\/src)\//.test(path.slice(HOST.length)) && CODE.test(path) && !path.endsWith('.d.ts')
export const isTest = (path) => TEST.test(path)
/** `src/a/x` for `src/a/x.ts`, its tests `x.test.ts` and helpers `x.test-helpers.ts` */
export const stemOf = (path) => path.replace(TEST, '').replace(CODE, '')
/** The folders a module holds (relative to HOST) */
export const foldersOf = (m) => [...(m.home ? [m.home] : []), ...(m.also ?? [])]

/** The questions the rules and the move script ask of a module list: this repository's below, a test's own */
export function moduleMap({ modules, strict = [], blind = [] }) {
  const byId = new Map(modules.map((m) => [m.id, m]))
  const named = new Map(modules.flatMap((m) => (m.files ?? []).map((f) => [stemOf(f), m.id])))
  /** The module a repository path is in, or null outside the host's code */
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
  /** The module a sub-module folds into, or null for a top module */
  function parentOf(id) {
    const cut = id.lastIndexOf('/')
    return cut > 0 && byId.has(id.slice(0, cut)) ? id.slice(0, cut) : null
  }
  /** The repository paths other modules may take: the home's port.ts and index.ts, and for tests the test door */
  function doorOf(id, forTests = false) {
    const m = byId.get(id)
    const door = m?.home ? [`${m.home}port.ts`, `${m.home}index.ts`] : []
    return [...door, ...(forTests ? (m?.testDoor ?? []) : [])].map((p) => HOST + p)
  }
  return { modules, byId, strict, blind, moduleOf, parentOf, doorOf }
}

export const MAP = moduleMap({ modules: MODULES, strict: STRICT, blind: BLIND })
