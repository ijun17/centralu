import type { Platform } from '@cc/platform/ports'
import { errorMessage } from '@cc/protocol/client'
import { pathText } from '../../app/format.js'
import { usePresence } from '../../components/presence.js'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { assistantPanelShown } from '../../store/assistant-sessions.js'
import { newSessionProjectOf, useStore, type AppState } from '../../store/store.js'
import { useAppCatalog } from '../../store/app-catalog.js'
import { projectLabelOf } from '../../store/names.js'
import { pickFolder } from '../../app/pickFolder.js'
import { RemoteFolderDialog } from '../machines/RemoteFolderDialog.jsx'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useNavShortcut, useShortcut } from '../../app/shortcut.js'
import { Kbd } from '../../components/primitives.jsx'
import { Badge } from '../../components/Badge.jsx'
import { Button } from '../../components/Button.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { useFocusReturn } from '../../components/focusReturn.js'
import { useDialogFocus } from '../../components/dialogFocus.js'
import { composingKey } from '../../app/keys.js'
import { useKeepInView } from '../../app/useKeepInView.js'
import { useLoad } from '../../app/useLoad.js'
import { LoadFailedFold } from '../../components/LoadFailed.jsx'
import { enterMayOpen, hitsAnswer, NO_HITS, type FoundHits } from './searchHits.js'
import { ShortcutTable } from './ShortcutTable.jsx'
import { SEARCH_ANCHOR } from './SearchField.jsx'
import { OptionRow } from '../../components/OptionRow.jsx'
import { Unreached } from '../../components/Unreached.jsx'
import { NameAndNote } from '../../components/NameAndNote.jsx'

type Item =
  | { kind: 'session'; id: string; label: string; sub: string }
  | { kind: 'project'; id: string; label: string; sub: string }
  | { kind: 'action'; id: string; label: string; sub: string; run: () => void; keepOpen?: boolean }
  | { kind: 'message'; id: string; sessionId: string; seq: number; label: string; sub: string }
  | { kind: 'app'; id: string; label: string; sub: string; projectId: string; appId: string }

const FALLBACK_ANCHOR = { left: 8, bottom: 72 }
const NO_SESSIONS: AppState['sessions'] = {}

function anchorOf(within: HTMLElement | null): { left: number; bottom: number } {
  const field = document.querySelector<HTMLElement>(`[${SEARCH_ANCHOR}]`)
  if (!field || !within) return FALLBACK_ANCHOR
  let left = 0
  let top = 0
  for (let el: Element | null = field; el instanceof HTMLElement && el !== within.offsetParent; el = el.offsetParent) {
    left += el.offsetLeft
    top += el.offsetTop
  }
  return { left, bottom: top + field.offsetHeight }
}

async function openDevTab(platform: Platform): Promise<void> {
  try {
    const { url } = await platform.host.devServer({ open: true })
    if (!url) throw new Error('its server stopped')
    await platform.system.openUrl(url)
  } catch (e) {
    useStore.setState({ toast: `Could not open the dev tab: ${errorMessage(e)}` })
  }
}

export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen)
  const toggle = useStore((s) => s.togglePalette)
  const { shown, leaving } = usePresence(open)
  const sessions = useStore((s) => (shown ? s.sessions : NO_SESSIONS))
  const projects = useStore((s) => s.projects)
  const focusSession = useStore((s) => s.focusSession)
  const openSearchHit = useStore((s) => s.openSearchHit)
  const focusProject = useStore((s) => s.focusProject)
  const askComposerFocus = useStore((s) => s.askComposerFocus)
  const openGit = useStore((s) => s.openGit)
  const togglePanel = useStore((s) => s.togglePanel)
  const onAssistantPanel = useStore((s) => s.paletteOpen && assistantPanelShown(s))
  const toggleSettings = useStore((s) => s.toggleSettings)
  const toggleInbox = useStore((s) => s.toggleInbox)
  const openNewSession = useStore((s) => s.openNewSession)
  const openApp = useStore((s) => s.openApp)
  const newSessionIn = useStore((s) => newSessionProjectOf(s))
  const machines = useStore((s) => s.machines)
  const catalog = useAppCatalog()
  const platform = usePlatform()
  const sc = useShortcut()
  const nav = useNavShortcut()

  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const [keys, setKeys] = useState(false)
  const [addingOn, setAddingOn] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const asked = query.trim()
  const searching = open && asked.length >= 2
  const search = useLoad<FoundHits<{ sessionId: string; seq: number; snippet: string }>>(
    () => (searching ? platform.messages.search({ query: asked, limit: 20, unreached: true }).then((r) => ({ query: asked, ...(Array.isArray(r) ? { list: r } : r) })) : null),
    [searching, asked, platform],
    [],
    { delayMs: 150, keepLast: true },
  )
  const found = searching && !search.error ? (search.data ?? NO_HITS) : NO_HITS
  const hits = found.list
  const hitsFresh = hitsAnswer(found, query)

  const devServer = useLoad(() => (open ? platform.host.devServer() : null), [open, platform]).data?.url ?? null

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 0)
      return
    }
    setQuery('')
    setCursor(0)
    setKeys(false)
  }, [open])

  const items = useMemo<Item[]>(() => {
    const q = query.trim().toLowerCase()
    const match = (s: string) => !q || s.toLowerCase().includes(q)

    const newIn = newSessionIn ? projects[newSessionIn] : undefined
    const actions: Item[] = [
      ...(newIn
        ? [{ kind: 'action' as const, id: 'new-session', label: 'New session', sub: `in ${newIn.name}`, run: () => openNewSession(newIn.id) }]
        : []),
      { kind: 'action', id: 'assistant', label: 'Assistant', sub: 'The conversation that directs your sessions', run: () => void useStore.getState().openAssistant() },
      { kind: 'action', id: 'grid', label: 'Grid', sub: 'Sessions and mini apps side by side', run: () => useStore.getState().setView('grid') },
      { kind: 'action', id: 'report', label: 'Report', sub: 'The HTML reports agents made', run: () => useStore.getState().openReport(null) },
      { kind: 'action', id: 'add-project', label: 'Add a project', sub: 'A folder on this computer', run: () => void pickFolder(platform) },
      ...Object.entries(machines)
        .filter(([, m]) => m.status === 'connected')
        .map<Item>(([id, m]) => ({ kind: 'action', id: `add-project-${id}`, label: 'Add a project', sub: `A folder on ${m.name}`, run: () => setAddingOn(id) })),
      { kind: 'action', id: 'settings', label: 'Open settings',
      sub: 'Notifications · appearance · permissions', run: () => toggleSettings(true) },
      { kind: 'action', id: 'shortcuts', label: 'Keyboard shortcuts', sub: 'The keys on this keyboard', run: () => setKeys(true), keepOpen: true },
      { kind: 'action', id: 'open-git', label: 'Open Git', sub: 'Changes · history · branches', run: () => openGit() },
      { kind: 'action', id: 'toggle-sidebar', label: 'Sidebar', sub: `${sc('mod', 'B')} · projects · sessions`, run: () => useStore.getState().toggleSidebar() },
      { kind: 'action', id: 'toggle-panel', ...(onAssistantPanel ? { label: 'Sessions panel', sub: `${sc('mod', 'alt', 'B')} · the Assistant's sessions` } : { label: 'Evidence panel', sub: `${sc('mod', 'alt', 'B')} · changes · files` }), run: () => togglePanel() },
      { kind: 'action', id: 'nav-back', label: 'Go back', sub: `${nav(-1)} · the screen before`, run: () => useStore.getState().goBack() },
      { kind: 'action', id: 'nav-forward', label: 'Go forward', sub: `${nav(1)} · the screen after`, run: () => useStore.getState().goForward() },
      { kind: 'action', id: 'waiting', label: 'Waiting list', sub: `${sc('mod', 'I')} · everything waiting on you`, run: () => toggleInbox(true) },
      { kind: 'action', id: 'schedules', label: 'Schedules', sub: 'What starts by itself, and when', run: () => useStore.getState().toggleSchedules(true) },
      {
        kind: 'action',
        id: 'next-waiting',
        label: 'Jump to next waiting',
        sub: `${sc('mod', '⇧A')} · newest first`,
        run: () => useStore.getState().openNextWaiting(),
      },
      ...(devServer ? [{ kind: 'action' as const, id: 'dev-tab', label: 'Open the dev tab', sub: `${devServer} · in your browser`, run: () => void openDevTab(platform) }] : []),
    ]

    return [
      ...Object.values(sessions)
        .filter((s) => match(s.name))
        .slice(0, 8)
        .map<Item>((s) => ({
          kind: 'session',
          id: s.id,
          label: s.name,
          sub: projectLabelOf(projects, s.projectId),
        })),
      ...Object.values(projects)
        .filter((p) => match(p.name))
        .slice(0, 5)
        .map<Item>((p) => ({ kind: 'project', id: p.id, label: p.name, sub: pathText(p.path) })),
      ...(q
        ? catalog.external
            .filter((a) => match(a.title))
            .slice(0, 5)
            .map<Item>((a) => ({ kind: 'app', id: a.key, label: a.title, sub: projectLabelOf(projects, a.projectId), projectId: a.projectId, appId: a.appId }))
        : []),
      ...actions.filter((a) => match(a.label)),
      ...hits.slice(0, 10).map<Item>((h) => ({
        kind: 'message',
        id: `${h.sessionId}-${h.seq}`,
        sessionId: h.sessionId,
        seq: h.seq,
        label: h.snippet.trim().slice(0, 80),
        sub: sessions[h.sessionId]?.name ?? 'Chat',
      })),
    ]
  }, [
    query,
    sessions,
    projects,
    hits,
    catalog,
    newSessionIn,
    openNewSession,
    openGit,
    togglePanel,
    onAssistantPanel,
    toggleSettings,
    toggleInbox,
    devServer,
    machines,
    platform,
    sc,
    nav,
  ])

  const choose = useCallback(
    (item: Item) => {
      const go = (id: string) => {
        focusSession(id)
        askComposerFocus(id)
      }
      if (item.kind === 'session') {
        go(item.id)
      } else if (item.kind === 'message') {
        openSearchHit(item.sessionId, item.seq)
      } else if (item.kind === 'project') {
        const first = Object.values(sessions).find((s) => s.projectId === item.id)
        if (first) go(first.id)
        else focusProject(item.id)
      } else if (item.kind === 'app') {
        openApp(item.projectId, item.appId)
      } else {
        item.run()
        if (item.keepOpen) return
      }
      toggle(false)
    },
    [focusSession, focusProject, askComposerFocus, openSearchHit, openApp, sessions, toggle],
  )

  useLayoutEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (composingKey(e)) return
      if (keys) {
        if (e.key !== 'Escape') return
        e.preventDefault()
        setKeys(false)
        setTimeout(() => inputRef.current?.focus(), 0)
        return
      }
      if (e.key === 'ArrowDown') setCursor((c) => Math.min(c + 1, items.length - 1))
      else if (e.key === 'ArrowUp') setCursor((c) => Math.max(c - 1, 0))
      else if (e.key === 'Enter') {
        const item = items[cursor]
        if (item && enterMayOpen(item, hitsFresh)) choose(item)
      } else if (e.key === 'Escape') toggle(false)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, keys, items, cursor, choose, toggle, hitsFresh])

  const panelRef = useRef<HTMLDivElement>(null)
  useFocusReturn(open, panelRef)
  const dialog = useDialogFocus(panelRef, open)
  useKeepInView(panelRef, cursor)
  useEffect(() => {
    if (keys) panelRef.current?.focus({ preventScroll: true })
  }, [keys])
  const listId = useId()
  const optionId = (i: number) => `${listId}-${i}`

  const catcher = useRef<HTMLDivElement>(null)
  const [anchor, setAnchor] = useState(FALLBACK_ANCHOR)
  useLayoutEffect(() => {
    if (!shown) return
    const read = () => {
      const next = anchorOf(catcher.current)
      setAnchor((prev) => (prev.left === next.left && prev.bottom === next.bottom ? prev : next))
    }
    read()
    window.addEventListener('resize', read)
    return () => window.removeEventListener('resize', read)
  }, [shown])
  const adding = addingOn && <RemoteFolderDialog machine={addingOn} onClose={() => setAddingOn(null)} />
  if (!shown) return adding || null

  return (
    <>
    {adding}
    <div
      ref={catcher}
      className={`absolute inset-0 z-40 flex items-start justify-start ${leaving ? 'pointer-events-none' : ''}`}
      style={{ paddingTop: anchor.bottom + 4, paddingLeft: anchor.left }}
      onClick={() => toggle(false)}
      data-testid="command-palette"
      data-leaving={leaving || undefined}
      inert={leaving}
    >
      <div className={`absolute inset-0 bg-scrim backdrop-blur-[2px] ${leaving ? 'cc-fade-out' : 'cc-fade'}`} />
      <command-palette
        ref={panelRef}
        {...dialog}
        aria-label="Command palette"
        className={`relative block w-[600px] max-w-[calc(92vw/var(--text-zoom))] overflow-hidden rounded-lg border border-line bg-surface-side shadow-(--shadow-modal) outline-none ${
          leaving ? 'cc-drop-out' : 'cc-drop'
        }`}
        onClick={(e) => e.stopPropagation()}
        data-testid="palette-panel"
      >
        {keys ? (
          <PaletteShortcuts
            onBack={() => {
              setKeys(false)
              setTimeout(() => inputRef.current?.focus(), 0)
            }}
          />
        ) : (
          <>
            <input
              ref={inputRef}
              role="combobox"
              aria-expanded={items.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={items[cursor] ? optionId(cursor) : undefined}
              aria-label="Search sessions, projects, mini apps, messages"
              className="w-full border-b border-line bg-transparent px-4 py-3 text-md text-ink placeholder:text-ink-faint focus:outline-none"
              placeholder="Search sessions, projects, mini apps, messages"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setCursor(0)
              }}
              data-testid="palette-input"
            />
            <LoadFailedFold what="the message search" error={searching ? search.error : null} onRetry={() => void search.reload()} className="px-4 py-2" testId="palette-search-failed" />
            <ul id={listId} role="listbox" aria-label="Results" className="max-h-[calc(50vh/var(--text-zoom))] overflow-y-auto p-1">
              {items.length === 0 ? (
                <EmptyState as="li" role="presentation" size="sm" className="px-4 py-6 text-center" testId="palette-empty">
                  No results
                </EmptyState>
              ) : (
                items.map((item, i) => (
                  <palette-row key={`${item.kind}-${item.id}`} role="presentation" name={item.label} kind={item.kind} selected={i === cursor} className="block">
                    <OptionRow
                      id={optionId(i)}
                      role="option"
                      active={i === cursor}
                      onClick={() => choose(item)}
                      data-testid={`palette-item-${item.kind}`}
                    >
                      <Badge className="w-10 shrink-0">
                        {item.kind === 'session'
                          ? 'Session'
                          : item.kind === 'project'
                            ? 'Folder'
                            : item.kind === 'message'
                              ? 'Chat'
                              : item.kind === 'app'
                                ? 'Mini app'
                                : 'Action'}
                      </Badge>
                      <NameAndNote note="end" anyLength={item.kind !== 'action'}>
                        <span className="text-md text-ink" title={item.kind === 'action' ? undefined : item.label}>{item.label}</span>
                        <span className="text-xs text-ink-faint">{item.sub}</span>
                      </NameAndNote>
                    </OptionRow>
                  </palette-row>
                ))
              )}
            </ul>
            <Unreached what="messages" unreached={found.unreached} className="px-4 py-2" testId="palette-not-searched" />
            <footer className="flex items-center gap-1 border-t border-line px-3 py-1.5 text-2xs text-ink-faint">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd> Move
              <Kbd>↵</Kbd> Open
              <Kbd>esc</Kbd> Close
            </footer>
          </>
        )}
      </command-palette>
    </div>
    </>
  )
}

function PaletteShortcuts({ onBack }: { onBack: () => void }) {
  return (
    <div data-testid="palette-shortcuts">
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <h2 className="text-md text-ink">Keyboard shortcuts</h2>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={onBack} data-testid="palette-shortcuts-back">
          Back
        </Button>
      </div>
      <div className="max-h-[calc(50vh/var(--text-zoom))] overflow-y-auto">
        <ShortcutTable />
      </div>
      <footer className="flex items-center gap-1 border-t border-line px-3 py-1.5 text-2xs text-ink-faint">
        <Kbd>esc</Kbd> Back
      </footer>
    </div>
  )
}
