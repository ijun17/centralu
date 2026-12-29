import { useRef, useState, type ReactNode } from 'react'
import { Button } from '../../components/Button.jsx'
import { Menu, MenuItem, thenClose } from '../../components/Menu.jsx'
import { TextInput } from '../../components/TextField.jsx'
import { isPlainEnter } from '../../app/keys.js'
import { useCopied } from '../../app/useCopied.js'
import { signInFailureText, type WayHere } from './setupLine.js'
import type { useToolSetupActions } from './useToolSetup.js'

type Row = (text: ReactNode, buttons?: ReactNode) => ReactNode
type Actions = ReturnType<typeof useToolSetupActions>

export function ChooseWay({
  ways,
  failed,
  optional = false,
  label,
  machineName,
  actions,
  row,
  id,
}: {
  ways: readonly WayHere[]
  failed: { reason: 'timed_out' | 'failed'; message: string } | null
  optional?: boolean
  label: string
  machineName: string | null
  actions: Actions
  row: Row
  id: (s: string) => string
}) {
  const [open, setOpen] = useState(false)
  const [asksKey, setAsksKey] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const close = () => setOpen(false)
  const then = thenClose(close)
  const pick = (way: WayHere) => (way.needs === 'key' ? setAsksKey(true) : void actions.signIn(way.id))
  const only = ways.length === 1 ? ways[0] : undefined

  if (asksKey) return <KeyField label={label} actions={actions} onDone={() => setAsksKey(false)} id={id} />
  return (
    <>
      {row(
        failed ? signInFailureText(failed) : optional ? 'Free models need no sign-in.' : `${label} is not signed in.`,
        <Button
          ref={trigger}
          size="sm"
          busy={actions.busy}
          onClick={() => (only ? pick(only) : setOpen((v) => !v))}
          {...(only ? {} : { 'aria-haspopup': 'menu', 'aria-expanded': open })}
          data-testid={id(failed ? 'retry-sign-in' : 'sign-in')}
        >
          {failed ? 'Retry' : 'Sign in'}
        </Button>,
      )}
      <Menu open={open} onClose={close} anchor={trigger.current} trigger={trigger.current} align="right" testId={id('ways')}>
        {ways.map((way) => (
          <MenuItem
            key={way.id}
            label={way.label}
            disabled={way.elsewhere}
            title={way.elsewhere ? `Opens a browser on ${machineName ?? 'that machine'}. Sign in there.` : undefined}
            onClick={then(() => pick(way))}
            testId={id(`way-${way.id}`)}
          />
        ))}
      </Menu>
    </>
  )
}

function KeyField({ label, actions, onDone, id }: { label: string; actions: Actions; onDone: () => void; id: (s: string) => string }) {
  const [key, setKey] = useState('')
  const ready = key.trim() !== '' && !actions.busy
  const save = async () => {
    if (ready && (await actions.signInWithKey(key.trim()))) onDone()
  }
  return (
    <>
      <span className="flex flex-wrap items-center gap-2">
        <TextInput
          type="password"
          size="sm"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 basis-40"
          aria-label={`${label} API key`}
          placeholder="API key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => {
            if (!isPlainEnter(e.nativeEvent)) return
            e.preventDefault()
            void save()
          }}
          data-testid={id('key')}
        />
        <span className="flex shrink-0 items-center gap-2">
          <Button size="sm" busy={actions.busy} disabled={!ready} onClick={() => void save()} data-testid={id('save-key')}>
            Save
          </Button>
          <Button size="sm" variant="ghost" onClick={onDone} data-testid={id('drop-key')}>
            Cancel
          </Button>
        </span>
      </span>
      <span className="mt-1 block text-ink-faint">{`${label} checks the key with your first message.`}</span>
    </>
  )
}

export function EnterCode({ url, code, actions, row, id, stop }: { url: string | null; code: string; actions: Actions; row: Row; id: (s: string) => string; stop: ReactNode }) {
  const { copied, copy } = useCopied()
  return row(
    <>
      Enter this code in the browser: <span className="font-mono select-all whitespace-nowrap text-ink" data-testid={id('code')}>{code}</span>
    </>,
    <>
      {url && (
        <Button size="sm" onClick={() => actions.openPage(url)} data-testid={id('open-page')}>
          Open page
        </Button>
      )}
      <Button size="sm" onClick={() => copy(code)} data-testid={id('copy-code')}>
        {copied ? 'Copied' : 'Copy code'}
      </Button>
      {stop}
    </>,
  )
}
