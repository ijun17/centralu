import { notifyPolicyOf } from '@cc/protocol/client'
import type { NotifyPolicy } from '@cc/core'
import { useStore } from '../../store/store.js'
import { INBOX_HOLDS } from '../../store/names.js'
import { SettingsGroup, SettingsPage } from './SettingsLayout.jsx'
import { SettingToggle } from './SettingToggle.jsx'

export function NotificationsPage() {
  const policy = useStore((s) => notifyPolicyOf(s.prefs))
  const setPolicy = useStore((s) => s.setNotifyPolicy)
  return (
    <SettingsPage title="Notifications" lead="Notifications are the only way to force attention, so use them sparingly.">
      <SettingsGroup title="Notify me">
        {(
          [
            ['approval', 'Something waits for you', `${INBOX_HOLDS}, and requests from programs`],
            ['whenFocused', 'Notify even when Centralu is focused', null],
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
  )
}
