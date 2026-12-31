import { useState } from 'react'
import { errorMessage, type AllowedProgram } from '@cc/protocol/client'
import { formatDay } from '../../app/format.js'
import { useCopied } from '../../app/useCopied.js'
import { useLoad } from '../../app/useLoad.js'
import { Button } from '../../components/Button.jsx'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { TextField } from '../../components/TextField.jsx'
import { useStore } from '../../store/store.js'
import { SettingsEmpty, SettingsGroup, SettingsRow } from './SettingsLayout.jsx'

export function ProgramsGroup() {
  const platform = useStore((s) => s.platform)
  const heard = useStore((s) => s.programsHeard)
  const programs = useLoad(() => platform?.programs.list() ?? null, [platform], [heard])
  const [allowing, setAllowing] = useState(false)
  return (
    <SettingsGroup
      testId="programs"
      title="Programs"
      hint="Programs you allowed to work with Centralu on this computer, such as a chat bot"
      action={
        !allowing && (
          <Button size="sm" onClick={() => setAllowing(true)} data-testid="programs-allow-open">
            Allow a program…
          </Button>
        )
      }
    >
      {allowing && <AllowProgram onDone={() => setAllowing(false)} />}
      {programs.error !== null && <LoadFailed what="the programs" error={programs.error} onRetry={() => void programs.reload()} className="px-4 py-3" testId="programs-failed" />}
      {programs.data?.length === 0 && !allowing && <SettingsEmpty>No programs yet. Allow one to get a key for it.</SettingsEmpty>}
      {programs.data?.map((p) => (
        <SettingsRow
          key={p.id}
          testId={`program-${p.id}`}
          label={p.name}
          hint={`${p.connected ? 'Connected now' : 'Not connected'} · allowed ${formatDay(p.created)}`}
          control={
            <Button variant="danger-quiet" size="sm" onClick={() => void revoke(p)} data-testid={`program-revoke-${p.id}`} title="Its connection is closed, and its key no longer works">
              Revoke
            </Button>
          }
        />
      ))}
    </SettingsGroup>
  )
}

async function revoke(p: AllowedProgram): Promise<void> {
  const { platform, setToast } = useStore.getState()
  await platform?.programs.revoke({ programId: p.id }).catch((e: unknown) => setToast(`Could not revoke ${p.name}: ${errorMessage(e)}`))
}

function AllowProgram({ onDone }: { onDone: () => void }) {
  const platform = useStore((s) => s.platform)
  const [name, setName] = useState('')
  const [allowed, setAllowed] = useState<{ program: AllowedProgram; key: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { copied, copy } = useCopied()
  if (allowed) {
    return (
      <div className="cc-fade px-4 py-3 text-xs leading-body text-ink-muted" data-testid="programs-key">
        <p className="text-ink">Copy this key into {allowed.program.name}. It is shown only once.</p>
        <p className="mt-0.5">If it gets lost, revoke the program and allow it again.</p>
        <code className="mt-2 block break-all rounded-md border border-line bg-surface-floor px-2 py-1 font-mono text-ink" data-testid="programs-key-text">
          {allowed.key}
        </code>
        <div className="mt-2 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onDone} data-testid="programs-key-done">
            Done
          </Button>
          <Button variant="primary" size="sm" autoFocus onClick={() => copy(allowed.key)}>
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
      </div>
    )
  }
  return (
    <form
      className="cc-fade px-4 py-3"
      data-testid="programs-allow-form"
      onSubmit={(e) => {
        e.preventDefault()
        setBusy(true)
        void platform?.programs
          .allow({ name })
          .then(setAllowed, (err: unknown) => setError(`Could not allow it: ${errorMessage(err)}`))
          .finally(() => setBusy(false))
      }}
    >
      <p className="mb-2 text-xs leading-body text-ink">
        It can read all your sessions and run commands on this computer and on linked ones. So can anyone whose messages it passes on.
      </p>
      <TextField label="Name" hint="shown at its messages" placeholder="Chat bot" autoFocus value={name} onChange={(e) => setName(e.target.value)} error={error} data-testid="programs-name" />
      <div className="mt-2 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button variant="primary" size="sm" type="submit" busy={busy} disabled={!name.trim()} data-testid="programs-allow">
          Allow
        </Button>
      </div>
    </form>
  )
}
