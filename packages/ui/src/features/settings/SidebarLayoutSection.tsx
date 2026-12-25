import { useMemo } from 'react'
import { readSidebarLayout } from '@cc/protocol/sidebar-layout'
import { Button } from '../../components/Button.jsx'
import { useStore } from '../../store/store.js'
import { SettingsGroup, SettingsRow } from './SettingsLayout.jsx'

export function SidebarLayoutSection() {
  const now = useStore((s) => s.prefs.sidebarLayout?.now ?? null)
  const before = useStore((s) => s.prefs.sidebarLayout?.before ?? null)
  const setPrefs = useStore((s) => s.setPrefs)
  const readable = useMemo(() => now === null || readSidebarLayout(now).ok, [now])
  const show = (next: string | null) => void setPrefs({ sidebarLayout: { now: next, before: now } })
  return (
    <SettingsGroup testId="settings-sidebar-layout" title="Sidebar" hint="Ask the Assistant for a sidebar of your own. It writes a layout, and the sidebar changes at once.">
      <SettingsRow
        label="Layout"
        hint={now === null ? "Centralu's own" : readable ? 'A layout the Assistant set' : "This version of Centralu cannot read the layout, so its own is shown."}
        control={
          <>
            {before !== null && (
              <Button size="sm" onClick={() => show(before)} data-testid="settings-sidebar-layout-back">
                Use the one before
              </Button>
            )}
            {now !== null && (
              <Button size="sm" onClick={() => show(null)} data-testid="settings-sidebar-layout-own">
                Use Centralu’s own
              </Button>
            )}
          </>
        }
      />
    </SettingsGroup>
  )
}
