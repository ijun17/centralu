import { useState } from 'react'
import { errorMessage } from '@cc/protocol/client'
import { EMPTY_DRAFT } from '../../store/state.js'
import { useStore } from '../../store/store.js'
import { isTextEntry } from '../../app/keys.js'
import { useMachineName, useSessionsOf, useTools } from '../../store/selectors.js'
import { CheckRow } from '../../components/CheckRow.jsx'
import { Dialog } from '../../components/Dialog.jsx'
import { Fold } from '../../components/Fold.jsx'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { Button } from '../../components/Button.jsx'
import { Segmented } from '../../components/Segmented.jsx'
import { SkeletonLines } from '../../components/Skeleton.jsx'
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
  const machineName = useMachineName(machine)
  const { tool, anyReady, setTool, toolMeta, tools, info, usable, blocked, detectError, redetect } = useToolChoice(
    project?.defaultTool ?? null,
    machine,
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const setup = useWorktreeSetup(projectId)
  const { isRepo, gitLoading, worktree, setWorktree, branch, baseValue } = setup
  const { past, resume, setResume, step } = usePastConversations(projectId, tool)
  const focusSession = useStore((s) => s.focusSession)
  const askComposerFocus = useStore((s) => s.askComposerFocus)
  const draft = useStore((s) => s.newSessionDraft)
  const setDraft = useStore((s) => s.setDraft)

  const start = async () => {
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
      if (draft) setDraft(created.id, { ...EMPTY_DRAFT, text: draft })
      askComposerFocus(created.id, draft ? draft.indexOf('\n') : undefined)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      align="top"
      title={
        <span className="flex items-baseline gap-1.5">
          <span className="shrink-0">New session</span> <span className="text-ink-faint">·</span>{' '}
          <span className="truncate text-ink-muted">{project?.name}</span>
          <MachineTag machine={machine} testId="new-session-machine" className="self-center font-normal" />
        </span>
      }
      onClose={onClose}
      onSubmit={() => void start()}
      onKeyDown={(e) => {
        if (!e.defaultPrevented && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && past.status === 'ok' && !isTextEntry(e.target)) {
          e.preventDefault()
          step(e.key === 'ArrowDown' ? 1 : -1)
        }
      }}
      error={error}
      errorTestId="create-session-error"
      action={
        <Button
          type="submit"
          variant="primary"
          autoFocus
          disabled={busy || blocked || gitLoading || (!!project && !project.trusted)}
          data-testid="create-session-confirm"
        >
          {busy ? (resume ? 'Loading…' : 'Starting…') : resume ? 'Load' : 'Start'}
        </Button>
      }
      testId="new-session-dialog"
    >
      <Segmented
        label="Tool"
        value={tool}
        onChange={setTool}
        options={allTools.map((t) => ({
          value: t.name,
          label: t.label,
          testId: `tool-option-${t.name}`,
          title: info(t.name)?.detail,
          dim: !!tools && !usable(t.name),
        }))}
      />
      <ToolSetupLine
        status={info(tool)}
        label={toolMeta.label}
        login={toolMeta.login}
        machine={machine}
        shown={!!tool && blocked}
        redetect={redetect}
        testId="tool-blocked"
        className="text-xs leading-body text-ink-muted"
      />
      <Fold open={!tool && !anyReady}>
        <p data-testid="no-agent-ready">No agent is ready on {machineName ?? 'this computer'}. Pick one to see how to set it up.</p>
      </Fold>
      {detectError && <LoadFailed what="which tools are installed" error={detectError} onRetry={() => void redetect()} testId="tool-detect-failed" />}
      <Fold open={!!tool}>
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
      </Fold>

      {project && !project.trusted && (
        <div data-testid="session-untrusted">
          <p>Project &quot;{project.name}&quot; is not trusted: {UNTRUSTED_OFF} until you trust it.</p>
          <TrustProjectButton projectId={project.id} testId="session-untrusted-trust" className="mt-1.5" />
        </div>
      )}
      {running.length > 0 && (
        <p data-testid="concurrent-warning">
          {running.length} sessions are already running in this directory. Editing the same files can lose
          changes.
        </p>
      )}
      {gitLoading && <SkeletonLines lines={2} label="Loading the git state" testId="new-session-git-loading" />}
      {isRepo && (
        <CheckRow checked={worktree} onChange={setWorktree} testId="worktree-toggle">
          Run in a git worktree
          <span className="text-ink-faint"> — own branch and directory, can’t touch the others’ files</span>
        </CheckRow>
      )}
      {isRepo && worktree && <WorktreeOptions setup={setup} />}
    </Dialog>
  )
}
