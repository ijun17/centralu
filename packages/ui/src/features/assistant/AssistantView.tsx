import { errorMessage } from '@cc/protocol/client'
import { useLayoutEffect, useRef, useState } from 'react'
import { useStore } from '../../store/store.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { SessionPane } from '../session/SessionView.jsx'
import { fitComposerHeight } from '../session/composerFit.js'
import { useSendKey } from '../session/useSendKey.js'
import { guiCommandFor } from '../session/guiCommands.js'
import { Surface } from '../../components/Surface.jsx'
import { Button } from '../../components/Button.jsx'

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
      {skillProposals.map((p) => (
        <div
          key={p.name}
          className="flex items-start gap-3 border-b border-line bg-surface-raised px-4 py-2.5"
          data-testid={`skill-proposal-${p.name}`}
        >
          <div className="min-w-0 flex-1">
            <p className="text-sm text-ink">
              Assistant proposes skill <span className="readout">{p.name}</span>
              {p.why && <span className="text-ink-muted"> — {p.why}</span>}
            </p>
            <pre className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-line bg-surface-floor px-2 py-1.5 font-sans text-xs leading-body text-ink-muted">
              {p.content}
            </pre>
          </div>
          <button
            type="button"
            className="shrink-0 rounded-md border border-line-strong bg-surface-hover px-2.5 py-1 text-xs text-ink transition-colors hover:border-ink-muted"
            onClick={() => void resolveSkillProposal(p.name, true)}
            data-testid={`skill-approve-${p.name}`}
          >
            Save & restart
          </button>
          <button
            type="button"
            className="shrink-0 rounded-md px-2 py-1 text-xs text-ink-faint transition-colors hover:text-ink"
            onClick={() => void resolveSkillProposal(p.name, false)}
            data-testid={`skill-dismiss-${p.name}`}
          >
            Dismiss
          </button>
        </div>
      ))}
      {mcpProposals.map((p) => (
        <div
          key={p.name}
          className="flex items-center gap-3 border-b border-line bg-surface-raised px-4 py-2.5"
          data-testid={`mcp-proposal-${p.name}`}
        >
          <div className="min-w-0 flex-1">
            <p className="text-sm text-ink">
              Assistant asks to install MCP server <span className="readout">{p.name}</span>
              {p.why && <span className="text-ink-muted"> — {p.why}</span>}
            </p>
            <p className="readout mt-0.5 truncate text-2xs text-ink-faint">
              {p.command} {p.args.join(' ')}
            </p>
          </div>
          <button
            type="button"
            className="shrink-0 rounded-md border border-line-strong bg-surface-hover px-2.5 py-1 text-xs text-ink transition-colors hover:border-ink-muted"
            onClick={() => void resolveMcpProposal(p.name, true)}
            data-testid={`mcp-approve-${p.name}`}
          >
            Install & restart
          </button>
          <button
            type="button"
            className="shrink-0 rounded-md px-2 py-1 text-xs text-ink-faint transition-colors hover:text-ink"
            onClick={() => void resolveMcpProposal(p.name, false)}
            data-testid={`mcp-dismiss-${p.name}`}
          >
            Dismiss
          </button>
        </div>
      ))}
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
        This is your <span className="text-ink">assistant</span>. Ask it anything about this
        app or your sessions — try one:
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
  const sendKey = useSendKey()
  const [text, setText] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    if (inputRef.current) fitComposerHeight(inputRef.current)
  }, [text])

  const submit = () => {
    const t = text.trim()
    if (!t || waking) return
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
      <div className="shrink-0 px-4 pb-4">
        <textarea
          ref={inputRef}
          rows={1}
          value={text}
          disabled={waking}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => sendKey(e) && submit()}
          placeholder="Ask the Assistant anything…"
          className="max-h-40 w-full resize-none rounded-lg border border-line bg-surface-raised px-3 py-2.5 text-md text-ink placeholder:text-ink-faint focus:border-line-strong focus:outline-none disabled:opacity-50"
          data-testid="assistant-input"
        />
      </div>
    </div>
  )
}
