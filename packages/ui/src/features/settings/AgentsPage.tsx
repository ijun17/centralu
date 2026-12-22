import { MAX_AGENT_DEPTH, MAX_AUTO_COMPACT_SHARE, MAX_NUDGE_SHARE, MIN_AUTO_COMPACT_SHARE, MIN_IDLE_COMPACT_SHARE, MIN_NUDGE_SECOND, MIN_NUDGE_SHARE, NUDGE_MARGIN, agentDepthOf, autoCompactOf, hubAutoOf, nudgeShares, type UiPreferencesPatch } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import { SettingsGroup, SettingsPage, SettingsRow } from './SettingsLayout.jsx'
import { SettingToggle } from './SettingToggle.jsx'
import { AgentModelsSection } from './AgentModelsSection.jsx'

export function AgentLimits() {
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
