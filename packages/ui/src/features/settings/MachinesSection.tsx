import { useState } from 'react'
import { useCopied } from '../../app/useCopied.js'
import { UNLINK_EFFECT, errorMessage, sentenceStart, type HostActivity, type MachineInfo, type StoppingChange } from '@cc/protocol/client'
import {
  type ExplainedLine,
  accessNote,
  autostartRow,
  changeStops,
  changeWaits,
  elevatedNote,
  followHubLead,
  followHubNote,
  hostStartNote,
  installNote,
  logonNote,
  machineProblem,
  operationNote,
  versionPrompt,
} from '@cc/core'
import { useStore } from '../../store/store.js'
import { InlineConfirm } from '../../components/InlineConfirm.jsx'
import { Button } from '../../components/Button.jsx'
import { Surface } from '../../components/Surface.jsx'
import { MachineStatusMark } from '../machines/MachineStatusMark.jsx'
import { AwayNote } from '../machines/AwayNote.jsx'
import { WhyMark } from '../machines/WhyMark.jsx'
import { formatDay } from '../../app/format.js'
import { connectAction, isTrying } from '../machines/connectAction.js'
import { AddMachineForm, SHELL_LABEL, withCode } from './AddMachineForm.jsx'
import { useLoad } from '../../app/useLoad.js'
import { Switch } from '../../components/Switch.jsx'
import { ProgramsGroup } from './ProgramsGroup.jsx'
import { More, SettingsPage, SettingsRow } from './SettingsLayout.jsx'

export function MachinesSection({ onOpenCategory }: { onOpenCategory: (category: 'background') => void }) {
  const machines = useStore((s) => s.machines)
  const follows = followHubLead(useStore((s) => s.update?.autoApply === true))
  const list = Object.values(machines)
  const [adding, setAdding] = useState(list.length === 0)
  return (
    <SettingsPage
      testId="settings-machines"
      title="Machines"
      lead={
        <>
          Other computers, reached over your own ssh and keys.
          <More>
            Nothing is opened to the network. Their sessions and projects show here, each under its own name in the sidebar.
            Each one runs Centralu itself (<code className="font-mono">centralu serve</code>).
          </More>
          {follows && (
            <span className="block" data-testid="machines-follow-hub">
              {follows.text}
              <More>{follows.more}</More>
            </span>
          )}
        </>
      }
    >
      {list.length > 0 && (
        <ul className="space-y-3" data-testid="machines-list">
          {list.map((m) => (
            <MachineRow key={m.id} m={m} onOpenCategory={onOpenCategory} />
          ))}
        </ul>
      )}
      {adding ? (
        <AddMachineForm onDone={() => setAdding(false)} canCancel={list.length > 0} />
      ) : (
        <Button size="sm" onClick={() => setAdding(true)} data-testid="machines-add-open">
          Add a machine
        </Button>
      )}
      <ProgramsGroup />
    </SettingsPage>
  )
}

export function MachineRow({ m, onOpenCategory }: { m: MachineInfo; onOpenCategory: (category: 'background') => void }) {
  const reconnect = useStore((s) => s.reconnectMachine)
  const disconnect = useStore((s) => s.disconnectMachine)
  const remove = useStore((s) => s.removeMachine)
  const setToast = useStore((s) => s.setToast)
  const cancelUpdate = useStore((s) => s.cancelMachineUpdate)
  const [confirming, setConfirming] = useState(false)
  const [removing, setRemoving] = useState(false)
  const problem = machineProblem(m)
  const operation = operationNote(m)
  const followFailed = followHubNote(m)
  const where = [m.sshTarget, SHELL_LABEL[m.shell], m.shell === 'wsl' ? m.wslDistro : null, m.command ? `runs ${m.command}` : null]
    .filter(Boolean)
    .join(' · ')
  return (
    <Surface as="settings-machine" role="listitem" name={m.name} state={m.status} className="block divide-y divide-line" data-testid={`machine-row-${m.id}`}>
      <div className="px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex min-w-0 flex-[1_1_6rem] flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 truncate text-sm font-medium text-ink">{m.name}</span>
            <MachineStatusMark status={m.status} testId={`machine-row-status-${m.id}`} />
            <WhyMark why={elevatedNote(m)} testId={`machine-elevated-${m.id}`} />
            <WhyMark why={logonNote(m)} testId={`machine-logon-${m.id}`} />
            <WhyMark why={hostStartNote(m)} testId={`machine-started-${m.id}`} />
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {m.status !== 'connected' && !m.operation && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void reconnect(m.id)}
                disabled={isTrying(m.status)}
                data-testid={`machine-reconnect-${m.id}`}
                title={isTrying(m.status) ? undefined : connectAction(m.status).title}
              >
                {isTrying(m.status) ? 'Connecting…' : connectAction(m.status).label}
              </Button>
            )}
            {m.status !== 'disconnected' && !m.operation && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void disconnect(m.id)}
                data-testid={`machine-disconnect-${m.id}`}
                title="Its sessions keep running there"
              >
                Disconnect
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => setConfirming(true)} data-testid={`machine-remove-${m.id}`}>
              Remove
            </Button>
          </span>
        </div>
        <p className="mt-0.5 truncate font-mono text-2xs text-ink-faint" title={where}>
          {where}
        </p>
        {confirming && (
          <InlineConfirm
            text={`Remove ${m.name}? ${sentenceStart(UNLINK_EFFECT)} Linking it again brings them back.`}
            yesLabel="Remove"
            busy={removing}
            onYes={() => {
              setRemoving(true)
              void remove(m.id).catch((e: unknown) => {
                setRemoving(false)
                setConfirming(false)
                setToast(`Could not remove ${m.name}: ${errorMessage(e)}`)
              })
            }}
            onNo={() => setConfirming(false)}
            testId={`machine-remove-confirm-${m.id}`}
            yesTestId={`machine-remove-yes-${m.id}`}
          />
        )}
        {operation && (
          <p className="mt-1.5 text-xs leading-body text-ink" data-testid={`machine-operation-${m.id}`} data-step={m.operation?.step}>
            {operation}
            {(m.operation?.step === 'wait_idle' || m.operation?.step === 'wait_open' || m.operation?.step === 'wait_unread') && (
              <>
                {' '}
                <WhyMark why={m.operation.step === 'wait_open' ? { title: `Cancel, then Update, closes ${m.operation.count === 1 ? 'it' : 'them'}.`, more: null } : null} />
                <Button variant="ghost" size="sm" onClick={() => void cancelUpdate(m.id)} data-testid={`machine-update-cancel-${m.id}`}>
                  Cancel
                </Button>
              </>
            )}
          </p>
        )}
        {m.switchNote && !m.operation && (
          <p className="mt-1.5 flex flex-wrap gap-x-1 *:last:basis-full text-xs leading-body text-ink-muted" data-testid={`machine-switch-note-${m.id}`}>
            <span className="min-w-0 flex-1 truncate">{m.switchNote}</span>
            <More>{m.switchNote}</More>
          </p>
        )}
        {followFailed && !m.operation && <CardLine {...followFailed} testId={`machine-follow-failed-${m.id}`} />}
        <FullAccess m={m} />
        {problem && m.status !== 'versions_differ' && (
          <p className="mt-1.5 text-xs leading-body text-ink-muted" data-testid={`machine-problem-${m.id}`}>
            <span className={m.status === 'away' ? '' : 'text-ink'}>{problem.title}</span>
            <AwayNote m={m} testId={`machine-away-${m.id}`} />
            {problem.fix && <> · {withCode(problem.fix)}</>} <WhyMark why={problem.more ? { title: problem.more, more: null } : null} />
          </p>
        )}
        <VersionPrompt m={m} onOpenCategory={onOpenCategory} />
      </div>
      <InstalledRow m={m} />
      <AutoReconnectSwitch m={m} />
      <AutostartSwitch m={m} />
    </Surface>
  )
}

function CardLine({ text, why, testId, strong = false }: ExplainedLine & { testId: string; strong?: boolean }) {
  return (
    <p className="mt-1.5 text-xs leading-body text-ink-muted" data-testid={testId}>
      <span className={strong ? 'text-ink' : ''}>{text}</span> <WhyMark why={why} />
    </p>
  )
}

const STOP_LABEL: Record<StoppingChange, string> = { update: 'Update', rollback: 'Roll back', uninstall: 'Uninstall' }

function StopConfirm({ m, change, more, onDone }: { m: MachineInfo; change: StoppingChange; more?: string; onDone: () => void }) {
  const changeInstall = useStore((s) => s.changeMachineInstall)
  const machineActivity = useStore((s) => s.machineActivity)
  const asked = useLoad(() => machineActivity(m.id), [machineActivity, m.id])
  const activity: HostActivity | null | undefined = asked.error !== null ? null : asked.data
  const waits = changeWaits(change, m.name, activity)
  const label = STOP_LABEL[change]
  const confirm = (when?: 'idle' | 'now') => {
    onDone()
    void changeInstall(m.id, change, when)
  }
  return (
    <div className="space-y-1">
      <InlineConfirm
        text={activity === undefined ? `Asking ${m.name} what is running…` : [waits ?? changeStops(change, m.name, activity), more].filter(Boolean).join(' ')}
        yesLabel={waits ? `${label} when idle` : label}
        tone={change === 'uninstall' ? 'danger' : 'neutral'}
        busy={activity === undefined}
        onYes={() => confirm(waits ? 'idle' : undefined)}
        onNo={onDone}
        testId={`machine-stop-confirm-${m.id}`}
        yesTestId={`machine-stop-yes-${m.id}`}
        textTestId={`machine-stop-text-${m.id}`}
      />
      {waits && (
        <Button variant="ghost" size="sm" onClick={() => confirm('now')} data-testid={`machine-stop-now-${m.id}`}>
          {label} now, stopping them
        </Button>
      )}
    </div>
  )
}

function InstalledRow({ m }: { m: MachineInfo }) {
  const change = useStore((s) => s.changeMachineInstall)
  const [asking, setAsking] = useState<'rollback' | 'uninstall' | null>(null)
  const note = installNote(m)
  const busy = !!m.operation
  const notInstalled = !m.install?.current && !m.command && (m.status === 'not_running' || /not installed/i.test(m.error ?? ''))
  const hubVersion = m.versions?.hub
  if (notInstalled) {
    if (hubVersion?.dev) return null
    return (
      <div className="px-4 py-3">
        <Button size="sm" disabled={busy} onClick={() => void change(m.id, 'install')} data-testid={`machine-install-${m.id}`}>
          Install Centralu on {m.name}
        </Button>
      </div>
    )
  }
  if (!note) return null
  const previous = m.install?.previous
  return (
    <div className="px-4 py-3" data-testid={`machine-installed-${m.id}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex shrink-0 items-center gap-2 text-sm text-ink-muted">
          {note.text}
          <WhyMark why={note.dev} testId={`machine-dev-build-${m.id}`} />
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {previous && !m.rollbackRefused && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setAsking('rollback')} data-testid={`machine-rollback-${m.id}`}>
              Roll back to {previous.version}
            </Button>
          )}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setAsking('uninstall')} title="It was installed from this computer" data-testid={`machine-uninstall-${m.id}`}>
            Uninstall
          </Button>
        </span>
      </div>
      {asking && (
        <StopConfirm
          key={asking}
          m={m}
          change={asking}
          more={
            asking === 'uninstall'
              ? `It removes what this computer installed there${m.autostart?.on ? ', and its start at boot' : ''}. Its conversations and settings stay, and so does a Centralu installed there with npm. ${m.name} stays linked.`
              : undefined
          }
          onDone={() => setAsking(null)}
        />
      )}
    </div>
  )
}

function AutoReconnectSwitch({ m }: { m: MachineInfo }) {
  const setAutoReconnect = useStore((s) => s.setMachineAutoReconnect)
  const [pending, setPending] = useState(false)
  return (
    <SettingsRow
      label={<label htmlFor={`machine-auto-reconnect-input-${m.id}`}>Auto reconnect</label>}
      hint={
        <span data-testid={`machine-auto-reconnect-note-${m.id}`}>
          {m.autoReconnect
            ? 'Connects when Centralu starts and again after every drop.'
            : 'Tries once when Centralu starts. After a drop, only you connect it again, not an agent.'}
        </span>
      }
      control={
        <Switch
          id={`machine-auto-reconnect-input-${m.id}`}
          checked={m.autoReconnect}
          disabled={pending || !!m.operation}
          onChange={(e) => {
            setPending(true)
            void setAutoReconnect(m.id, e.target.checked).finally(() => setPending(false))
          }}
          data-testid={`machine-auto-reconnect-${m.id}`}
        />
      }
    />
  )
}

function AutostartSwitch({ m }: { m: MachineInfo }) {
  const setAutostart = useStore((s) => s.setMachineAutostart)
  const [pending, setPending] = useState(false)
  const row = autostartRow(m)
  if (!row) return null
  return (
    <SettingsRow
      label={<label htmlFor={`machine-autostart-input-${m.id}`}>{row.label}</label>}
      hint={
        row.note ? (
          <span data-testid={`machine-autostart-note-${m.id}`}>
            {withCode(row.note)} <WhyMark why={row.why} />
          </span>
        ) : undefined
      }
      control={
        <Switch
          id={`machine-autostart-input-${m.id}`}
          checked={row.on}
          disabled={pending || !!m.operation}
          onChange={(e) => {
            const on = e.target.checked
            setPending(true)
            void setAutostart(m.id, on).finally(() => setPending(false))
          }}
          data-testid={`machine-autostart-${m.id}`}
        />
      }
    />
  )
}


function VersionPrompt({ m, onOpenCategory }: { m: MachineInfo; onOpenCategory: (category: 'background') => void }) {
  const update = useStore((s) => s.update)
  const applyUpdate = useStore((s) => s.applyUpdate)
  const checkUpdate = useStore((s) => s.checkUpdate)
  const { copied, copy } = useCopied()
  const [confirming, setConfirming] = useState(false)
  const p = versionPrompt(m)
  if (!p) return null
  return (
    <div className="mt-2.5 rounded-md border border-line bg-surface-floor px-3 py-2.5" data-testid={`machine-versions-${m.id}`}>
      <p className="text-xs leading-body text-ink" data-testid={`machine-versions-text-${m.id}`}>
        {p.text} <WhyMark why={p.why} />
      </p>
      {p.older === 'hub' && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => void (update?.newer ? applyUpdate() : checkUpdate(true))} data-testid={`machine-update-hub-${m.id}`}>
            {update?.newer && update.latest ? `Update this computer to ${update.latest}` : 'Check for an update'}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => onOpenCategory('background')}>
            Open Updates
          </Button>
        </div>
      )}
      {p.updateHere && !confirming && (
        <div className="mt-2">
          <Button size="sm" disabled={!!m.operation} onClick={() => setConfirming(true)} data-testid={`machine-update-remote-${m.id}`}>
            Update {m.name} to {p.target}
          </Button>
        </div>
      )}
      {p.updateHere && confirming && <StopConfirm m={m} change="update" onDone={() => setConfirming(false)} />}
      {p.remoteCommand && !p.updateHere && (
        <div className="mt-2">
          <p className="text-xs leading-body text-ink-muted">
            It cannot be updated from here. Run this there, then restart <code className="font-mono">{p.centralu} serve</code>:
          </p>
          <div className="mt-1 flex items-center gap-2">
            <code
              className="min-w-0 flex-1 truncate rounded-md border border-line bg-surface-floor px-2 py-1 font-mono text-xs text-ink"
              data-testid={`machine-update-command-${m.id}`}
            >
              {p.remoteCommand}
            </code>
            <Button variant="ghost" size="sm" className="shrink-0" onClick={() => copy(p.remoteCommand!)}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

function FullAccess({ m }: { m: MachineInfo }) {
  const others = m.otherCredentials ?? []
  if (!others.length && !m.ownCredentialGone && !m.credentialFileUnreadable) return null
  return (
    <div data-testid={`machine-credentials-${m.id}`}>
      {m.ownCredentialGone && (
        <CardLine
          strong
          text="This computer's access there was replaced or withdrawn"
          why={{ title: 'Something else did it while this computer was linked.', more: 'The machine closed the link. A new link gets new access.' }}
          testId={`machine-own-credential-gone-${m.id}`}
        />
      )}
      {m.credentialFileUnreadable && (
        <CardLine
          strong
          text="New full access is refused: the credential file there cannot be read"
          why={{ title: 'Only new connections are refused, until the file can be read.', more: null }}
          testId={`machine-credential-file-unreadable-${m.id}`}
        />
      )}
      <ul className="mt-1 text-xs leading-body text-ink">
        {others.map((c, i) => (
          <li key={`${c.id}-${i}`} className="flex min-h-6 flex-wrap items-center gap-x-2" data-testid={`machine-credential-${c.id}`}>
            <span className="flex min-w-0 flex-[1_1_6rem] flex-wrap items-center gap-x-2">
              <span className="min-w-0 max-w-max flex-[1_1_9rem] truncate" title={c.label}>
                Full access: {JSON.stringify(c.label)}
              </span>
              {c.created > 0 && <span className="shrink-0 text-ink-muted">since {formatDay(c.created)}</span>}
              <WhyMark why={accessNote(c)} testId={`machine-credential-note-${c.id}`} />
            </span>
            {!c.gone && (
              <Button
                variant="danger-quiet"
                size="sm"
                className="ml-auto shrink-0"
                onClick={() => void useStore.getState().revokeMachineCredential(m.id, c.id)}
                data-testid={`machine-credential-revoke-${c.id}`}
                title="Its connections to this machine are closed, and the next is refused"
              >
                Revoke
              </Button>
            )}
          </li>
        ))}
      </ul>
      {m.otherCredentialsMore > 0 && (
        <p className="text-xs leading-body text-ink-muted" data-testid={`machine-credentials-more-${m.id}`}>
          {m.otherCredentialsMore} more: <code>centralu serve --connection</code> there lists them all
        </p>
      )}
    </div>
  )
}
