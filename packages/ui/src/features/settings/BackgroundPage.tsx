import { useState } from 'react'
import { errorMessage } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { SettingsEmpty, SettingsGroup, SettingsPage } from './SettingsLayout.jsx'
import { SettingToggle } from './SettingToggle.jsx'
import { SleepSection } from './SleepSection.jsx'
import { AutoContinueSection } from './AutoContinueSection.jsx'
import { AgentCliUpdates, UpdatesSection } from './UpdatesSection.jsx'
import type { BackgroundPort } from '@cc/platform/ports'

export function BackgroundPage() {
  const platform = usePlatform()
  return (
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
