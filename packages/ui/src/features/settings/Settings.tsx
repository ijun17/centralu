import { usePresence } from '../../components/presence.js'
import { useEffect, useRef, useState } from 'react'
import { useStore } from '../../store/store.js'
import { isPlainEscape } from '../../app/keys.js'
import { useDialogFocus } from '../../components/dialogFocus.js'
import { Kbd } from '../../components/primitives.jsx'
import { useFocusReturn } from '../../components/focusReturn.js'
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
import { SettingsNav } from './SettingsLayout.jsx'
import { ArchiveSection } from './ArchiveSection.jsx'
import { MachinesSection } from './MachinesSection.jsx'
import { AppsPage } from './AppsPage.jsx'
import { AssistantPage } from './AssistantPage.jsx'
import { AgentsPage } from './AgentsPage.jsx'
import { AppearancePage } from './AppearancePage.jsx'
import { BackgroundPage } from './BackgroundPage.jsx'
import { NotificationsPage } from './NotificationsPage.jsx'
import { PermissionsPage } from './PermissionsPage.jsx'

const CATEGORIES = [
  { id: 'assistant', label: 'Assistant', Icon: CrownIcon },
  { id: 'agents', label: 'Agents', Icon: BranchIcon },
  { id: 'apps', label: 'Mini apps', Icon: AppIcon },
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
  const [category, setCategory] = useState<Category>('notifications')
  const request = useStore((s) => s.settingsRequest)
  useEffect(() => {
    const asked = categoryOf(request?.category)
    if (asked) setCategory(asked)
  }, [request])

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
            {category === 'assistant' && <AssistantPage />}
            {category === 'agents' && <AgentsPage />}
            {category === 'apps' && <AppsPage />}
            {category === 'notifications' && <NotificationsPage />}
            {category === 'background' && <BackgroundPage />}
            {category === 'machines' && <MachinesSection onOpenCategory={setCategory} />}
            {category === 'appearance' && <AppearancePage />}
            {category === 'permissions' && <PermissionsPage />}
            {category === 'archive' && <ArchiveSection />}
          </div>
        </div>
      </div>
    </div>
  )
}
