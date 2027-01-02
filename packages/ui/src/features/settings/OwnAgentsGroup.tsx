import { useState, type ReactNode } from 'react'
import { AGENT_CHECK_SAYS, busyNow, errorMessage, type AgentCheckStep, type ListedOwnAgent } from '@cc/protocol/client'
import { useLoad } from '../../app/useLoad.js'
import { Button } from '../../components/Button.jsx'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { TextField } from '../../components/TextField.jsx'
import { newSessionProjectOf } from '../../store/screens.js'
import { useStore } from '../../store/store.js'
import { SettingsEmpty, SettingsGroup, SettingsRow } from './SettingsLayout.jsx'

const NEW = 'new'
type Open = { at: string; what: 'form' | 'check' | 'remove' }

export function OwnAgentsGroup() {
  const platform = useStore((s) => s.platform)
  const tools = useStore((s) => s.tools)
  const project = useStore((s) => {
    const here = newSessionProjectOf(s)
    return here && !s.projects[here]?.machine ? here : (Object.values(s.projects).find((p) => !p.machine)?.id ?? null)
  })
  const own = useLoad(() => platform?.ownAgents.list() ?? null, [platform], [tools])
  const [open, setOpen] = useState<Open | null>(null)
  const close = () => setOpen(null)
  const write = () => {
    const store = useStore.getState()
    store.toggleSettings(false)
    store.openNewSession(project, { draft: `Connect this agent to Centralu as one of my own: \nRead the guide first: ${own.data?.checkProgram}` })
  }
  return (
    <SettingsGroup
      testId="own-agents"
      title="Your agents"
      hint="Agents you added on this computer. They speak the Agent Client Protocol."
      action={
        <div className="flex shrink-0 gap-2">
          <Button size="sm" disabled={!project || !own.data} onClick={write} data-testid="own-agents-write">
            Have an agent write one…
          </Button>
          <Button size="sm" onClick={() => setOpen({ at: NEW, what: 'form' })} data-testid="own-agents-add">
            Add…
          </Button>
        </div>
      }
    >
      {open?.at === NEW && <AgentForm onDone={close} />}
      {own.error !== null && <LoadFailed what="your agents" error={own.error} onRetry={() => void own.reload()} className="px-4 py-3" testId="own-agents-failed" />}
      {own.data?.agents.length === 0 && open?.at !== NEW && <SettingsEmpty>No agents of your own yet. Add one by its name and command.</SettingsEmpty>}
      {own.data?.agents.map((agent) => (
        <div key={agent.id} data-testid={`own-agent-${agent.id}`}>
          <SettingsRow
            label={
              <span className="flex items-center gap-2">
                <span className="flex size-[18px] shrink-0 items-center justify-center rounded-sm border border-line-strong text-2xs text-ink" aria-hidden>
                  {tools.find((t) => t.name === agent.id)?.mark}
                </span>
                {agent.name}
              </span>
            }
            hint={
              <>
                <code className="block break-all font-mono text-ink-muted">{agent.command}</code>
                {agent.missing && <span className="text-ink">{agent.missing}</span>}
              </>
            }
            control={
              <div className="flex gap-1">
                <Button size="sm" aria-label={`Check ${agent.name}`} disabled={!!agent.missing} onClick={() => setOpen({ at: agent.id, what: 'check' })}>
                  Check…
                </Button>
                <Button variant="ghost" size="sm" aria-label={`Edit ${agent.name}`} onClick={() => setOpen({ at: agent.id, what: 'form' })}>
                  Edit…
                </Button>
                <Button variant="ghost" size="sm" aria-label={`Remove ${agent.name}`} onClick={() => setOpen({ at: agent.id, what: 'remove' })}>
                  Remove…
                </Button>
              </div>
            }
          />
          {open?.at === agent.id && open.what === 'form' && <AgentForm agent={agent} onDone={close} />}
          {open?.at === agent.id && open.what === 'check' && <AgentCheck agent={agent} onDone={close} />}
          {open?.at === agent.id && open.what === 'remove' && <AgentRemoval agent={agent} onDone={close} />}
        </div>
      ))}
    </SettingsGroup>
  )
}

function Buttons({ onDone, cancel = 'Cancel', held, children }: { onDone: () => void; cancel?: string; held?: boolean; children?: ReactNode }) {
  return (
    <div className="mt-2 flex justify-end gap-2">
      <Button variant="ghost" size="sm" disabled={held} onClick={onDone}>
        {cancel}
      </Button>
      {children}
    </div>
  )
}

function useAct(failed: string) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const act = (doing: Promise<unknown> | undefined, then: () => void) => {
    setBusy(true)
    setError(null)
    void doing?.then(then, (e: unknown) => setError(`${failed}: ${errorMessage(e)}`)).finally(() => setBusy(false))
  }
  return { busy, error, act }
}

function AgentForm({ agent, onDone }: { agent?: ListedOwnAgent; onDone: () => void }) {
  const platform = useStore((s) => s.platform)
  const [name, setName] = useState(agent?.name ?? '')
  const [command, setCommand] = useState(agent?.command ?? '')
  const { busy, error, act } = useAct('Could not save it')
  return (
    <form
      className="cc-fade space-y-2 px-4 py-3"
      data-testid="own-agent-form"
      onSubmit={(e) => {
        e.preventDefault()
        act(agent ? platform?.ownAgents.change({ id: agent.id, name, command }) : platform?.ownAgents.add({ name, command }), onDone)
      }}
    >
      <p className="text-xs leading-body text-ink">This command runs on this computer with your rights, each time a session starts.</p>
      <TextField label="Name" placeholder="Goose" autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} data-testid="own-agent-name" />
      <TextField label="Command" hint="starts the agent" placeholder="goose acp" font="mono" spellCheck={false} value={command} onChange={(e) => setCommand(e.target.value)} error={error} data-testid="own-agent-command" />
      {agent && <p className="text-xs leading-body text-ink-muted">Running sessions take the new command when they next start.</p>}
      <Buttons onDone={onDone}>
        <Button variant="primary" size="sm" type="submit" busy={busy} disabled={!name.trim() || !command.trim()} data-testid="own-agent-save">
          {agent ? 'Save' : 'Add'}
        </Button>
      </Buttons>
    </form>
  )
}

function AgentCheck({ agent, onDone }: { agent: ListedOwnAgent; onDone: () => void }) {
  const platform = useStore((s) => s.platform)
  const [steps, setSteps] = useState<AgentCheckStep[] | null>(null)
  const { busy, error, act } = useAct('Could not check it')
  return (
    <div className="cc-fade px-4 py-3 text-xs leading-body text-ink" data-testid="own-agent-check" aria-live="polite">
      {steps ? (
        <ul>
          {steps.map((s) => (
            <li key={s.what}>
              {s.what}: <span className={s.how === 'failed' ? 'text-danger' : 'text-ink-muted'}>{AGENT_CHECK_SAYS[s.how]}</span>
              {s.said && <span className="break-words text-ink-muted">. {s.said}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p>The check has a few short turns with {agent.name}, on its own account.</p>
      )}
      {error && <p className="text-danger">{error}</p>}
      <Buttons onDone={onDone} cancel={steps ? 'Done' : 'Cancel'} held={busy}>
        {!steps && (
          <Button variant="primary" size="sm" autoFocus busy={busy} onClick={() => act(platform?.ownAgents.check({ agentId: agent.id }).then(setSteps), () => {})} data-testid="own-agent-check-start">
            {busy ? 'Checking…' : 'Start'}
          </Button>
        )}
      </Buttons>
    </div>
  )
}

function AgentRemoval({ agent, onDone }: { agent: ListedOwnAgent; onDone: () => void }) {
  const platform = useStore((s) => s.platform)
  const working = useStore((s) => Object.values(s.sessions).filter((x) => x.tool === agent.id && busyNow(x)).length)
  const { busy, error, act } = useAct('Could not remove it')
  return (
    <div className="cc-fade px-4 py-3 text-xs leading-body text-ink" data-testid="own-agent-remove">
      <p>Remove {agent.name}?</p>
      {working > 0 && <p className="text-danger">{working === 1 ? '1 of its sessions is working and will stop.' : `${working} of its sessions are working and will stop.`}</p>}
      <p className="text-ink-muted">Its sessions stay: you can read them and hand them off.</p>
      {error && <p className="text-danger">{error}</p>}
      <Buttons onDone={onDone}>
        <Button variant="danger" size="sm" busy={busy} onClick={() => act(platform?.ownAgents.remove({ agentId: agent.id }), onDone)} data-testid="own-agent-remove-confirm">
          Remove
        </Button>
      </Buttons>
    </div>
  )
}
