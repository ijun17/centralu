import { pendingProposals } from '@cc/core'
import { errorMessage } from '@cc/protocol/client'
import { useRef, useState } from 'react'
import { useStore } from '../../store/store.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { SessionPane } from '../session/SessionView.jsx'
import { TextComposer } from '../session/TextComposer.jsx'
import { guiCommandFor } from '../session/guiCommands.js'
import { Surface } from '../../components/Surface.jsx'
import { Button } from '../../components/Button.jsx'
import { useKeptFocus } from '../../components/keptFocus.js'
import { ProposalCards } from '../approval/ProposalCard.jsx'

export function AssistantView() {
  const id = useStore((s) => s.assistantId)
  const chatEmpty = useStore((s) => (id ? s.chat[id] !== undefined && s.chat[id].length === 0 : false))
  const proposed = useStore((s) => pendingProposals(s).length > 0)

  if (!id)
    return (
      <assistant-view className="flex min-h-0 min-w-0 flex-1">
        <AssistantEmpty />
      </assistant-view>
    )
  return (
    <assistant-view className="relative flex min-w-0 flex-1 flex-col">
      <div className="flex min-h-0 min-w-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col">
          <SessionPane sessionId={id} />
          {chatEmpty && !proposed && (
            <div className="pointer-events-none absolute inset-x-0 bottom-24 top-0 flex items-center justify-center">
              <div className="pointer-events-auto">
                <Suggestions ask={(t) => void useStore.getState().send(id, t)} />
              </div>
            </div>
          )}
        </div>
      </div>
    </assistant-view>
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
  const proposals = useStore((s) => pendingProposals(s).length)
  const [text, setText] = useState('')
  const paneRef = useRef<HTMLDivElement>(null)
  useKeptFocus(paneRef)

  const submit = (t: string) => {
    setText('')
    const gui = guiCommandFor(t, false)
    if (gui) return gui.run({ sessionId: null })
    void askAssistant(t).then((ok) => {
      if (!ok) setText((cur) => (cur ? `${t}\n${cur}` : t))
    })
  }

  return (
    <div ref={paneRef} className="flex min-w-0 flex-1 flex-col focus:outline-none" data-testid="assistant-empty">
      {proposals > 0 ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-conversation pt-4">
          <ProposalCards />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <Suggestions ask={(t) => void askAssistant(t)} />
        </div>
      )}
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
