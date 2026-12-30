import { autoContinueOf } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import { SettingToggle } from './SettingToggle.jsx'

export function AutoContinueSection() {
  const limit = useStore((s) => autoContinueOf(s.prefs).limit)
  const network = useStore((s) => autoContinueOf(s.prefs).network)
  const setPrefs = (patch: { continueAfterLimit?: boolean; continueOnNetwork?: boolean }) => void useStore.getState().setPrefs(patch)
  return (
    <>
      <SettingToggle
        checked={limit}
        onChange={(next) => setPrefs({ continueAfterLimit: next })}
        label="Continue after a usage limit resets"
        testId="settings-continue-limit"
        hint="A turn your usage limit stopped goes on by itself when the limit resets. Off, it waits for you. Linked computers follow this setting."
      />
      <SettingToggle
        checked={network}
        onChange={(next) => setPrefs({ continueOnNetwork: next })}
        label="Continue when the network is back"
        testId="settings-continue-network"
        hint="A turn a network drop or a sleeping computer stopped goes on by itself once the network is back. Also continues when a tool is signed in again. Off, it waits for you. Linked computers follow this setting."
      />
    </>
  )
}
