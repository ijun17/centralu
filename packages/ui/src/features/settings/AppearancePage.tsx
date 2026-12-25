import { useStore } from '../../store/store.js'
import { useShortcut } from '../../app/shortcut.js'
import { SettingsGroup, SettingsPage } from './SettingsLayout.jsx'
import { SettingToggle } from './SettingToggle.jsx'
import { SidebarLayoutSection } from './SidebarLayoutSection.jsx'
import { ThemeSection } from './ThemeSection.jsx'
import { TypographySection } from './TypographySection.jsx'

export function AppearancePage() {
  const modEnter = useStore((s) => s.prefs.sendWithModifierEnter)
  const setPrefs = useStore((s) => s.setPrefs)
  const sc = useShortcut()
  return (
    <SettingsPage title="Appearance" lead="The theme, the text, and how the message box behaves.">
      <ThemeSection />
      <TypographySection />
      <SidebarLayoutSection />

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
