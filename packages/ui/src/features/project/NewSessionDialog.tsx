import { useState } from 'react'
import { errorMessage } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import { isTextEntry } from '../../app/keys.js'
import { useSessionsOf, useTools } from '../../store/selectors.js'
import { Modal } from '../../components/Modal.jsx'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { Button } from '../../components/Button.jsx'
import { Segmented } from '../../components/Segmented.jsx'
import { MachineTag } from '../machines/MachineTag.jsx'
import { PastList } from './PastList.jsx'
import { WorktreeOptions } from './WorktreeOptions.jsx'
import { usePastConversations } from './usePastConversations.js'
import { useWorktreeSetup } from './useWorktreeSetup.js'
import { useToolChoice } from './useToolChoice.js'
import { ToolSetupLine } from '../tools/ToolSetupLine.jsx'
import { TrustProjectButton, UNTRUSTED_OFF } from './TrustCard.jsx'

export function NewSessionDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const project = useStore((s) => s.projects[projectId])
  const createSession = useStore((s) => s.createSession)
  const running = useSessionsOf(projectId)

  const allTools = useTools()
  const machine = project?.machine ?? null
  const { tool, setTool, toolMeta, tools, info, usable, refusal, blocked, detectError, redetect } = useToolChoice(
    project?.defaultTool ?? allTools[0]?.name ?? '',
    machine,
    { projectTrusted: !!project?.trusted },
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const setup = useWorktreeSetup(projectId)
  const { isRepo, worktree, setWorktree, branch, baseValue } = setup
  const { past, resume, setResume, step } = usePastConversations(projectId, tool)
  const focusSession = useStore((s) => s.focusSession)
  const askComposerFocus = useStore((s) => s.askComposerFocus)

  return (
    <Modal onClose={onClose} testId="new-session-dialog" align="top">
      <form
        className="flex max-h-[calc(82vh/var(--text-zoom))] w-[480px] max-w-[calc(92vw/var(--text-zoom))] flex-col overflow-hidden rounded-lg border border-line bg-surface-side shadow-(--shadow-modal)"
        onKeyDown={(e) => {
          if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && past.status === 'ok' && !isTextEntry(e.target)) {
            e.preventDefault()
            step(e.key === 'ArrowDown' ? 1 : -1)
          }
        }}
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          setError(null)
          try {
            await setup.saveSetup()
            const created = await createSession(projectId, {
              tool,
              resumeExternalId: resume?.externalId,
              importHistory: resume ? true : undefined,
              worktree: worktree || undefined,
              worktreeBranch: (worktree && branch.trim()) || undefined,
              worktreeBase: (worktree && baseValue.trim()) || undefined,
            })
            askComposerFocus(created.id)
            onClose()
          } catch (err) {
            setError(errorMessage(err))
          } finally {
            setBusy(false)
          }
        }}
      >
        <header className="shrink-0 border-b border-line px-4 py-2.5">
          <h2 className="flex items-baseline gap-1.5 text-md font-medium text-ink">
            <span className="shrink-0">New session</span> <span className="text-ink-faint">·</span>{' '}
            <span className="truncate text-ink-muted">{project?.name}</span>
            <MachineTag machine={machine} testId="new-session-machine" className="self-center font-normal" />
          </h2>
          <Segmented
            label="Tool"
            value={tool}
            onChange={setTool}
            className="mt-2.5"
            options={allTools.map((t) => ({
              value: t.name,
              label: t.label,
              testId: `tool-option-${t.name}`,
              title: refusal(t.name) ?? info(t.name)?.detail,
              dim: !!tools && !usable(t.name),
            }))}
          />
          <ToolSetupLine
            status={info(tool)}
            label={toolMeta.label}
            login={toolMeta.login}
            machine={machine}
            shown={blocked}
            refusal={refusal(tool)}
            terminal={{
              login: (label, command) => `${label} needs a login — run ${command} in a terminal`,
              missing: (label, detail) => `${label} not found (${detail})`,
            }}
            redetect={() => void redetect()}
            testId="tool-blocked"
            className="mt-2 text-xs leading-body text-ink-muted"
          />
          {detectError && (
            <LoadFailed what="which tools are installed" error={detectError} onRetry={() => void redetect()} className="mt-2" testId="tool-detect-failed" />
          )}
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <PastList
            past={past}
            resume={resume}
            onResume={setResume}
            onJump={(id) => {
              focusSession(id)
              askComposerFocus(id)
              onClose()
            }}
          />

          {project && !project.trusted && (
            <div className="mt-2.5 text-xs leading-body text-ink-muted" data-testid="session-untrusted">
              <p>Project &quot;{project.name}&quot; is not trusted: {UNTRUSTED_OFF} until you trust it.</p>
              <TrustProjectButton projectId={project.id} testId="session-untrusted-trust" className="mt-1.5" />
            </div>
          )}
          {running.length > 0 && (
            <p className="mt-2.5 text-xs leading-body text-ink-muted" data-testid="concurrent-warning">
              {running.length} sessions are already running in this directory. Editing the same files can lose
              changes.
            </p>
          )}
          {isRepo && (
            <label
              className="mt-2.5 flex cursor-pointer items-center gap-2 text-xs text-ink-muted hover:text-ink"
              data-testid="worktree-toggle"
            >
              <input
                type="checkbox"
                className="accent-ink-muted"
                checked={worktree}
                onChange={(e) => setWorktree(e.target.checked)}
              />
              <span>
                Run in a git worktree
                <span className="text-ink-faint"> — own branch and directory, can’t touch the others’ files</span>
              </span>
            </label>
          )}
          {isRepo && worktree && <WorktreeOptions setup={setup} />}

          {error && (
            <p
              className="mt-3 rounded-md border border-line bg-surface-raised px-2.5 py-2 text-xs leading-body text-ink"
              data-testid="create-session-error"
            >
              {error}
            </p>
          )}
        </div>

        <footer className="flex shrink-0 justify-end gap-2 border-t border-line px-4 py-2.5">
          <button
            type="button"
            className="rounded-md px-2 py-1 text-sm text-ink-faint transition-colors hover:text-ink"
            onClick={onClose}
          >
            Cancel
          </button>
          <Button
            type="submit"
            variant="primary"
            autoFocus
            disabled={busy || blocked || (!!project && !project.trusted)}
            data-testid="create-session-confirm"
          >
            {busy ? (resume ? 'Loading…' : 'Starting…') : resume ? 'Load' : 'Start'}
          </Button>
        </footer>
      </form>
    </Modal>
  )
}
