import { useMemo, useState } from 'react'
import { errorMessage, THEME_TOKENS, THEME_TOKEN_BY_KEY, type ThemeFileEntry } from '@cc/protocol/client'
import { useStore, usableThemeFiles } from '../../store/store.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { SettingsSelect } from './OtherChoice.jsx'
import { isPlainEnter } from '../../app/keys.js'
import { useFollowed } from '../../app/useFollowed.js'
import {
  INK_ORDER,
  READING_SURFACES,
  activeSide,
  isValidTokenValue,
  pickableThemes,
  presetFor,
  readPresetTokens,
  resolveColors,
  resolveSide,
  unusableValues,
  urgencyBreaks,
  type Rgba,
  type ThemeBase,
} from '../../app/theme.js'
import { Button } from '../../components/Button.jsx'
import { Badge } from '../../components/Badge.jsx'
import { TextInput } from '../../components/TextField.jsx'
import { SettingsGroup, SettingsRow } from './SettingsLayout.jsx'

export function ThemeSection() {
  const platform = usePlatform()
  const prefs = useStore((s) => s.prefs)
  const setPrefs = useStore((s) => s.setPrefs)
  const setToast = useStore((s) => s.setToast)
  const themeFiles = useStore((s) => s.themeFiles)
  const lastGood = useStore((s) => s.lastGoodThemes)
  const usable = useMemo(() => usableThemeFiles({ themeFiles, lastGoodThemes: lastGood }), [themeFiles, lastGood])
  const [editing, setEditing] = useState<string | null>(null)
  const fileManager = platform.capabilities.fileManagerName

  const showing = activeSide(prefs.themeMode)
  const sideKey = (side: ThemeBase) => (side === 'dark' ? 'themeDark' : 'themeLight')

  const duplicate = async () => {
    const current = resolveSide(showing, prefs[sideKey(showing)], usable)
    const file = usable.find((f) => f.id === current.id)
    const tokens = file ? { ...file.tokens } : readPresetTokens(current.preset)
    try {
      const saved = await platform.themes.save({ id: null, content: { name: `${current.name} copy`, base: current.base, tokens } })
      await useStore.getState().refreshThemes()
      await setPrefs({ [sideKey(saved.base)]: saved.id })
      setEditing(saved.id)
    } catch (e) {
      setToast(`Could not create the theme file: ${errorMessage(e)}`)
    }
  }

  const importFile = async () => {
    const path = await platform.system.pickFile({ title: 'Import a theme', extensions: ['json'] })
    if (!path) return
    try {
      const saved = await platform.themes.import({ path })
      await useStore.getState().refreshThemes()
      setToast(`Imported “${saved.name}”`)
    } catch (e) {
      setToast(`Could not import that theme: ${errorMessage(e)}`)
    }
  }

  return (
    <SettingsGroup
      testId="settings-theme"
      title="Theme"
      hint="Custom themes are files you can also edit by hand or ask an agent to write; a saved change shows at once."
    >
      <SettingsRow
        label="Theme"
        control={
          <ThemePicker
            value={resolveSide(showing, prefs[sideKey(showing)], usable).id}
            files={usable}
            onPick={(id, base) => void setPrefs({ themeMode: base, [sideKey(base)]: id })}
          />
        }
      />

      <SettingsRow
        label="Your own theme"
        hint="Customise copies the theme showing now into a file of your own."
        control={
          <>
            <Button size="sm" onClick={() => void importFile()} data-testid="settings-theme-import">
              Import…
            </Button>
            <Button size="sm" onClick={() => void duplicate()} data-testid="settings-theme-duplicate">
              Customise…
            </Button>
          </>
        }
      />

      {themeFiles.length > 0 && (
        <ul className="divide-y divide-line" data-testid="theme-files">
          {themeFiles.map((file) => (
            <ThemeFileRow
              key={file.id}
              file={file}
              shown={usable.find((f) => f.id === file.id) ?? file}
              fileManager={fileManager}
              open={editing === file.id}
              onToggle={() => setEditing(editing === file.id ? null : file.id)}
            />
          ))}
        </ul>
      )}
    </SettingsGroup>
  )
}

function ThemePicker({
  value,
  files,
  onPick,
}: {
  value: string
  files: ThemeFileEntry[]
  onPick: (id: string, base: ThemeBase) => void
}) {
  const choices = pickableThemes(files)
  return (
    <>
      <SettingsSelect
        tone="compact"
        className="w-48"
        aria-label="Theme"
        value={value}
        onChange={(e) => {
          const picked = choices.find((c) => c.id === e.target.value)
          if (picked) onPick(picked.id, picked.base)
        }}
        data-testid="settings-theme-pick"
      >
        {choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </SettingsSelect>
    </>
  )
}

function ThemeFileRow({
  file,
  shown,
  fileManager,
  open,
  onToggle,
}: {
  file: ThemeFileEntry
  shown: ThemeFileEntry
  fileManager: string
  open: boolean
  onToggle: () => void
}) {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const prefs = useStore((s) => s.prefs)
  const setPrefs = useStore((s) => s.setPrefs)
  const problems = [...file.problems, ...(file.broken ? [] : unusableValues(file))]
  const preset = useMemo(() => readPresetTokens(presetFor(shown.base).id), [shown.base])
  const breaks = useMemo(() => urgencyOf(shown, preset), [shown, preset])

  const remove = async () => {
    const res = await platform.desktopFiles.removeTheme(file.id).catch((e: unknown) => ({ supported: true, reason: errorMessage(e), failed: true }))
    if (!res.supported || 'failed' in res) {
      setToast(res.reason ?? 'Could not move the theme to the trash')
      return
    }
    const patch: Record<string, string> = {}
    if (prefs.themeDark === file.id) patch.themeDark = 'dark'
    if (prefs.themeLight === file.id) patch.themeLight = 'light'
    if (Object.keys(patch).length) await setPrefs(patch)
    await useStore.getState().refreshThemes()
  }

  return (
    <li className="px-4 py-2.5" data-testid={`theme-file-${file.id}`}>
      <div className="flex items-center gap-2">
        <span className="min-w-0 truncate text-sm text-ink">{shown.name}</span>
        <span className="text-2xs text-ink-faint">{shown.base}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="sm" onClick={onToggle} data-testid={`theme-edit-${file.id}`}>
            {open ? 'Close' : 'Edit'}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void platform.system.openInIde(file.path).catch((e: unknown) => setToast(errorMessage(e)))}
            data-testid={`theme-open-${file.id}`}
          >
            Open file
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              void platform.desktopFiles.revealTheme(file.id).then((r) => {
                if (!r.supported) setToast(r.reason ?? `Could not show it in ${fileManager}`)
              })
            }
            data-testid={`theme-reveal-${file.id}`}
          >
            Show in {fileManager}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void remove()} data-testid={`theme-delete-${file.id}`}>
            Delete
          </Button>
        </span>
      </div>
      {problems.length > 0 && (
        <ul className="mt-1 text-xs leading-body text-ink-muted" data-testid={`theme-problems-${file.id}`}>
          {file.broken && <li>The file cannot be read as a theme, so the last version that could is still showing.</li>}
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {breaks.length > 0 && (
        <ul className="mt-1 text-xs leading-body text-danger" data-testid={`theme-urgency-${file.id}`}>
          <li>The urgency order breaks: the signal has to stand out most, then text, secondary, background.</li>
          {breaks.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      )}
      {open && <TokenEditor file={file} preset={preset} />}
    </li>
  )
}

function colorsOf(file: ThemeFileEntry, preset: Record<string, string>, names: readonly string[]): Record<string, Rgba> {
  const base = Object.fromEntries(THEME_TOKENS.map((t) => [t.cssVar, preset[t.key] ?? '']))
  return resolveColors({ ...base, ...resolveSide(file.base, file.id, [file]).tokens }, names)
}

function urgencyOf(file: ThemeFileEntry, preset: Record<string, string>): string[] {
  return urgencyBreaks(colorsOf(file, preset, [...READING_SURFACES.map(([n]) => n), ...INK_ORDER.map(([n]) => n)]))
}

function swatchOf(file: ThemeFileEntry, preset: Record<string, string>, key: string, value: string): string {
  const { cssVar } = THEME_TOKEN_BY_KEY.get(key)!
  const [r, g, b] = colorsOf({ ...file, tokens: { ...file.tokens, [key]: value } }, preset, [cssVar])[cssVar]!
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`
}

function TokenEditor({ file, preset }: { file: ThemeFileEntry; preset: Record<string, string> }) {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const [name, setName] = useFollowed(file.name)
  if (file.broken) {
    return <p className="mt-2 text-xs text-ink-faint">Fix the file (Open file) to edit it here.</p>
  }
  const write = async (tokens: Record<string, string>, nextName = file.name) => {
    try {
      await platform.themes.save({ id: file.id, content: { name: nextName, base: file.base, tokens } })
      await useStore.getState().refreshThemes()
    } catch (e) {
      setToast(`Could not save the theme: ${errorMessage(e)}`)
    }
  }
  let group = ''
  return (
    <div className="mt-2" data-testid={`theme-editor-${file.id}`}>
      <label className="flex items-center gap-2 text-xs text-ink-muted">
        Name
        <TextInput
          size="sm"
          text="sm"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name !== file.name && void write(file.tokens, name.trim())}
          className="min-w-0 flex-1"
          data-testid={`theme-name-${file.id}`}
        />
      </label>
      <p className="mt-2 text-xs leading-body text-ink-faint">
        A value takes any CSS the browser accepts. An empty field falls back to the {file.base} preset.
      </p>
      <div className="mt-1 grid grid-cols-[1fr_auto_minmax(0,14rem)] items-center gap-x-2 gap-y-1">
        {THEME_TOKENS.map((token) => {
          const heading = token.group !== group
          group = token.group
          return [
            heading && (
              <Badge as="p" key={`${token.key}-group`} className="col-span-3 mt-2 tracking-caps">
                {token.group}
              </Badge>
            ),
            <TokenRow
              key={token.key}
              tokenKey={token.key}
              label={token.follows ? `${token.label} (empty: follows ${THEME_TOKEN_BY_KEY.get(token.follows)?.label ?? token.follows})` : token.label}
              kind={token.kind}
              file={file}
              preset={preset}
              onCommit={(value) => {
                const tokens = { ...file.tokens }
                if (value) tokens[token.key] = value
                else delete tokens[token.key]
                void write(tokens)
              }}
            />,
          ]
        })}
      </div>
    </div>
  )
}

function TokenRow({
  tokenKey,
  label,
  kind,
  file,
  preset,
  onCommit,
}: {
  tokenKey: string
  label: string
  kind: string
  file: ThemeFileEntry
  preset: Record<string, string>
  onCommit: (value: string) => void
}) {
  const value = file.tokens[tokenKey] ?? ''
  const [draft, setDraft] = useFollowed(value)
  const valid = draft.trim() === '' || isValidTokenValue(tokenKey, draft.trim())
  const commit = () => {
    const next = draft.trim()
    if (next === value || !valid) return
    onCommit(next)
  }
  const swatch = useMemo(() => (kind === 'color' ? swatchOf(file, preset, tokenKey, draft.trim()) : undefined), [kind, file, preset, tokenKey, draft])
  return (
    <>
      <span className="text-xs text-ink-muted" title={tokenKey}>
        {label}
      </span>
      {swatch ? (
        <input
          type="color"
          aria-label={`${label} colour`}
          value={swatch}
          onChange={(e) => {
            setDraft(e.target.value)
            onCommit(e.target.value)
          }}
          className={`h-5 w-7 cursor-pointer rounded-sm border border-line bg-transparent ${draft.trim() && valid ? '' : 'opacity-40'}`}
          data-testid={`theme-swatch-${tokenKey}`}
        />
      ) : (
        <span />
      )}
      <TextInput
        size="xs"
        font="mono"
        invalid={!valid}
        value={draft}
        placeholder="preset"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (isPlainEnter(e.nativeEvent)) commit()
        }}
        title={valid ? undefined : 'The browser does not accept this value'}
        className="min-w-0"
        data-testid={`theme-token-${tokenKey}`}
      />
    </>
  )
}
