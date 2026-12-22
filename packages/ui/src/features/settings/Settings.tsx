import { usePresence } from '../../components/presence.js'
import { useEffect, useRef, useState } from 'react'
import { notifyPolicyOf } from '@cc/protocol/client'
import type { NotifyPolicy } from '@cc/core'
import { useStore } from '../../store/store.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { isPlainEscape } from '../../app/keys.js'
import { useDialogFocus } from '../../components/dialogFocus.js'
import { Kbd } from '../../components/primitives.jsx'
import { useLoad } from '../../app/useLoad.js'
import { useFocusReturn } from '../../components/focusReturn.js'
import { INBOX_HOLDS } from '../../store/names.js'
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
import { SettingsEmpty, SettingsGroup, SettingsNav, SettingsPage } from './SettingsLayout.jsx'
import { ArchiveSection } from './ArchiveSection.jsx'
import { DevTabsSection } from './DevTabsSection.jsx'
import { SettingToggle } from './SettingToggle.jsx'
import { GrantList } from './GrantList.jsx'
import { AgentCliUpdates, UpdatesSection } from './UpdatesSection.jsx'
import { SleepSection } from './SleepSection.jsx'
import { AutoContinueSection } from './AutoContinueSection.jsx'
import { MachinesSection } from './MachinesSection.jsx'
import { AppsSettings } from './AppsPage.jsx'
import { AssistantSettings } from './AssistantPage.jsx'
import { AgentLimits } from './AgentsPage.jsx'
import { AppearanceSection } from './AppearancePage.jsx'
import { BackgroundSection } from './BackgroundPage.jsx'
import { RuleOwner } from './PermissionsPage.jsx'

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
                      ['approval', 'New mail in the Inbox', INBOX_HOLDS],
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
