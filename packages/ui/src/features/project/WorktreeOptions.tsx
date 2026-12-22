import type { ReactNode } from 'react'
import { formatBytes } from '../../app/format.js'
import { Button } from '../../components/Button.jsx'
import { TextInput } from '../../components/TextField.jsx'
import type { useWorktreeSetup } from './useWorktreeSetup.js'

export function WorktreeOptions({ setup }: { setup: ReturnType<typeof useWorktreeSetup> }) {
  const {
    branch, setBranch, trunk, baseValue, setBase, branches, ignored, installCommand, envFiles,
    savedSetup, setupOpen, setSetupOpen, setupCommand, setSetupCommand, copyFiles, setCopyFiles, picks, pickedBytes,
  } = setup
  return (
    <div
      className="mt-2 space-y-2.5 rounded-md border border-line bg-surface-raised p-2.5"
      data-testid="worktree-options"
    >
      <Field label="Branch" hint="blank = centralu/<session id>">
        <TextInput
          type="text"
          value={branch}
          onChange={(e) => setBranch(e.target.value)}
          placeholder="feature/…"
          data-testid="worktree-branch-input"
          spellCheck={false}
          font="mono"
          className="w-full"
        />
      </Field>
      <Field label="From" hint="the new branch forks from here">
        <TextInput
          type="text"
          value={baseValue}
          onChange={(e) => setBase(e.target.value)}
          list="worktree-base-options"
          placeholder={trunk || 'current branch'}
          data-testid="worktree-base-input"
          spellCheck={false}
          font="mono"
          className="w-full"
        />
        <datalist id="worktree-base-options">
          {(branches ?? []).map((b) => (
            <option key={b.name} value={b.name} />
          ))}
        </datalist>
      </Field>
      {setupOpen ? (
        <div className="space-y-2.5" data-testid="worktree-setup-edit">
          {!savedSetup && (installCommand || envFiles.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5" data-testid="worktree-first-suggestions">
              <span className="text-2xs text-ink-faint">Suggested for a new worktree:</span>
              {installCommand && (
                <Button
                  variant="subtle"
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
                  variant="subtle"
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
          <Field label="Setup command" hint="runs once, in the new worktree">
            <TextInput
              type="text"
              value={setupCommand}
              onChange={(e) => setSetupCommand(e.target.value)}
              placeholder="pnpm install"
              data-testid="worktree-setup-command"
              spellCheck={false}
              font="mono"
              className="w-full"
            />
          </Field>
          <Field label="Copy from the project" hint="comma-separated">
            <TextInput
              type="text"
              value={copyFiles}
              onChange={(e) => setCopyFiles(e.target.value)}
              placeholder=".env.local"
              data-testid="worktree-copy-files"
              spellCheck={false}
              font="mono"
              className="w-full"
            />
            {ignored && ignored.length > 0 && (
              <div className="mt-1.5" data-testid="worktree-ignored-suggestions">
                <ul className="flex flex-wrap gap-1">
                  {ignored.map((e) => {
                    const picked = picks.includes(e.path)
                    return (
                      <li key={e.path}>
                        <button
                          type="button"
                          data-testid={`ignored-${e.path}`}
                          onClick={() => {
                            const next = picked
                              ? picks.filter((f) => f !== e.path)
                              : [...picks, e.path]
                            setCopyFiles(next.join(', '))
                          }}
                          className={`rounded-md border px-1.5 py-0.5 font-mono text-2xs transition-colors ${
                            picked
                              ? 'border-ink-muted bg-surface-hover/40 text-ink'
                              : 'border-line text-ink-faint hover:border-line-strong hover:text-ink-muted'
                          }`}
                        >
                          {e.path}
                          {e.bytes !== null && (
                            <span className="ml-1 text-ink-faint">{formatBytes(e.bytes)}</span>
                          )}
                        </button>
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
          </Field>
        </div>
      ) : (
        <Button
          variant="subtle"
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

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-1 text-2xs text-ink-muted">
        {label}
        {hint && <span className="text-ink-faint"> · {hint}</span>}
      </p>
      {children}
    </div>
  )
}
