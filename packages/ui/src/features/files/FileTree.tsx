import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { errorMessage, wireParent, type FsEntry } from '@cc/protocol/client'
import { pathText } from '../../app/format.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { CheckRow } from '../../components/CheckRow.jsx'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { useStore, type AppState } from '../../store/store.js'
import { useProjectMachine } from '../../store/selectors.js'
import { useRemoteIde, type RemoteIde } from '../machines/remoteIde.js'
import { ChevronIcon } from '../../components/icons.jsx'
import { iconForFile } from './fileIcon.js'
import { hasDragFiles, hasDragPath, readDragPath, setDragPath } from './dragPath.js'
import { TabActions } from './tabActions.jsx'
import { Menu, MenuDivider, MenuItem, thenClose } from '../../components/Menu.jsx'
import { contextMenu, type MenuPoint } from '../../components/contextMenu.js'
import { useHeld } from '../../components/presence.js'

export function FileTree({ projectId }: { projectId: string }) {
  const showIgnored = useStore((s) => s.showIgnored)
  const setShowIgnored = useStore((s) => s.setShowIgnored)
  const [version, setVersion] = useState<Record<string, number>>({})
  const [menu, setMenu] = useState<MenuState | null>(null)

  const refresh = useCallback((...dirs: string[]) => {
    setVersion((v) => {
      const next = { ...v }
      for (const d of dirs) next[d] = (next[d] ?? 0) + 1
      return next
    })
  }, [])

  const platform = usePlatform()
  const expanded = useStore((s) => s.expandedDirs[projectId])
  const connected = useStore((s) => s.connection === 'connected')
  const hostResyncs = useStore((s) => s.hostResyncs)
  useEffect(() => {
    if (!connected) return
    void useStore.getState().watchProjectDirs(projectId, ['', ...(expanded ?? [])])
  }, [projectId, expanded, connected, hostResyncs])
  const resyncsSeen = useRef(hostResyncs)
  useEffect(() => {
    if (resyncsSeen.current === hostResyncs) return
    resyncsSeen.current = hostResyncs
    refresh('', ...(useStore.getState().expandedDirs[projectId] ?? []))
  }, [hostResyncs, projectId, refresh])
  useEffect(() => {
    return () => {
      void platform.fs.watch({ projectId, paths: [] }).catch(() => {})
    }
  }, [platform, projectId])
  useEffect(
    () =>
      platform.events.subscribe((e) => {
        if (e.type === 'fs_changed' && e.projectId === projectId) refresh(...e.dirs)
      }),
    [platform, projectId, refresh],
  )

  const [hover, setHover] = useState<string | null>(null)
  const ops = useFileOps(projectId, refresh)
  const remote = useProjectMachine(projectId) !== null
  const remoteIde = useRemoteIde(projectId)
  const openMenu = useCallback(
    (target: MenuTarget, at: MenuPoint) => {
      if (!remote || remoteIde) setMenu({ target, at })
    },
    [remote, remoteIde],
  )
  const touched = useStore(useShallow((s) => touchedIn(s.sessions, projectId)))
  const ctx = useMemo(
    () => ({ projectId, touched, version, ops, openMenu, hover, setHover, remoteIde }),
    [projectId, touched, version, ops, openMenu, hover, remoteIde],
  )

  return (
    <TreeCtx.Provider value={ctx}>
      <files-view className="flex min-h-0 flex-1 flex-col" data-testid="file-tree">
        <TabActions>
          <CheckRow
            checked={showIgnored}
            onChange={setShowIgnored}
            title="Show what .gitignore hides — node_modules, build output, local files"
            testId="toggle-ignored"
          >
            Show ignored
          </CheckRow>
        </TabActions>
        <TreeRoot showIgnored={showIgnored} projectId={projectId} />
      </files-view>
      <FileMenu state={menu} close={() => setMenu(null)} />
    </TreeCtx.Provider>
  )
}

function TreeRoot({ projectId, showIgnored }: { projectId: string; showIgnored: boolean }) {
  const drop = useDropTarget('')
  return (
    <div
      className={`min-h-0 flex-1 overflow-auto py-1 ${drop.over ? 'bg-surface-hover/15' : ''}`}
      data-testid="file-drop-root"
      {...drop.handlers}
    >
      <Dir projectId={projectId} path="" depth={0} showIgnored={showIgnored} defaultOpen />
    </div>
  )
}

type MenuTarget = { path: string; name: string; isDir: boolean }
type MenuState = { target: MenuTarget; at: MenuPoint }

type TreeContext = {
  projectId: string
  touched: ReadonlySet<string>
  version: Record<string, number>
  ops: FileOps
  openMenu: (target: MenuTarget, at: MenuPoint) => void
  hover: string | null
  setHover: (dir: string | null) => void
  remoteIde: RemoteIde | null
}

const TreeCtx = createContext<TreeContext | null>(null)

function useTree(): TreeContext {
  const ctx = useContext(TreeCtx)
  if (!ctx) throw new Error('FileTree rows must be rendered inside FileTree')
  return ctx
}

function useFileOps(projectId: string, refresh: (...dirs: string[]) => void) {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)

  return useMemo(
    () => ({
      reveal: async (target: MenuTarget) => {
        try {
          const res = await platform.desktopFiles.reveal(projectId, target.path)
          if (!res.supported) setToast(res.reason ?? 'Showing files is not available here')
        } catch (e) {
          setToast(`Could not show ${target.name}: ${errorMessage(e)}`)
        }
      },
      trash: async (target: MenuTarget) => {
        try {
          const res = await platform.desktopFiles.trash(projectId, target.path)
          if (!res.supported) return setToast(res.reason ?? 'Deleting files is not available here')
          refresh(wireParent(target.path))
          setToast(`Moved to Trash: ${target.name} — put it back from there`)
        } catch (e) {
          setToast(`Could not delete ${target.name}: ${errorMessage(e)}`)
        }
      },
      move: async (from: string, toDir: string) => {
        try {
          const res = await platform.fs.move({ projectId, from, toDir })
          if (res.moved) refresh(wireParent(from), toDir)
        } catch (e) {
          setToast(errorMessage(e))
        }
      },
      importFiles: async (files: File[], toDir: string) => {
        for (const file of files) {
          try {
            await platform.fs.importFile({ projectId, toDir, name: file.name, dataBase64: await readBase64(file) })
            refresh(toDir)
          } catch (e) {
            setToast(errorMessage(e))
          }
        }
      },
    }),
    [platform, projectId, refresh, setToast],
  )
}

type FileOps = ReturnType<typeof useFileOps>

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`))
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.readAsDataURL(file)
  })
}

function useDropTarget(dir: string) {
  const { ops, hover, setHover } = useTree()
  const accepts = (dt: DataTransfer) => hasDragPath(dt) || hasDragFiles(dt)

  return {
    over: hover === dir,
    handlers: {
      onDragOver: (e: ReactDragEvent<HTMLElement>) => {
        if (!accepts(e.dataTransfer)) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = hasDragPath(e.dataTransfer) ? 'move' : 'copy'
        setHover(dir)
      },
      onDragLeave: (e: ReactDragEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHover(null)
      },
      onDrop: (e: ReactDragEvent<HTMLElement>) => {
        if (!accepts(e.dataTransfer)) return
        e.preventDefault()
        e.stopPropagation()
        setHover(null)
        const from = readDragPath(e.dataTransfer)
        if (from) return void ops.move(from, dir)
        void ops.importFiles([...e.dataTransfer.files], dir)
      },
    },
  }
}

function Dir({
  projectId,
  path,
  depth,
  showIgnored,
  defaultOpen = false,
}: {
  projectId: string
  path: string
  depth: number
  showIgnored: boolean
  defaultOpen?: boolean
}) {
  const platform = usePlatform()
  const { version } = useTree()
  const open = defaultOpen
  const stamp = version[path] ?? 0
  const trusted = useStore((s) => s.projects[projectId]?.trusted)

  const read = useLoad(() => (open ? platform.fs.listDir({ projectId, path }) : null), [open, platform, projectId, path], [stamp, trusted])
  const entries: FsEntry[] | undefined = read.data

  if (!open && depth > 0) return null
  const visible = (entries ?? []).filter((e) => showIgnored || !e.ignored)

  return (
    <ul>
      {visible.map((e) =>
        e.isDir ? (
          <DirRow key={e.path} entry={e} projectId={projectId} depth={depth} showIgnored={showIgnored} />
        ) : (
          <FileRow key={e.path} entry={e} depth={depth} />
        ),
      )}
      {entries?.length === 0 && depth === 0 && (
        <EmptyState as="li" size="sm" className="px-3 py-2">
          Empty
        </EmptyState>
      )}
      {read.error !== null && (
        <li>
          <LoadFailed
            what={depth === 0 ? 'the files' : 'this folder'}
            error={read.error}
            onRetry={() => void read.reload()}
            className="px-3 py-1"
            testId={depth === 0 ? 'file-tree-failed' : undefined}
          />
        </li>
      )}
    </ul>
  )
}

function DirRow({
  entry,
  projectId,
  depth,
  showIgnored,
}: {
  entry: FsEntry
  projectId: string
  depth: number
  showIgnored: boolean
}) {
  const open = useStore((s) => s.expandedDirs[projectId]?.includes(entry.path) ?? false)
  const toggleDir = useStore((s) => s.toggleDir)
  const { openMenu } = useTree()
  const drop = useDropTarget(entry.path)

  return (
    <li data-testid={`file-drop-${entry.path}`} {...drop.handlers}>
      <file-row path={entry.path} state={entry.ignored ? 'ignored' : undefined} kind="folder" className="block">
        <button
          className={`flex w-full items-center gap-1.5 py-0.5 pr-2 text-left text-sm transition-colors hover:text-ink ${
            drop.over ? 'bg-surface-hover/40 text-ink' : 'text-ink-muted hover:bg-surface-hover/20'
          }`}
          style={{ paddingLeft: `${depth * 12 + 8}px` }}
          onClick={() => toggleDir(projectId, entry.path)}
          {...contextMenu((at) => openMenu({ path: entry.path, name: entry.name, isDir: true }, at))}
          data-testid={`dir-${entry.path}`}
          draggable
          onDragStart={(e) => setDragPath(e.dataTransfer, entry.path)}
        >
          <span className="flex w-7 shrink-0 justify-center text-ink-faint">
            <ChevronIcon open={open} />
          </span>
          <span className={`truncate ${entry.ignored ? 'text-ink-faint' : ''}`}>{pathText(entry.name)}</span>
        </button>
      </file-row>
      {open && <Dir projectId={projectId} path={entry.path} depth={depth + 1} showIgnored={showIgnored} defaultOpen />}
    </li>
  )
}

function FileRow({ entry, depth }: { entry: FsEntry; depth: number }) {
  const openFile = useStore((s) => s.openFile)
  const current = useStore((s) => s.viewerPath)
  const { openMenu, touched } = useTree()

  return (
    <file-row role="listitem" path={entry.path} state={touched.has(entry.path) ? 'edited' : entry.ignored ? 'ignored' : undefined} kind="file" selected={current === entry.path} className="block">
      <button
        className={`flex w-full items-center gap-1.5 py-0.5 pr-2 text-left text-sm transition-colors ${
          current === entry.path
            ? 'bg-surface-selected text-ink'
            : `hover:bg-surface-hover/20 hover:text-ink ${entry.ignored ? 'text-ink-faint' : 'text-ink-muted'}`
        }`}
        style={{ paddingLeft: `${depth * 12 + 8}px` }}
        onClick={() => openFile(entry.path)}
        {...contextMenu((at) => openMenu({ path: entry.path, name: entry.name, isDir: false }, at))}
        data-testid={`file-${entry.path}`}
        draggable
        onDragStart={(e) => setDragPath(e.dataTransfer, entry.path)}
      >
        <FileKind name={entry.name} />
        <span className="truncate">{pathText(entry.name)}</span>
        {touched.has(entry.path) && (
          <span
            className="ml-auto mr-1 size-1.5 shrink-0 rounded-full bg-ink-muted"
            title="Edited by agent"
            role="img"
            aria-label="Edited by agent"
          />
        )}
      </button>
    </file-row>
  )
}

function FileMenu({ state, close }: { state: MenuState | null; close: () => void }) {
  const { ops, remoteIde } = useTree()
  const fileManager = usePlatform().capabilities.fileManagerName
  const shown = useHeld(state)
  if (!shown) return null
  const { target } = shown
  const pick = thenClose(close)
  return (
    <Menu open={!!state} anchor={shown.at} onClose={close} testId="file-menu" className="w-56">
      {remoteIde ? (
        <MenuItem
          label={remoteIde.label}
          title={remoteIde.title}
          testId="file-menu-vscode"
          onClick={pick(() => void remoteIde.open(target.path, target.isDir ? undefined : {}))}
        />
      ) : (
        <>
          <MenuItem
            label={`Reveal in ${fileManager}`}
            title={`Show ${target.name} in ${fileManager}`}
            testId="file-menu-reveal"
            onClick={pick(() => void ops.reveal(target))}
          />
          <MenuDivider />
          <MenuItem
            label={`Move ${target.isDir ? 'folder' : 'file'} to Trash`}
            title="Moves it to the Trash — you can put it back from there"
            testId="file-menu-trash"
            onClick={pick(() => void ops.trash(target))}
          />
        </>
      )}
    </Menu>
  )
}

function FileKind({ name }: { name: string }) {
  return (
    <img
      src={iconForFile(name)}
      alt=""
      width={13}
      height={13}
      className="w-7 shrink-0 px-[7px]"
      draggable={false}
      aria-hidden
      data-file-icon
    />
  )
}

const touchedIn = (sessions: AppState['sessions'], projectId: string): ReadonlySet<string> =>
  new Set(Object.values(sessions).flatMap((s) => (s.projectId === projectId ? s.touchedPaths : [])))
