import { useEffect, useMemo } from 'react'
import { errorMessage, looksOf, type PageFile } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { lookOf } from '../../app/theme.js'
import { Button } from '../../components/Button.jsx'
import { unused } from '../../page/unused.js'
import { useStore } from '../../store/store.js'
import { SettingsSelect } from './OtherChoice.jsx'
import { SettingsGroup, SettingsRow } from './SettingsLayout.jsx'

export function LookSection() {
  const prefs = useStore((s) => s.prefs)
  const setPrefs = useStore((s) => s.setPrefs)
  const files = useStore((s) => s.pages)
  useEffect(() => void useStore.getState().refreshPages(), [])
  const { themes, pages } = useMemo(() => looksOf(files), [files])
  const pickTheme = (id: string) => {
    const base = themes.find((t) => t.id === id)?.base
    if (base) void setPrefs({ themeMode: base, [base === 'dark' ? 'themeDark' : 'themeLight']: id })
  }
  return (
    <SettingsGroup testId="settings-look" title="Look" hint="Ask the Assistant to change how Centralu looks, also its text size and fonts. This is new and may still change.">
      <SettingsRow label="Theme" control={<Pick label="Theme" choices={themes} value={lookOf(prefs, files).id} onPick={pickTheme} testId="settings-theme-pick" />} />
      <SettingsRow
        label="Page"
        hint={pages.length === 0 ? 'To get one of your own, tell the Assistant what you want to look different.' : undefined}
        control={
          <Pick
            label="Page"
            choices={[{ id: '', name: 'Centralu’s own' }, ...pages]}
            value={pages.find((p) => p.id === prefs.pages?.at(-1))?.id ?? ''}
            onPick={(id) => void setPrefs({ pages: id ? [id] : [] })}
            testId="settings-page-pick"
          />
        }
      />
      {files.map((file) => (
        <LookRow key={file.name} file={file} />
      ))}
    </SettingsGroup>
  )
}

function Pick({ label, choices, value, onPick, testId }: { label: string; choices: readonly { id: string; name: string }[]; value: string; onPick: (id: string) => void; testId: string }) {
  return (
    <SettingsSelect tone="compact" className="w-48" aria-label={label} value={value} onChange={(e) => onPick(e.target.value)} data-testid={testId}>
      {choices.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </SettingsSelect>
  )
}

function LookRow({ file }: { file: PageFile }) {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const says = useMemo(() => unused(file.text), [file.text])
  const look = useMemo(() => [...looksOf([file]).themes, ...looksOf([file]).pages].find((l) => l.id === file.name), [file])
  const failed = (e: unknown) => setToast(errorMessage(e))
  return (
    <SettingsRow
      testId={`page-file-${file.name}`}
      label={
        <>
          {look?.name} <span className="ml-1 text-2xs text-ink-faint">{look?.base ? `theme, ${look.base}` : 'page'}</span>
        </>
      }
      hint={says.length > 0 ? says.map((line) => <p key={line}>{line}</p>) : undefined}
      control={
        <>
          <Button variant="ghost" size="sm" onClick={() => void platform.system.openInIde(file.path).catch(failed)} data-testid={`page-open-${file.name}`}>
            Open file
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void platform.pages.remove({ name: file.name }).catch(failed)} data-testid={`page-delete-${file.name}`}>
            Delete
          </Button>
        </>
      }
    />
  )
}
