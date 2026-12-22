import { useEffect } from 'react'
import { APP_VERSION, UPDATE_AGENT_CLIS, applyOffer, installedUpdate } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import { toolMeta } from '../../store/selectors.js'
import { applyWords, updateStateText, useRelaunchCheck, useUpdateCheckWhileOpen } from './apply-update.js'
import { SettingToggle } from './SettingToggle.jsx'
import { Button } from '../../components/Button.jsx'
import { More, SettingsGroup, SettingsRow } from './SettingsLayout.jsx'

export function UpdatesSection() {
  const reportedUpdate = useStore((s) => s.update)
  const checkUpdate = useStore((s) => s.checkUpdate)
  useUpdateCheckWhileOpen()
  const setUpdateAuto = useStore((s) => s.setUpdateAuto)
  const setUpdateAutoApply = useStore((s) => s.setUpdateAutoApply)
  const applyUpdate = useStore((s) => s.applyUpdate)
  const applyUpdateNow = useStore((s) => s.applyUpdateNow)
  const relaunch = useRelaunchCheck()
  const update = installedUpdate(reportedUpdate, APP_VERSION, relaunch)
  const offer = update?.phase === 'restart_required' ? applyOffer(update, APP_VERSION, relaunch) : null
  const words = applyWords(relaunch)
  const automatic = update ? update.auto && update.autoApply === true : false
  const setAutomatic = async (on: boolean) => {
    await setUpdateAuto(on)
    await setUpdateAutoApply(on)
  }

  const current = update?.current ?? APP_VERSION
  const busy = update?.phase === 'checking' || update?.phase === 'updating' || update?.phase === 'waiting_for_npm'

  return (
    <SettingsGroup
      title="Centralu"
      hint={
        <>
          Centralu updates through npm, the same way it was installed.
          <More>
            Checking only asks the registry which version is newest. With automatic updates off, installing happens when
            you ask for it. {words.applying}
          </More>
        </>
      }
    >
      <SettingsRow
        label={<span data-testid="update-current">Running {current}</span>}
        hint={<span data-testid="update-state">{updateStateText(update, offer)}</span>}
        control={
          <>
            <Button variant="quiet" size="sm" data-testid="update-check-now" disabled={busy} onClick={() => void checkUpdate(true)}>
              Check now
            </Button>
            {update?.newer && update.latest && update.phase !== 'restart_required' && (
              <Button variant="secondary" size="sm" data-testid="update-apply" disabled={busy} onClick={() => void applyUpdate()}>
                Update to {update.latest}
              </Button>
            )}
            {offer?.kind === 'apply' && (
              <Button variant="secondary" size="sm" data-testid="update-apply-now-settings" onClick={() => void applyUpdateNow()}>
                Apply now
              </Button>
            )}
          </>
        }
      />

      <SettingToggle
        checked={automatic}
        disabled={update === null}
        onChange={setAutomatic}
        label="Automatic updates"
        hint={words.hint}
        more={
          <>
            It asks the public npm registry for one version number and nothing else: at startup, every six hours, and on
            focus if the last check is over an hour old. {words.more} If it cannot reach the registry, nothing happens and
            nothing interrupts you.
          </>
        }
        testId="update-auto"
      />
    </SettingsGroup>
  )
}

export function AgentCliUpdates() {
  const versions = useStore((s) => s.agentVersions)
  const tools = useStore((s) => s.tools)
  const setAutoApply = useStore((s) => s.setAgentAutoApply)
  const check = useStore((s) => s.checkAgentVersions)
  useEffect(() => {
    void check(false)
  }, [check])
  const installed = Object.entries(versions?.installed ?? {})
    .filter(([, v]) => v)
    .map(([tool, v]) => `${toolMeta(tools, tool).label} ${v}`)
  const notUpdated = Object.entries(versions?.notUpdated ?? {})
  return (
    <SettingsGroup testId="settings-agent-versions" title="Agent CLIs">
      <SettingsRow
        label={
          <span data-testid="agent-versions-installed">
            {versions === null ? 'Agent CLIs: not checked yet' : installed.length > 0 ? `Installed: ${installed.join(' · ')}` : 'No agent CLI version found'}
          </span>
        }
        hint={notUpdated.length > 0 && notUpdated.map(([tool, why]) => (
          <p key={tool} className="break-words" data-testid={`agent-versions-not-updated-${tool}`}>
            {toolMeta(tools, tool).label} was not updated: {why}
          </p>
        ))}
      />
      <SettingToggle
        checked={versions?.autoApply ?? true}
        disabled={versions === null}
        onChange={setAutoApply}
        label={UPDATE_AGENT_CLIS}
        hint="Each CLI updates itself. Idle sessions then restart on the new version, and their conversations continue."
        more={
          <>
            Centralu runs each CLI&apos;s own update command at startup and every six hours. A session restarts once it is not
            working, not waiting for you and not running background tasks. A line in it says it moved.
          </>
        }
        testId="agent-versions-auto-apply"
      />
    </SettingsGroup>
  )
}
