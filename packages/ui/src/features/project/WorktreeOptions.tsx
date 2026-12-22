import { formatBytes } from '../../app/format.js'
import { Button } from '../../components/Button.jsx'
import { TextField } from '../../components/TextField.jsx'
import type { useWorktreeSetup } from './useWorktreeSetup.js'

export function WorktreeOptions({ setup }: { setup: ReturnType<typeof useWorktreeSetup> }) {
  const {
    branch, setBranch, trunk, baseValue, setBase, branches, ignored, installCommand, envFiles,
    savedSetup, setupOpen, setSetupOpen, setupCommand, setSetupCommand, copyFiles, setCopyFiles, picks, pickedBytes,
  } = setup
  return (
    <div
      className="space-y-2.5 rounded-md border border-line bg-surface-raised p-2.5"
      data-testid="worktree-options"
    >
      <TextField
        label="Branch"
        hint="blank = centralu/<session id>"
        value={branch}
        onChange={(e) => setBranch(e.target.value)}
        placeholder="feature/…"
        data-testid="worktree-branch-input"
        spellCheck={false}
        font="mono"
      />
      <TextField
        label="From"
        hint="the new branch forks from here"
        value={baseValue}
        onChange={(e) => setBase(e.target.value)}
        list="worktree-base-options"
        placeholder={trunk || 'current branch'}
        data-testid="worktree-base-input"
        spellCheck={false}
        font="mono"
      />
      <datalist id="worktree-base-options">
        {(branches ?? []).map((b) => (
          <option key={b.name} value={b.name} />
        ))}
      </datalist>
      {setupOpen ? (
        <div className="space-y-2.5" data-testid="worktree-setup-edit">
          {!savedSetup && (installCommand || envFiles.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5" data-testid="worktree-first-suggestions">
              <span className="text-2xs text-ink-faint">Suggested for a new worktree:</span>
              {installCommand && (
                <Button
                  size="xs"
                  className="font-mono"
                  data-testid="suggest-install"
                  onClick={() => setSetupCommand(setupCommand.trim() === installCommand ? '' : installCommand)}
                >
                  {setupCommand.trim() === installCommand ? '✓ ' : ''}run {installCommand}
                </Button>
              )}
              {envFiles.length > 0 && (
                <Button
                  size="xs"
                  className="font-mono"
                  data-testid="suggest-env"
                  onClick={() => {
                    const all = envFiles.every((f) => picks.includes(f))
                    setCopyFiles((all ? picks.filter((f) => !envFiles.includes(f)) : [...new Set([...picks, ...envFiles])]).join(', '))
                  }}
                >
                  {envFiles.every((f) => picks.includes(f)) ? '✓ ' : ''}copy {envFiles.join(', ')}
                </Button>
              )}
            </div>
          )}
          <TextField
            label="Setup command"
            hint="runs once, in the new worktree"
            value={setupCommand}
            onChange={(e) => setSetupCommand(e.target.value)}
            placeholder="pnpm install"
            data-testid="worktree-setup-command"
            spellCheck={false}
            font="mono"
          />
          <TextField
            label="Copy from the project"
            hint="comma-separated"
            value={copyFiles}
            onChange={(e) => setCopyFiles(e.target.value)}
            placeholder=".env.local"
            data-testid="worktree-copy-files"
            spellCheck={false}
            font="mono"
          />
          {ignored && ignored.length > 0 && (
            <div className="-mt-1" data-testid="worktree-ignored-suggestions">
              <ul className="flex flex-wrap gap-1">
                {ignored.map((e) => {
                  const picked = picks.includes(e.path)
                  return (
                    <li key={e.path}>
                      <Button
                        variant="choice"
                        size="xs"
                        className="font-mono"
                        aria-pressed={picked}
                        data-testid={`ignored-${e.path}`}
                        onClick={() => {
                          const next = picked
                            ? picks.filter((f) => f !== e.path)
                            : [...picks, e.path]
                          setCopyFiles(next.join(', '))
                        }}
                      >
                        {e.path}
                        {e.bytes !== null && (
                          <span className="ml-1 text-ink-faint">{formatBytes(e.bytes)}</span>
                        )}
                      </Button>
                    </li>
                  )
                })}
              </ul>
              {picks.length > 0 && (
                <p className="mt-1.5 text-2xs text-ink-faint" data-testid="copy-total">
                  {picks.length} to copy{pickedBytes > 0 ? ` · ~${formatBytes(pickedBytes)}` : ''}
                  {pickedBytes > 1024 ** 3 && (
                    <span className="text-ink-muted"> — every worktree pays this again</span>
                  )}
                </p>
              )}
            </div>
          )}
        </div>
      ) : (
        <Button
          size="xs"
          data-testid="worktree-setup-summary"
          onClick={() => setSetupOpen(true)}
          className="block w-full truncate text-left font-mono"
          title="Edit worktree setup"
        >
          {savedSetup?.command ? `setup: ${savedSetup.command}` : 'setup: (none)'}
          {savedSetup?.copyFiles.length ? ` · copies: ${savedSetup.copyFiles.join(', ')}` : ''}
        </Button>
      )}
    </div>
  )
}
