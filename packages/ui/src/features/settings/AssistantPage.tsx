import { useState } from 'react'
import { errorMessage, type ToolName, type ToolStatus } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useTools } from '../../store/selectors.js'
import { useLoad } from '../../app/useLoad.js'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { Modal } from '../../components/Modal.jsx'
import { Button } from '../../components/Button.jsx'
import { Segmented } from '../../components/Segmented.jsx'
import { SettingsGroup, SettingsPage, SettingsRow } from './SettingsLayout.jsx'

export function AssistantSkills() {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const loaded = useLoad(() => platform.agents.assistantSkills(), [platform])
  const skills = loaded.data?.skills ?? []
  const load = () => void loaded.reload()

  if (skills.length === 0 && loaded.error === null) return null
  return (
    <SettingsGroup testId="assistant-skills" title="Approved skills" hint="Deleting one takes it out of the Assistant's prompt at once.">
      {loaded.error !== null && (
        <div className="px-4 py-3">
          <LoadFailed what="the approved skills" error={loaded.error} onRetry={load} testId="assistant-skills-failed" />
        </div>
      )}
      {skills.map((s) => (
        <div key={s.name} className="px-4 py-3" data-testid={`assistant-skill-${s.name}`}>
          <div className="flex items-center gap-2">
            <span className="readout min-w-0 truncate text-sm text-ink">{s.name}</span>
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto shrink-0"
              data-testid={`delete-skill-${s.name}`}
              onClick={() => {
                void platform.agents
                  .deleteAssistantSkill(s.name)
                  .then(load)
                  .catch((e: unknown) => setToast(errorMessage(e)))
              }}
            >
              Delete
            </Button>
          </div>
          <pre className="mt-1.5 max-h-32 overflow-y-auto whitespace-pre-wrap break-words font-sans text-xs leading-body text-ink-muted">
            {s.content}
          </pre>
        </div>
      ))}
    </SettingsGroup>
  )
}

export function AssistantSettings() {
  const platform = usePlatform()
  const assistantId = useStore((s) => s.assistantId)
  const live = useStore((s) => (s.assistantId ? s.sessions[s.assistantId]?.tool : undefined))
  const chosen = useStore((s) => s.assistantTool)
  const chooseTool = useStore((s) => s.chooseAssistantTool)
  const peek = useLoad(() => platform.agents.assistantPeek(), [platform], [assistantId])
  const [asking, setAsking] = useState<ToolStatus | null>(null)
  const tools = useTools()

  const current = live ?? peek.data?.tool ?? chosen ?? (tools[0]?.name ?? null)

  const apply = async (tool: ToolName) => {
    if (await chooseTool(tool)) await peek.reload()
  }

  return (
    <SettingsPage
      testId="settings-assistant"
      title="Assistant"
      lead="The one session that belongs to the app rather than a project."
    >
      {peek.error && !assistantId && (
        <LoadFailed what="the Assistant" error={peek.error} onRetry={() => void peek.reload()} testId="assistant-peek-failed" />
      )}
      <SettingsGroup title="Agent">
        <SettingsRow
          label="Runs on"
          hint="Pick which agent it runs on. Switching asks first."
          control={
            <Segmented
              label="Assistant agent"
              value={current}
              size="sm"
              onChange={(name) => {
                const picked = tools.find((t) => t.name === name)
                if (picked) setAsking(picked)
              }}
              options={tools.map((t) => ({ value: t.name, label: t.label, testId: `assistant-tool-${t.name}` }))}
            />
          }
        />
      </SettingsGroup>

      <AssistantSkills />

      {asking && (
        <Modal onClose={() => setAsking(null)} testId="assistant-switch-confirm">
          <div className="w-[380px] max-w-[calc(92vw/var(--text-zoom))] rounded-lg border border-line bg-surface-side p-4">
            <h2 className="text-md font-medium text-ink">
              Run the Assistant on {asking.label}?
            </h2>
            <p className="mt-2 text-sm leading-body text-ink-muted">
              The current agent process ends and a new one starts.{' '}
              <b className="text-ink">Details it remembers may be lost</b> — each tool keeps its
              own memory, and none of it carries over.
            </p>
            <p className="mt-1.5 text-sm leading-body text-ink-faint">
              Your transcript stays here. The new agent is handed a <b className="text-ink-muted">summary</b> of
              your recent turns, so it knows what you were discussing — but not every detail of it.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                className="rounded-md px-2 py-1 text-sm text-ink-faint hover:text-ink"
                onClick={() => setAsking(null)}
                data-testid="assistant-switch-cancel"
              >
                Cancel
              </button>
              <Button
                variant="secondary"
                size="md"
                onClick={() => {
                  void apply(asking.name)
                  setAsking(null)
                }}
                data-testid="assistant-switch-confirm-btn"
              >
                Switch
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </SettingsPage>
  )
}
