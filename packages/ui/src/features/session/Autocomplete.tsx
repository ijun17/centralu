import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type { CommandInfo } from '@cc/protocol/client'
import { pathText } from '../../app/format.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { loadErrorText, useLoad } from '../../app/useLoad.js'
import { useStore } from '../../store/store.js'
import { filesView, skillsView, type FileAnswer, type Skills } from './autocompleteState.js'
import { GUI_COMMANDS } from './guiCommands.js'
import { OptionRow } from '../../components/OptionRow.jsx'
import { NameAndNote } from '../../components/NameAndNote.jsx'

export type Suggestion = { value: string; label: string; hint: string | ReactElement }

const EMPTY_MAP: Record<string, never> = {}

export function scoreCommand(name: string, query: string): number | null {
  const n = name.toLowerCase()
  const q = query.toLowerCase()
  if (!q) return 100 - Math.min(n.length, 40)

  if (n === q) return 1000
  if (n.startsWith(q)) return 800 - Math.min(n.length - q.length, 60)

  const boundary = n.split(/[-:_/]/).some((part) => part.startsWith(q))
  if (boundary) return 500 - Math.min(n.length, 60)

  if (q.length <= 2) return null
  return n.includes(q) ? 200 - Math.min(n.length, 60) : null
}

export function detectTrigger(
  text: string,
  caret: number,
): { kind: 'command' | 'file'; query: string; start: number } | null {
  const before = text.slice(0, caret)

  const slash = /^\/([\w:-]*)$/.exec(before)
  if (slash) return { kind: 'command', query: slash[1] ?? '', start: 0 }

  const at = /(^|\s)@([^\s]*)$/.exec(before)
  if (at) return { kind: 'file', query: at[2] ?? '', start: caret - (at[2] ?? '').length - 1 }

  return null
}

const FILE_SEARCH_WAIT_MS = 1500

function searchKey(projectId: string, query: string): string {
  return `${projectId}\n${query}`
}

export function useAutocomplete({
  sessionId,
  projectId,
  text,
  caret,
  enabled,
  atSource = 'files',
}: {
  sessionId: string
  projectId: string
  text: string
  caret: number
  enabled: boolean
  atSource?: 'files' | 'sessions'
}) {
  const platform = usePlatform()
  const [gaveUp, setGaveUp] = useState<string | null>(null)
  const [index, setIndex] = useState(0)

  const trigger = useMemo(() => (enabled ? detectTrigger(text, caret) : null), [enabled, text, caret])

  const wantSessions = atSource === 'sessions' && trigger?.kind === 'file'
  const sessionMap = useStore((s) => (wantSessions ? s.sessions : EMPTY_MAP))
  const projectMap = useStore((s) => (wantSessions ? s.projects : EMPTY_MAP))
  const sessions = useMemo(() => Object.values(sessionMap), [sessionMap])
  const projectNames = useMemo(
    () => Object.fromEntries(Object.values(projectMap).map((p) => [p.id, p.name])),
    [projectMap],
  )

  const live = useStore((s) => !!s.sessions[sessionId]?.live)
  const wantCommands = trigger?.kind === 'command'
  const [askedFor, setAskedFor] = useState<string | null>(null)
  if (wantCommands && askedFor !== sessionId) setAskedFor(sessionId)
  const [asks, setAsks] = useState(0)
  const [askAgain, setAskAgain] = useState(false)
  if (wantCommands && askAgain) {
    setAskAgain(false)
    setAsks((n) => n + 1)
  }
  const skills = useLoad<Skills>(
    () => (askedFor === sessionId ? platform.agents.commands({ sessionId }).then((r) => ({ sessionId, ...r })) : null),
    [askedFor, sessionId, platform],
    [live, asks],
  )
  const skillsNow = skillsView(sessionId, skills)
  const skillsWait = skillsNow.loading || skillsNow.note !== null
  useEffect(() => {
    if (!wantCommands && skillsWait && askedFor !== null) setAskAgain(true)
  }, [wantCommands, skillsWait, askedFor])

  const fileQuery = trigger?.kind === 'file' && atSource === 'files' ? trigger.query : null
  const fileKey = fileQuery !== null ? searchKey(projectId, fileQuery) : null
  const wanted = useRef({ fileKey, fileQuery })
  wanted.current = { fileKey, fileQuery }
  const found = useLoad<FileAnswer>(
    () => {
      const { fileKey: key, fileQuery: query } = wanted.current
      if (key === null || query === null) return null
      return platform.files.search({ projectId, sessionId, query, limit: 20 }).then(
        (list) => ({ key, projectId, query, list, error: null }),
        (e: unknown) => ({ key, projectId, query, list: [], error: loadErrorText(e) }),
      )
    },
    [platform, projectId, sessionId],
    [fileKey],
  )
  useEffect(() => {
    if (fileKey === null) return
    const t = setTimeout(() => setGaveUp(fileKey), FILE_SEARCH_WAIT_MS)
    return () => clearTimeout(t)
  }, [fileKey])
  const filesNow = filesView({ fileKey, projectId, query: fileQuery, answer: found.data, gaveUp })
  const filesStale = filesNow.stale

  const items = useMemo<Suggestion[]>(() => {
    if (!trigger) return []
    if (trigger.kind === 'command') {
      const scored: { name: string; s: number; item: Suggestion }[] = [
        ...GUI_COMMANDS.map((g) => ({
          g,
          s: scoreCommand(g.name, trigger.query),
        }))
          .filter((x): x is { g: (typeof GUI_COMMANDS)[number]; s: number } => x.s !== null)
          .map(({ g, s }) => ({
            name: g.name,
            s,
            item: {
              value: `/${g.name}`,
              label: `/${g.name}`,
              hint: `${g.description} — opens in Centralu`,
            },
          })),
        ...skillsNow.commands
          .map((c) => ({ c, s: scoreCommand(c.name, trigger.query) }))
          .filter((x): x is { c: CommandInfo; s: number } => x.s !== null)
          .map(({ c, s }) => ({
            name: c.name,
            s,
            item: {
              value: `/${c.name} `,
              label: `/${c.name}`,
              hint: c.argumentHint || c.description,
            },
          })),
      ]
      return (
        scored
          .sort((a, b) => (b.s === a.s ? a.name.length - b.name.length : b.s - a.s))
          .map((x) => x.item)
      )
    }
    if (atSource === 'sessions') {
      const q = trigger.query.toLowerCase()
      return sessions
        .filter((x) => x.projectId !== null && x.name.toLowerCase().includes(q))
        .slice(0, 20)
        .map((x) => ({ value: `@${x.name} `, label: x.name, hint: projectNames[x.projectId!] ?? '' }))
    }
    return filesNow.list.map((f) => ({ value: `@${f.path} `, label: pathText(f.name), hint: <span className="font-mono">{pathText(f.path)}</span> }))
  }, [trigger, skillsNow.commands, filesNow.list, atSource, sessions, projectNames])

  useEffect(() => {
    setIndex(0)
  }, [trigger?.kind, trigger?.query])

  const apply = useCallback(
    (item: Suggestion): { text: string; caret: number } => {
      if (!trigger) return { text, caret }
      const next = text.slice(0, trigger.start) + item.value + text.slice(caret)
      return { text: next, caret: trigger.start + item.value.length }
    },
    [trigger, text, caret],
  )

  const loading = (trigger?.kind === 'command' && skillsNow.loading) || filesStale
  const note = trigger?.kind === 'command' ? skillsNow.note : filesNow.note

  return {
    open: !!trigger && (items.length > 0 || loading || note !== null),
    note,
    kind: trigger?.kind ?? null,
    items,
    index,
    loading,
    stale: filesStale,
    move: (delta: number) =>
      setIndex((i) => (items.length === 0 ? 0 : (i + delta + items.length) % items.length)),
    apply,
  }
}

export function suggestionId(listId: string, index: number): string {
  return `${listId}-${index}`
}

export function AutocompleteMenu({
  listId,
  items,
  index,
  loading,
  note = null,
  kind,
  onPick,
}: {
  listId: string
  items: Suggestion[]
  index: number
  loading: boolean
  note?: string | null
  kind: 'command' | 'file' | null
  onPick: (item: Suggestion) => void
}) {
  const listRef = useRef<HTMLUListElement>(null)

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${index}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [index])

  return (
    <div
      className="absolute bottom-full left-0 z-30 mb-1 w-full overflow-hidden rounded-md border border-line bg-surface-raised shadow-(--shadow-popover-up)"
      data-testid="autocomplete"
    >
      {loading && items.length === 0 ? (
        <p className="px-2.5 py-2 text-xs text-ink-faint" data-testid="autocomplete-loading">
          {kind === 'command' ? 'Loading skills…' : 'Searching…'}
        </p>
      ) : (
        <ul ref={listRef} id={listId} role="listbox" aria-label={kind === 'command' ? 'Commands' : 'Suggestions'} className="max-h-56 overflow-y-auto p-1">
          {items.map((item, i) => (
            <li key={item.value} role="presentation">
              <OptionRow
                id={suggestionId(listId, i)}
                role="option"
                active={i === index}
                data-idx={i}
                data-testid={`autocomplete-item-${i}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onPick(item)}
              >
                <NameAndNote note="end">
                  <span className="text-sm">{item.label}</span>
                  {item.hint && <span className="text-2xs text-ink-faint">{item.hint}</span>}
                </NameAndNote>
              </OptionRow>
            </li>
          ))}
          {loading && (
            <li role="presentation">
              <p
                className="border-t border-line px-2.5 py-1.5 text-xs text-ink-faint"
                data-testid="autocomplete-loading"
              >
                {kind === 'command' ? 'Loading skills…' : 'Searching…'}
              </p>
            </li>
          )}
          {!loading && note && (
            <li role="presentation">
              <p
                className={`px-2.5 py-1.5 text-xs text-ink-faint ${items.length > 0 ? 'border-t border-line' : ''}`}
                data-testid="autocomplete-note"
              >
                {note}
              </p>
            </li>
          )}
        </ul>
      )}
    </div>
  )
}
