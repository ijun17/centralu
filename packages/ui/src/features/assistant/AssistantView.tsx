import { errorMessage } from '@cc/protocol/client'
import { useState, type ReactNode } from 'react'
import { useStore } from '../../store/store.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { SessionPane } from '../session/SessionView.jsx'
import { TextComposer } from '../session/TextComposer.jsx'
import { guiCommandFor } from '../session/guiCommands.js'
import { Surface } from '../../components/Surface.jsx'
import { Button } from '../../components/Button.jsx'
import { WaitingCard, WaitingFooter } from '../../components/WaitingCard.jsx'

export function AssistantView() {
  const id = useStore((s) => s.assistantId)
  const chatEmpty = useStore((s) => (id ? s.chat[id] !== undefined && s.chat[id].length === 0 : false))
  const mcpProposals = useStore((s) => s.mcpProposals)
  const resolveMcpProposal = useStore((s) => s.resolveMcpProposal)
  const skillProposals = useStore((s) => s.skillProposals)
  const resolveSkillProposal = useStore((s) => s.resolveSkillProposal)

  if (!id)
    return (
      <div className="flex min-h-0 min-w-0 flex-1">
        <AssistantEmpty />
      </div>
    )
  return (
    <div className="relative flex min-w-0 flex-1 flex-col">
      {(skillProposals.length > 0 || mcpProposals.length > 0) && (
        <div className="shrink-0 space-y-2 px-conversation pt-3">
          {skillProposals.map((p) => (
            <ProposalCard
              key={p.name}
              kind="skill"
              name={p.name}
              asks="save the skill"
              why={p.why}
              approveLabel="Save & restart"
              onAnswer={(ok) => void resolveSkillProposal(p.name, ok)}
            >
              <pre className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap break-words px-3 font-sans text-xs leading-body text-ink-muted">
                {p.content}
              </pre>
            </ProposalCard>
          ))}
          {mcpProposals.map((p) => (
            <ProposalCard
              key={p.name}
              kind="mcp"
              name={p.name}
              asks="install the MCP server"
              why={p.why}
              approveLabel="Install & restart"
              onAnswer={(ok) => void resolveMcpProposal(p.name, ok)}
            >
              <p className="mt-1 max-h-40 overflow-y-auto break-all px-3 font-mono text-xs leading-body text-ink-muted">
                {p.command} {p.args.join(' ')}
              </p>
            </ProposalCard>
          ))}
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col">
          <SessionPane sessionId={id} />
          {chatEmpty && (
            <div className="pointer-events-none absolute inset-x-0 bottom-24 top-0 flex items-center justify-center">
              <div className="pointer-events-auto">
                <Suggestions ask={(t) => void useStore.getState().send(id, t)} />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function ProposalCard({
  kind,
  name,
  asks,
  why,
  approveLabel,
  onAnswer,
  children,
}: {
  kind: 'skill' | 'mcp'
  name: string
  asks: string
  why?: string
  approveLabel: string
  onAnswer: (approve: boolean) => void
  children: ReactNode
}) {
  return (
    <WaitingCard testId={`${kind}-proposal-${name}`} subtitle={`The Assistant wants to ${asks}`}>
      <p className="mt-2 px-3 text-md leading-body text-ink">
        <span className="readout">{name}</span>
        {why && <span className="text-ink-muted"> — {why}</span>}
      </p>
      {children}
      <WaitingFooter>
        <Button shape="answer" onClick={() => onAnswer(true)} data-testid={`${kind}-approve-${name}`}>
          {approveLabel}
        </Button>
        <Button shape="answer" onClick={() => onAnswer(false)} data-testid={`${kind}-dismiss-${name}`}>
          Dismiss
        </Button>
      </WaitingFooter>
    </WaitingCard>
  )
}

const QUESTIONS = [
  { key: 'create-project', text: 'Create a project for me.' },
  { key: 'capabilities', text: 'What can you do as the Assistant?' },
  { key: 'multi-session', text: 'How do I run and watch several sessions at once?' },
] as const

function Suggestions({ ask }: { ask: (text: string) => void }) {
  const platform = usePlatform()
  const addProject = useStore((s) => s.addProject)
  const openNewSession = useStore((s) => s.openNewSession)
  const setToast = useStore((s) => s.setToast)
  const waking = useStore((s) => s.assistantWaking)
  const [picking, setPicking] = useState(false)
  const connection = useStore((s) => s.connection)
  const offline = connection !== 'connected'

  return (
    <div className="w-full max-w-md px-6" data-testid="assistant-suggestions">
      <p className="text-md text-ink-muted">
        This is your <span className="text-ink">assistant</span>. Ask it anything about
        Centralu or your sessions — try one:
      </p>
      <div className="mt-3 space-y-2">
        {QUESTIONS.map((q) => (
          <Surface
            as="button"
            key={q.key}
            data-testid={`suggest-${q.key}`}
            disabled={waking || offline}
            onClick={() => ask(q.text)}
            className="block w-full px-4 py-3 text-left text-md text-ink transition-colors hover:border-line-strong disabled:opacity-50"
          >
            {q.text}
          </Surface>
        ))}
      </div>
      {waking && !offline && (
        <p className="mt-2 text-xs text-ink-faint" data-testid="assistant-waking">
          Starting the Assistant…
        </p>
      )}
      {offline && (
        <p className="mt-2 text-xs leading-body text-ink-muted" data-testid="assistant-offline">
          {connection === 'connecting'
            ? 'Connecting to the agent host…'
            : 'Not connected to the agent host — nothing can start until it is back.'}
        </p>
      )}
      <Button
        variant="ghost"
        size="md"
        className="mt-3 -ml-3"
        data-testid="assistant-pick-folder"
        disabled={picking || offline}
        onClick={async () => {
          setPicking(true)
          try {
            const picked = await platform.system.pickDirectory()
            if (picked) openNewSession((await addProject(picked)).id)
          } catch (e) {
            setToast(errorMessage(e))
          } finally {
            setPicking(false)
          }
        }}
      >
        …or just pick a folder to start a session
      </Button>
    </div>
  )
}

function AssistantEmpty() {
  const askAssistant = useStore((s) => s.askAssistant)
  const waking = useStore((s) => s.assistantWaking)
  const [text, setText] = useState('')

  const submit = (t: string) => {
    setText('')
    const gui = guiCommandFor(t, false)
    if (gui) return gui.run({ sessionId: null })
    void askAssistant(t).then((ok) => {
      if (!ok) setText((cur) => (cur ? `${t}\n${cur}` : t))
    })
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col" data-testid="assistant-empty">
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Suggestions ask={(t) => void askAssistant(t)} />
      </div>
      <TextComposer
        text={text}
        setText={setText}
        onSend={submit}
        disabled={waking}
        label="Your question to the Assistant"
        placeholder="Ask the Assistant anything…"
        testId="assistant-input"
        sendTestId="assistant-send"
      />
    </div>
  )
}
