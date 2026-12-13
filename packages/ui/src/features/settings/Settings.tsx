import { TrustProjectButton } from '../project/TrustCard.jsx'
import { usePresence } from '../../components/presence.js'
import { useEffect, useRef, useState } from 'react'
import { errorMessage, MAX_AGENT_DEPTH, MAX_AUTO_COMPACT_SHARE, MAX_NUDGE_SHARE, MIN_AUTO_COMPACT_SHARE, MIN_IDLE_COMPACT_SHARE, MIN_NUDGE_SECOND, MIN_NUDGE_SHARE, NUDGE_MARGIN, agentDepthOf, autoCompactOf, hubAutoOf, notifyPolicyOf, nudgeShares, type ToolName, type ToolStatus, type UiPreferencesPatch } from '@cc/protocol/client'
import { appKeyOf, explainGridSpan, type NotifyPolicy } from '@cc/core'
import { useStore } from '../../store/store.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useMachineName, useTools } from '../../store/selectors.js'
import { useShortcut } from '../../app/shortcut.js'
import { isPlainEscape } from '../../app/keys.js'
import { useDialogFocus } from '../../components/dialogFocus.js'
import { Kbd } from '../../components/primitives.jsx'
import { useLoad } from '../../app/useLoad.js'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { InlineConfirm } from '../../components/InlineConfirm.jsx'
import { Modal } from '../../components/Modal.jsx'
import { Button } from '../../components/Button.jsx'
import { useFocusReturn } from '../../components/focusReturn.js'
import { useAppCatalog, type ExternalCatalogApp } from '../../store/app-catalog.js'
import { projectLabelOf } from '../../store/names.js'
import { AppSecrets, missingSecrets } from '../pinned-app/AppSecrets.jsx'
import { SpanButton } from '../../components/SpanPicker.jsx'
import { Segmented } from '../../components/Segmented.jsx'
import { RunsHereLine } from './AppSwitchLines.jsx'
import { Fold } from '../../components/Fold.jsx'
import {
  AppIcon,
  BackgroundIcon,
  BellIcon,
  BranchIcon,
  ContrastIcon,
  CrownIcon,
  MonitorIcon,
  ShieldIcon,
  ArchiveIcon,
} from '../../components/icons.jsx'
import { SettingsCard, SettingsEmpty, SettingsGroup, SettingsNav, SettingsPage, SettingsRow } from './SettingsLayout.jsx'
import { ArchiveSection } from './ArchiveSection.jsx'
import { DevTabsSection } from './DevTabsSection.jsx'
import { SettingToggle } from './SettingToggle.jsx'
import { GrantList } from './GrantList.jsx'
import { ThemeSection } from './ThemeSection.jsx'
import { TypographySection } from './TypographySection.jsx'
import { AgentCliUpdates, UpdatesSection } from './UpdatesSection.jsx'
import { SleepSection } from './SleepSection.jsx'
import { AutoContinueSection } from './AutoContinueSection.jsx'
import { MachinesSection } from './MachinesSection.jsx'
import { AgentModelsSection } from './AgentModelsSection.jsx'
import type { BackgroundPort } from '@cc/platform/ports'

type Rule = {
  id: number
  scope: string
  matcher: string
  decision: string
  createdAt: number
  projectId?: string | null
  sessionId?: string | null
}

function RuleOwner({ rule }: { rule: Rule }) {
  const name = useStore((s) =>
    rule.scope === 'project'
      ? rule.projectId
        ? (s.projects[rule.projectId]?.name ?? null)
        : null
      : rule.sessionId
        ? (s.sessions[rule.sessionId]?.name ?? null)
        : null,
  )
  const known = rule.scope === 'project' ? rule.projectId : rule.sessionId
  if (!known) return null
  return (
    <span className="min-w-0 truncate text-2xs text-ink-muted" data-testid={`rule-owner-${rule.id}`}>
      {name ?? (rule.scope === 'project' ? 'removed project' : 'removed session')}
    </span>
  )
}

const CATEGORIES = [
  { id: 'assistant', label: 'Assistant', Icon: CrownIcon },
  { id: 'agents', label: 'Agents', Icon: BranchIcon },
  { id: 'apps', label: 'Apps', Icon: AppIcon },
  { id: 'notifications', label: 'Notifications', Icon: BellIcon },
  { id: 'background', label: 'Background & updates', Icon: BackgroundIcon },
  { id: 'machines', label: 'Machines', Icon: MonitorIcon },
  { id: 'appearance', label: 'Appearance', Icon: ContrastIcon },
  { id: 'permissions', label: 'Permissions', Icon: ShieldIcon },
  { id: 'archive', label: 'Archive', Icon: ArchiveIcon },
] as const

type Category = (typeof CATEGORIES)[number]['id']

const categoryOf = (id: string | undefined): Category | null => CATEGORIES.find((c) => c.id === id)?.id ?? null

export function Settings() {
  const open = useStore((s) => s.settingsOpen)
  const toggle = useStore((s) => s.toggleSettings)
  const policy = useStore((s) => notifyPolicyOf(s.prefs))
  const setPolicy = useStore((s) => s.setNotifyPolicy)
  const platform = usePlatform()
  const [category, setCategory] = useState<Category>('notifications')
  const request = useStore((s) => s.settingsRequest)
  useEffect(() => {
    const asked = categoryOf(request?.category)
    if (asked) setCategory(asked)
  }, [request])

  const rules = useLoad(() => (open ? platform.rules.list() : null), [open, platform])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => isPlainEscape(e) && toggle(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, toggle])

  const panelRef = useRef<HTMLDivElement>(null)
  useFocusReturn(open, panelRef)
  const dialog = useDialogFocus(panelRef, open)

  const { shown, leaving } = usePresence(open)
  if (!shown) return null

  return (
    <div
      className={`absolute inset-0 z-40 flex items-start justify-center bg-scrim pt-[calc(8vh/var(--text-zoom))] backdrop-blur-[2px] ${
        leaving ? 'cc-fade-out pointer-events-none' : 'cc-fade'
      }`}
      onClick={() => toggle(false)}
      data-testid="settings"
      inert={leaving}
    >
      <div
        ref={panelRef}
        {...dialog}
        className={`flex h-[min(680px,calc(82vh/var(--text-zoom)))] w-[800px] max-w-[calc(92vw/var(--text-zoom))] flex-col overflow-hidden rounded-lg border border-line bg-surface-side shadow-(--shadow-modal) outline-none ${
          leaving ? 'cc-drop-out' : 'cc-drop'
        }`}
        onClick={(e) => e.stopPropagation()}
        data-testid="settings-panel"
      >
        <header className="flex items-center gap-2 border-b border-line py-2.5 pl-4 pr-3">
          <h2 className="text-md font-medium text-ink">Settings</h2>
          <span className="ml-auto flex items-center gap-1.5 text-2xs text-ink-faint">
            <Kbd>esc</Kbd> Close
          </span>
        </header>

        <div className="flex min-h-0 flex-1">
          <SettingsNav categories={CATEGORIES} current={category} onPick={setCategory} />

          <div className="min-h-0 flex-1 overflow-y-auto px-7 pb-8 pt-6" data-testid="settings-pane">
            {category === 'assistant' && <AssistantSettings />}
            {category === 'agents' && <AgentLimits />}
            {category === 'apps' && <AppsSettings />}
            {category === 'notifications' && (
              <SettingsPage title="Notifications" lead="Notifications are the only way to force attention, so use them sparingly.">
                <SettingsGroup title="Notify me">
                  {(
                    [
                      ['approval', 'Awaiting approval', 'When an agent is blocked'],
                      ['done', 'A session finishes out of sight', null],
                      ['whenFocused', 'Notify even when the app is focused', null],
                      ['sound', 'Play a sound', 'The one signal that reaches the next room'],
                    ] as [keyof NotifyPolicy, string, string | null][]
                  ).map(([key, label, hint]) => (
                    <SettingToggle
                      key={key}
                      checked={policy[key]}
                      onChange={(on) => setPolicy({ ...policy, [key]: on })}
                      label={label}
                      hint={hint ?? undefined}
                      testId={`notify-${key}`}
                    />
                  ))}
                </SettingsGroup>
              </SettingsPage>
            )}

            {category === 'background' && (
              <SettingsPage
                title="Background & updates"
                lead="What happens to your agents when you quit or leave them idle, and which version is running."
              >
                <SettingsGroup title="Agents">
                  {platform.background && <BackgroundSection port={platform.background} />}
                  {!platform.background && platform.capabilities.servesHost && (
                    <SettingsEmpty testId="settings-background-serve">
                      On this computer, closing the window leaves agents running: the host runs as centralu serve. Quit
                      completely stops it, with the link a hub has to this computer.
                    </SettingsEmpty>
                  )}
                  <SleepSection first={!platform.background} />
                  <AutoContinueSection />
                </SettingsGroup>
                <UpdatesSection />
                <AgentCliUpdates />
              </SettingsPage>
            )}

            {category === 'machines' && <MachinesSection onOpenCategory={setCategory} />}

            {category === 'appearance' && <AppearanceSection />}

            {category === 'permissions' && (
              <SettingsPage title="Permissions" lead="Answers you gave once and can take back here.">
                <SettingsGroup
                  title="Always-allow rules"
                  hint={
                    <>
                      Pressing <Kbd>a</Kbd> on an approval adds a rule here. Delete any of them anytime.
                    </>
                  }
                >
                  <GrantList
                    load={rules}
                    keyOf={(r) => String(r.id)}
                    row={(r) => (
                      <>
                        <code className="truncate font-mono text-sm text-ink">{r.matcher}</code>
                        <span className="shrink-0 text-2xs text-ink-faint">
                          {r.scope === 'project' ? 'Project' : 'Session'}
                        </span>
                        <RuleOwner rule={r} />
                      </>
                    )}
                    dateOf={(r) => r.createdAt}
                    action={{ label: 'Delete', failed: 'Could not delete it', testId: (r) => `delete-rule-${r.id}`, run: (r) => platform.rules.remove(r.id) }}
                    what="the rules"
                    empty="No saved rules"
                    testIds={{ list: 'rules-list', empty: 'rules-empty', failed: 'rules-failed', error: 'rules-error' }}
                  />
                </SettingsGroup>
                <DevTabsSection />
              </SettingsPage>
            )}

            {category === 'archive' && <ArchiveSection />}
          </div>
        </div>
      </div>
    </div>
  )
}

function AppsSettings() {
  const catalog = useAppCatalog()
  const projects = useStore((s) => s.projects)
  const projectIds = Object.keys(catalog.byProject)
  return (
    <SettingsPage
      testId="settings-apps"
      title="Apps"
      lead="Apps found in your projects and your own apps folder, and how each one is doing."
    >
      {catalog.external.length === 0 && (
        <SettingsCard>
          <SettingsEmpty testId="settings-apps-empty">No apps yet.</SettingsEmpty>
        </SettingsCard>
      )}
      {catalog.external.length > 0 && (
        <div className="space-y-6" data-testid="settings-external-apps">
          {projectIds.map((pid) => (
            <SettingsGroup key={pid} title={projectLabelOf(projects, pid)}>
              <ul className="divide-y divide-line">
                {catalog.byProject[pid]!.map((a) => (
                  <ExternalAppRow key={a.key} app={a} />
                ))}
              </ul>
            </SettingsGroup>
          ))}
          {catalog.user.length > 0 && (
            <SettingsGroup title="Other apps">
              <ul className="divide-y divide-line">
                {catalog.user.map((a) => (
                  <ExternalAppRow key={a.key} app={a} />
                ))}
              </ul>
            </SettingsGroup>
          )}
          {Object.keys(catalog.byMachine).map((machine) => (
            <MachineAppsGroup key={machine} machine={machine} apps={catalog.byMachine[machine]!} />
          ))}
        </div>
      )}
    </SettingsPage>
  )
}

function MachineAppsGroup({ machine, apps }: { machine: string; apps: ExternalCatalogApp[] }) {
  const name = useMachineName(machine)
  return (
    <SettingsGroup testId={`settings-machine-apps-${machine}`} title={`${name}’s apps`}>
      <ul className="divide-y divide-line">
        {apps.map((a) => (
          <ExternalAppRow key={a.key} app={a} />
        ))}
      </ul>
    </SettingsGroup>
  )
}

function ExternalAppRow({ app }: { app: ExternalCatalogApp }) {
  const { status } = app
  const stopApp = useStore((s) => s.stopApp)
  const busy = app.info.status === 'running' ? (app.info.busy ?? null) : null
  const removeUserApp = useStore((s) => s.removeUserApp)
  const [confirming, setConfirming] = useState(false)
  const [removing, setRemoving] = useState(false)
  const machineName = useMachineName(app.projectId === null ? app.info.machine : null)
  const [reason, setReason] = useState(status.reason)
  if (status.reason !== null && status.reason !== reason) setReason(status.reason)
  return (
    <li className="px-4 py-3" data-testid={`external-app-${app.key}`} data-status={app.info.status}>
      <div className="flex items-center gap-2 text-sm text-ink">
        <span className="truncate">{app.title}</span>
        <span className="readout text-2xs text-ink-faint">{app.appId}</span>
        <span
          key={status.label}
          className={`readout cc-setup-swap ml-auto shrink-0 text-2xs ${status.tone === 'alert' ? 'text-ink' : 'text-ink-faint'}`}
          data-testid="external-app-status"
        >
          {status.label}
        </span>
      </div>
      {busy && (
        <div className="mt-1 flex items-center gap-2 text-xs text-ink-muted" data-testid="external-app-busy">
          <span className="min-w-0 truncate">Running: {busy}</span>
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={() => void stopApp({ key: app.key, appId: app.appId, projectId: app.projectId, machine: app.info.machine ?? null })}
            data-testid="external-app-stop"
          >
            Stop
          </Button>
        </div>
      )}
      <Fold open={status.reason !== null}>
        <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-body text-ink-muted" data-testid="external-app-reason">
          {status.reason ?? reason}
        </p>
      </Fold>
      {app.info.status === 'untrusted' && app.projectId && (
        <TrustProjectButton projectId={app.projectId} testId="external-app-trust" className="mt-1.5" />
      )}
      <SecretsLine app={app} />
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 empty:hidden">
        <RunsHereLine app={app} />
        <GridSpanLine app={app} />
        {app.projectId === null && !confirming && (
          <Button variant="ghost" size="sm" className="-ml-2" onClick={() => setConfirming(true)} data-testid="external-app-remove">
            Remove…
          </Button>
        )}
      </div>
      {app.projectId === null &&
        (confirming ? (
          <InlineConfirm
            text={
              machineName
                ? `Remove ${app.title} from ${machineName}? Its folder is set aside there, not deleted, and agents there lose its tools. Its run records stay. Apps on this computer are not touched.`
                : `Remove ${app.title}? Its folder is set aside, not deleted, and agents lose its tools. Its run records stay.`
            }
            yesLabel="Remove"
            busy={removing}
            onYes={() => {
              setRemoving(true)
              void removeUserApp(app.appId, app.info.machine).then((ok) => {
                if (ok) return
                setRemoving(false)
                setConfirming(false)
              })
            }}
            onNo={() => setConfirming(false)}
            testId="external-app-remove-confirm"
            yesTestId="external-app-remove-yes"
            noTestId="external-app-remove-cancel"
          />
        ) : null)}
    </li>
  )
}

function GridSpanLine({ app }: { app: ExternalCatalogApp }) {
  const setting = useStore((s) => s.appSpans[appKeyOf(app.projectId, app.appId, app.info.machine)])
  const setAppSpan = useStore((s) => s.setAppSpan)
  if (!app.info.home) return null
  const current = explainGridSpan(undefined, setting, app.info.span)
  const fallback = explainGridSpan(undefined, undefined, app.info.span)
  return (
    <div className="flex items-center gap-2 text-xs text-ink-faint">
      <span>Size on the grid</span>
      <SpanButton
        value={current.span}
        chosen={current.from === 'setting'}
        fallback={{ span: fallback.span, label: fallback.from === 'app' ? 'as the app recommends' : 'one cell' }}
        onPick={(span) => setAppSpan(app.projectId, app.appId, span, app.info.machine)}
        testId="external-app-span"
        title="Panel size in grid cells"
      />
    </div>
  )
}

function SecretsLine({ app }: { app: ExternalCatalogApp }) {
  const [open, setOpen] = useState(false)
  const count = app.info.secrets?.length ?? 0
  if (count === 0) return null
  const missing = missingSecrets(app)
  return (
    <div className="mt-1.5">
      <button
        type="button"
        className={`-ml-1 rounded-md px-1 py-0.5 text-xs transition-colors hover:text-ink ${missing ? 'text-ink' : 'text-ink-faint'}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        data-testid="external-app-secrets-toggle"
      >
        {missing ? `Secrets · ${missing} of ${count} missing` : `Secrets · ${count} set`}
      </button>
      {open && (
        <div className="mt-1.5">
          <AppSecrets app={app} />
        </div>
      )}
    </div>
  )
}

export function AssistantSkills() {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const loaded = useLoad(() => platform.agents.assistantSkills(), [platform])
  const skills = loaded.data?.skills ?? []
  const load = () => void loaded.reload()

  if (skills.length === 0 && loaded.error === null) return null
  return (
    <SettingsGroup testId="assistant-skills" title="Approved skills" hint="Deleting one takes it out of the Assistant's prompt at once.">
      {loaded.error !== null && (
        <div className="px-4 py-3">
          <LoadFailed what="the approved skills" error={loaded.error} onRetry={load} testId="assistant-skills-failed" />
        </div>
      )}
      {skills.map((s) => (
        <div key={s.name} className="px-4 py-3" data-testid={`assistant-skill-${s.name}`}>
          <div className="flex items-center gap-2">
            <span className="readout min-w-0 truncate text-sm text-ink">{s.name}</span>
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto shrink-0"
              data-testid={`delete-skill-${s.name}`}
              onClick={() => {
                void platform.agents
                  .deleteAssistantSkill(s.name)
                  .then(load)
                  .catch((e: unknown) => setToast(errorMessage(e)))
              }}
            >
              Delete
            </Button>
          </div>
          <pre className="mt-1.5 max-h-32 overflow-y-auto whitespace-pre-wrap break-words font-sans text-xs leading-body text-ink-muted">
            {s.content}
          </pre>
        </div>
      ))}
    </SettingsGroup>
  )
}

function AssistantSettings() {
  const platform = usePlatform()
  const assistantId = useStore((s) => s.assistantId)
  const live = useStore((s) => (s.assistantId ? s.sessions[s.assistantId]?.tool : undefined))
  const chosen = useStore((s) => s.assistantTool)
  const chooseTool = useStore((s) => s.chooseAssistantTool)
  const peek = useLoad(() => platform.agents.assistantPeek(), [platform], [assistantId])
  const [asking, setAsking] = useState<ToolStatus | null>(null)
  const tools = useTools()

  const current = live ?? peek.data?.tool ?? chosen ?? (tools[0]?.name ?? null)

  const apply = async (tool: ToolName) => {
    if (await chooseTool(tool)) await peek.reload()
  }

  return (
    <SettingsPage
      testId="settings-assistant"
      title="Assistant"
      lead="The one session that belongs to the app rather than a project."
    >
      {peek.error && !assistantId && (
        <LoadFailed what="the Assistant" error={peek.error} onRetry={() => void peek.reload()} testId="assistant-peek-failed" />
      )}
      <SettingsGroup title="Agent">
        <SettingsRow
          label="Runs on"
          hint="Pick which agent it runs on. Switching asks first."
          control={
            <Segmented
              label="Assistant agent"
              value={current}
              size="sm"
              onChange={(name) => {
                const picked = tools.find((t) => t.name === name)
                if (picked) setAsking(picked)
              }}
              options={tools.map((t) => ({ value: t.name, label: t.label, testId: `assistant-tool-${t.name}` }))}
            />
          }
        />
      </SettingsGroup>

      <AssistantSkills />

      {asking && (
        <Modal onClose={() => setAsking(null)} testId="assistant-switch-confirm">
          <div className="w-[380px] max-w-[calc(92vw/var(--text-zoom))] rounded-lg border border-line bg-surface-side p-4">
            <h2 className="text-md font-medium text-ink">
              Run the Assistant on {asking.label}?
            </h2>
            <p className="mt-2 text-sm leading-body text-ink-muted">
              The current agent process ends and a new one starts.{' '}
              <b className="text-ink">Details it remembers may be lost</b> — each tool keeps its
              own memory, and none of it carries over.
            </p>
            <p className="mt-1.5 text-sm leading-body text-ink-faint">
              Your transcript stays here. The new agent is handed a <b className="text-ink-muted">summary</b> of
              your recent turns, so it knows what you were discussing — but not every detail of it.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                className="rounded-md px-2 py-1 text-sm text-ink-faint hover:text-ink"
                onClick={() => setAsking(null)}
                data-testid="assistant-switch-cancel"
              >
                Cancel
              </button>
              <Button
                variant="secondary"
                size="md"
                onClick={() => {
                  void apply(asking.name)
                  setAsking(null)
                }}
                data-testid="assistant-switch-confirm-btn"
              >
                Switch
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </SettingsPage>
  )
}

function AgentLimits() {
  const depth = useStore((s) => agentDepthOf(s.prefs))
  const setPrefs = useStore((s) => s.setPrefs)
  return (
    <SettingsPage
      title="Agents"
      lead="How the agents a session starts behave, for every session, the Assistant's included."
    >
      <SettingsGroup title="Limits">
        <SettingsRow
          label={<label htmlFor="settings-agent-depth">How deep agents may start agents</label>}
          hint="At 1, only the sessions you start can start agents; each step lets the agents below do the same. Auto stays within it."
          control={
            <>
              <input
                id="settings-agent-depth"
                type="range"
                min={1}
                max={MAX_AGENT_DEPTH}
                step={1}
                className="w-24 accent-ink-muted"
                data-testid="settings-agent-depth"
                value={depth}
                onChange={(e) => void setPrefs({ agentDepth: Number(e.target.value) })}
              />
              <span className="readout w-3 text-sm text-ink" data-testid="settings-agent-depth-value" aria-hidden>
                {depth}
              </span>
            </>
          }
        />
      </SettingsGroup>
      <AgentModelsSection />
      <HubAutoSwitch />
      <AutoCompactSetting setPrefs={setPrefs} />
    </SettingsPage>
  )
}

function HubAutoSwitch() {
  const on = useStore((s) => hubAutoOf(s.prefs))
  const setPrefs = useStore((s) => s.setPrefs)
  return (
    <SettingsGroup title="Linked computers">
      <SettingToggle
        checked={on}
        onChange={(next) => setPrefs({ hubAuto: next })}
        label="Allow auto from a linked computer"
        testId="settings-hub-auto"
        hint={
          <>
            When a computer that links to this one starts an agent here from a session running under auto, the agent
            runs under auto here too, and that computer does not ask you first. Off, it runs under Ask here and
            that computer asks you each time.
          </>
        }
      />
    </SettingsGroup>
  )
}

function AutoCompactSetting({ setPrefs }: { setPrefs: (patch: UiPreferencesPatch) => Promise<void> }) {
  const setting = useStore((s) => autoCompactOf(s.prefs))
  const { controlled, share, idleShare, nudge } = setting
  const percent = Math.round(share * 100)
  const idlePercent = Math.round(idleShare * 100)
  const { first, second } = nudgeShares(setting)
  const firstPercent = Math.round(first * 100)
  const secondPercent = Math.round(second * 100)
  const secondMax = Math.min(Math.round(MAX_NUDGE_SHARE * 100), percent - Math.round(NUDGE_MARGIN * 100))
  return (
    <SettingsGroup title="Compaction">
      <SettingToggle
        checked={controlled}
        onChange={(next) => setPrefs({ autoCompact: { controlled: next } })}
        label="Let Centralu set when agents compact"
        testId="settings-auto-compact"
        hint={
          <>
            Agents compact their conversation by themselves at a share of the model&apos;s window, for Claude and Codex
            alike. Off, Centralu passes nothing and each agent&apos;s own settings decide. On, Centralu also turns auto
            compact on for Claude if you turned it off in your own Claude settings. A running session takes a change when
            its process next starts; a model Centralu has not read a window from yet takes it from its second start.
            Claude never compacts before 67,000 tokens. Separately, Centralu compacts a session that has been at rest for 10
            minutes once it is over the resting share below and over 100,000 tokens (never one waiting for you or running
            background work), so the next turn starts small. Linked computers are told this setting when they connect and when
            it changes; one from before it applies nothing.
          </>
        }
      />
      {controlled && (
        <SettingsRow
          label={<label htmlFor="settings-auto-compact-share">Compact at</label>}
          control={
            <>
              <input
                id="settings-auto-compact-share"
                type="range"
                min={Math.round(MIN_AUTO_COMPACT_SHARE * 100)}
                max={Math.round(MAX_AUTO_COMPACT_SHARE * 100)}
                step={5}
                className="w-32 accent-ink-muted"
                data-testid="settings-auto-compact-share"
                value={percent}
                onChange={(e) => void setPrefs({ autoCompact: { share: Number(e.target.value) / 100 } })}
              />
              <span className="readout w-28 text-sm text-ink" data-testid="settings-auto-compact-share-value" aria-hidden>
                {percent}% of the window
              </span>
            </>
          }
        />
      )}
      {controlled && (
        <SettingsRow
          label={<label htmlFor="settings-auto-compact-idle-share">Compact a resting session over</label>}
          control={
            <>
              <input
                id="settings-auto-compact-idle-share"
                type="range"
                min={Math.round(MIN_IDLE_COMPACT_SHARE * 100)}
                max={Math.round(MAX_AUTO_COMPACT_SHARE * 100)}
                step={5}
                className="w-32 accent-ink-muted"
                data-testid="settings-auto-compact-idle-share"
                value={idlePercent}
                onChange={(e) => void setPrefs({ autoCompact: { idleShare: Number(e.target.value) / 100 } })}
              />
              <span className="readout w-28 text-sm text-ink" data-testid="settings-auto-compact-idle-share-value" aria-hidden>
                {idlePercent}% of the window
              </span>
            </>
          }
        />
      )}
      {controlled && (
        <SettingToggle
          checked={nudge}
          onChange={(next) => setPrefs({ autoCompact: { nudge: next } })}
          label="Remind a growing session to compact"
          testId="settings-auto-compact-nudge"
          hint={
            <>
              When a session&apos;s context passes the first share, Centralu tells it once, quietly with its next message or
              tool result, to call compact_self when the step it is on is done, with its next step as the prompt it continues with; it tells it once more at the second share,
              which stays below the share agents compact at, where the compaction would come in the middle of work. It
              never starts or interrupts a turn, and starts again after the session compacts. Only sessions that have
              compact_self, and over 100,000 tokens.
            </>
          }
        />
      )}
      {controlled && nudge && (
        <SettingsRow
          label={<label htmlFor="settings-auto-compact-nudge-first">First reminder at</label>}
          control={
            <>
              <input
                id="settings-auto-compact-nudge-first"
                type="range"
                min={Math.round(MIN_NUDGE_SHARE * 100)}
                max={Math.max(Math.round(MIN_NUDGE_SHARE * 100), secondPercent - Math.round(NUDGE_MARGIN * 100))}
                step={5}
                className="w-32 accent-ink-muted"
                data-testid="settings-auto-compact-nudge-first"
                value={firstPercent}
                onChange={(e) => void setPrefs({ autoCompact: { nudgeFirst: Number(e.target.value) / 100 } })}
              />
              <span className="readout w-28 text-sm text-ink" data-testid="settings-auto-compact-nudge-first-value" aria-hidden>
                {firstPercent}% of the window
              </span>
            </>
          }
        />
      )}
      {controlled && nudge && (
        <SettingsRow
          label={<label htmlFor="settings-auto-compact-nudge-second">Second reminder at</label>}
          control={
            <>
              <input
                id="settings-auto-compact-nudge-second"
                type="range"
                min={Math.min(secondMax, Math.max(Math.round(MIN_NUDGE_SECOND * 100), firstPercent + Math.round(NUDGE_MARGIN * 100)))}
                max={secondMax}
                step={5}
                className="w-32 accent-ink-muted"
                data-testid="settings-auto-compact-nudge-second"
                value={secondPercent}
                onChange={(e) => void setPrefs({ autoCompact: { nudgeSecond: Number(e.target.value) / 100 } })}
              />
              <span className="readout w-28 text-sm text-ink" data-testid="settings-auto-compact-nudge-second-value" aria-hidden>
                {secondPercent}% of the window
              </span>
            </>
          }
        />
      )}
    </SettingsGroup>
  )
}

function AppearanceSection() {
  const modEnter = useStore((s) => s.prefs.sendWithModifierEnter)
  const setPrefs = useStore((s) => s.setPrefs)
  const sc = useShortcut()
  return (
    <SettingsPage title="Appearance" lead="The theme, the text, and how the message box behaves.">
      <ThemeSection />
      <TypographySection />

      <SettingsGroup title="Message box">
        <SettingToggle
          checked={modEnter}
          onChange={(on) => setPrefs({ sendWithModifierEnter: on })}
          label={<>Send with {sc('mod', 'Enter')}</>}
          hint="Enter then writes a new line instead of sending, for prompts that run to several paragraphs. Shift+Enter writes a new line either way."
          testId="settings-send-with-mod-enter"
        />
      </SettingsGroup>
    </SettingsPage>
  )
}

function BackgroundSection({ port }: { port: BackgroundPort }) {
  const read = useLoad(() => port.get(), [port])
  const [saved, setSaved] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const on = saved ?? read.data ?? null

  return (
    <section data-testid="settings-background">
      <SettingToggle
        checked={on ?? false}
        disabled={on === null}
        onChange={(next) => {
          setError(null)
          return port
            .set(next)
            .then(setSaved)
            .catch((err: unknown) => setError(errorMessage(err)))
        }}
        label="Keep agents running after Centralu quits"
        hint="Closing the window leaves the agent host and its running sessions going."
        more={
          <>
            Opening Centralu again picks them up where they are, waiting approvals included. Off, quitting is always Quit
            completely and stops them. To stop everything anyway, choose <span className="text-ink-muted">Quit completely</span>{' '}
            when you quit: it also stops agents, terminals and running commands. With no window open and nothing running
            for 30 minutes, the background host stops by itself.
          </>
        }
        testId="settings-background-toggle"
      />
      {(error ?? read.error) && (
        <p className="-mt-1 px-4 pb-3 text-xs text-danger" data-testid="settings-background-error">
          {error ?? read.error}
        </p>
      )}
    </section>
  )
}
