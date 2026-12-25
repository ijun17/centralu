import { COMPACT_GROWTH_TOKENS, MAX_AGENT_DEPTH, MAX_AUTO_COMPACT_SHARE, MAX_NUDGE_SHARE, MIN_AUTO_COMPACT_SHARE, MIN_IDLE_COMPACT_SHARE, MIN_NUDGE_SECOND, MIN_NUDGE_SHARE, NUDGE_MARGIN, agentDepthOf, autoCompactOf, hubAutoOf, nudgeShares, type UiPreferencesPatch } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import { SettingsGroup, SettingsPage } from './SettingsLayout.jsx'
import { SettingSlider } from './SettingSlider.jsx'
import { SettingToggle } from './SettingToggle.jsx'
import { AgentModelsSection } from './AgentModelsSection.jsx'

const COMPACT_GROWTH = `${COMPACT_GROWTH_TOKENS.toLocaleString('en-US')} tokens`

export function AgentsPage() {
  const depth = useStore((s) => agentDepthOf(s.prefs))
  const setPrefs = useStore((s) => s.setPrefs)
  return (
    <SettingsPage
      title="Agents"
      lead="How the agents a session starts behave, for every session, the Assistant's included."
    >
      <SettingsGroup title="Limits">
        <SettingSlider
          label="How deep agents may start agents"
          hint="At 1, only the sessions you start can start agents; each step lets the agents below do the same. Auto stays within it."
          min={1}
          max={MAX_AGENT_DEPTH}
          step={1}
          value={depth}
          shown={String(depth)}
          onChange={(next) => void setPrefs({ agentDepth: next })}
          testId="settings-agent-depth"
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
            minutes once it is over the resting share below and has grown by {COMPACT_GROWTH} since its last compaction
            (never one waiting for you or running background work), so the next turn starts small. Linked computers are
            told this setting when they connect and when it changes; one from before it applies nothing.
          </>
        }
      />
      {controlled && (
        <SettingSlider
          label="Compact at"
          min={Math.round(MIN_AUTO_COMPACT_SHARE * 100)}
          max={Math.round(MAX_AUTO_COMPACT_SHARE * 100)}
          step={5}
          value={percent}
          shown={`${percent}% of the window`}
          onChange={(next) => void setPrefs({ autoCompact: { share: next / 100 } })}
          testId="settings-auto-compact-share"
        />
      )}
      {controlled && (
        <SettingSlider
          label="Compact a resting session over"
          min={Math.round(MIN_IDLE_COMPACT_SHARE * 100)}
          max={Math.round(MAX_AUTO_COMPACT_SHARE * 100)}
          step={5}
          value={idlePercent}
          shown={`${idlePercent}% of the window`}
          onChange={(next) => void setPrefs({ autoCompact: { idleShare: next / 100 } })}
          testId="settings-auto-compact-idle-share"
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
              tool result, to compact itself when the step it is on is done, with its next step as the prompt it continues with; it tells it once more at the second share,
              which stays below the share agents compact at, where the compaction would come in the middle of work. It
              never starts or interrupts a turn, and starts again after the session compacts. Only sessions that can
              compact themselves, once they have grown by {COMPACT_GROWTH} since their last compaction.
            </>
          }
        />
      )}
      {controlled && nudge && (
        <SettingSlider
          label="First reminder at"
          min={Math.round(MIN_NUDGE_SHARE * 100)}
          max={Math.max(Math.round(MIN_NUDGE_SHARE * 100), secondPercent - Math.round(NUDGE_MARGIN * 100))}
          step={5}
          value={firstPercent}
          shown={`${firstPercent}% of the window`}
          onChange={(next) => void setPrefs({ autoCompact: { nudgeFirst: next / 100 } })}
          testId="settings-auto-compact-nudge-first"
        />
      )}
      {controlled && nudge && (
        <SettingSlider
          label="Second reminder at"
          min={Math.min(secondMax, Math.max(Math.round(MIN_NUDGE_SECOND * 100), firstPercent + Math.round(NUDGE_MARGIN * 100)))}
          max={secondMax}
          step={5}
          value={secondPercent}
          shown={`${secondPercent}% of the window`}
          onChange={(next) => void setPrefs({ autoCompact: { nudgeSecond: next / 100 } })}
          testId="settings-auto-compact-nudge-second"
        />
      )}
    </SettingsGroup>
  )
}
