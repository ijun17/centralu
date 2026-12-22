import { errorMessage } from '@cc/protocol/client'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import type { FsFile } from '@cc/platform/ports'
import { useStore } from '../../store/store.js'
import { useProjectMachine } from '../../store/selectors.js'
import { useRemoteIde } from '../machines/remoteIde.js'
import { useShortcut } from '../../app/shortcut.js'
import { formatBytes } from '../../app/format.js'
import { isPlainEnter } from '../../app/keys.js'
import { Kbd } from '../../components/primitives.jsx'
import { SkeletonLines } from '../../components/Skeleton.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { TextInput } from '../../components/TextField.jsx'
import { Segmented } from '../../components/Segmented.jsx'
import { Markdown } from '../session/Markdown.jsx'
import { TRUNCATED_NOTICE, wholeFileText } from './copy.js'
import { useVirtualCopy } from './useVirtualCopy.js'
import { clearViewerJump, currentViewerJump, requestViewerJump, useViewerJump } from './jump.js'
import { suffixMatches } from './resolve.js'
import { Button } from '../../components/Button.jsx'

export function CodeViewer({ projectId, sessionId = null }: { projectId: string; sessionId?: string | null }) {
  const remote = useProjectMachine(projectId) !== null
  const remoteIde = useRemoteIde(projectId)
  const platform = usePlatform()
  const path = useStore((s) => s.viewerPath)
  const setToast = useStore((s) => s.setToast)
  const sc = useShortcut()
  const jump = useViewerJump()
  const [file, setFile] = useState<FsFile | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [candidates, setCandidates] = useState<string[]>([])
  const resolved = useRef(new Set<string>())
  const [landedIndex, setLandedIndex] = useState(-1)
  const [query, setQuery] = useState('')
  const [svgPreview, setSvgPreview] = useState(true)
  const markdownSource = useStore((s) => s.markdownSource)
  const projectRoot = useStore((s) => s.projects[projectId]?.path ?? null)
  const [lineAsked, setLineAsked] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const rowsRef = useRef<HTMLDivElement>(null)
  const [rowsWidth, setRowsWidth] = useState(0)

  useEffect(() => {
    setFile(null)
    setRowsWidth(0)
    setError(null)
    setCandidates([])
    setLandedIndex(-1)
    setSvgPreview(true)
    setLineAsked(false)
    if (!path) return
    let alive = true
    void platform.fs
      .readFile(projectId, path, sessionId ?? undefined)
      .then((f) => alive && setFile(f))
      .catch((e: unknown) => {
        if (!alive) return
        void platform.fs
          .search(projectId, path, 20)
          .catch(() => [] as { path: string; name: string }[])
          .then((hits) => {
            if (!alive) return
            const found = suffixMatches(
              hits.map((h) => h.path),
              path,
            ).filter((p) => !resolved.current.has(p))
            if (found.length === 1) {
              const target = found[0]!
              resolved.current.add(target)
              const jumpNow = currentViewerJump()
              if (jumpNow?.path === path) requestViewerJump(target, jumpNow.line)
              useStore.getState().openFile(target, projectId, sessionId)
              return
            }
            setCandidates(found.slice(0, 8))
            setError(errorMessage(e))
            if (found.length === 0) setToast(errorMessage(e))
          })
      })
    return () => {
      alive = false
    }
  }, [platform, projectId, sessionId, path, setToast])

  const image = file?.image && isViewerImage(file.image) ? file.image : null
  const isSvg = image?.mime === 'image/svg+xml'
  const showingImage = !!image && (!isSvg || svgPreview)
  const isMarkdown = !!path && /\.(md|markdown)$/i.test(path)
  const showingMarkdown = isMarkdown && !markdownSource && !lineAsked && jump?.path !== path && !!file && !file.binary && !image
  const lines = useMemo(() => (file?.text ?? '').split('\n'), [file])
  const matches = useMemo(() => {
    if (!query.trim()) return new Set<number>()
    const q = query.toLowerCase()
    const hit = new Set<number>()
    lines.forEach((l, i) => l.toLowerCase().includes(q) && hit.add(i))
    return hit
  }, [lines, query])
  const matchLines = useMemo(() => [...matches], [matches])
  const [matchAt, setMatchAt] = useState(-1)
  useEffect(() => setMatchAt(-1), [matchLines])

  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 18,
    overscan: 30,
  })

  const stepMatch = (dir: 1 | -1) => {
    const n = matchLines.length
    if (n === 0) return
    const next = matchAt < 0 ? (dir === 1 ? 0 : n - 1) : (matchAt + dir + n) % n
    setMatchAt(next)
    virtualizer.scrollToIndex(matchLines[next]!, { align: 'center' })
  }

  useEffect(() => {
    if (!file || !jump || jump.path !== path) return
    clearViewerJump()
    setLineAsked(true)
    const index = Math.min(jump.line, lines.length) - 1
    setLandedIndex(index)
    virtualizer.scrollToIndex(index, { align: 'center' })
  }, [file, jump, path, lines.length, virtualizer])

  const virtualItems = virtualizer.getVirtualItems()
  useLayoutEffect(() => {
    const el = rowsRef.current
    if (!el) return
    let widest = 0
    for (const row of Array.from(el.children)) {
      let w = 0
      for (const cell of Array.from(row.children)) w += cell.getBoundingClientRect().width
      widest = Math.max(widest, Math.ceil(w))
    }
    if (widest > rowsWidth) setRowsWidth(widest)
  }, [virtualItems, file, showingImage, rowsWidth])

  const copyLines = useMemo(() => lines.map((text) => ({ text })), [lines])
  const wholeText = useMemo(() => (file ? wholeFileText(file.text, file.truncated) : null), [file])
  const copyProps = useVirtualCopy({
    scrollRef,
    rowsRef,
    lines: copyLines,
    wholeText,
    resetKey: path,
    ready: !!file && !showingImage && !showingMarkdown,
  })

  if (!path) {
    return (
      <EmptyState
        form="pane"
        className="flex-1"
        testId="viewer-empty"
        title="Select a file"
        hint={
          <>
            <Kbd>{sc('mod', '⇧2')}</Kbd> pick a file in the tree to open it here
          </>
        }
      />
    )
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col" data-testid="code-viewer">
      <header className="flex h-[31px] shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="readout truncate text-xs text-ink-muted" data-testid="viewer-path">
          {path}
        </span>
        {isMarkdown && (
          <ShowAs
            preview={showingMarkdown}
            onChange={(preview) => {
              setLineAsked(false)
              useStore.getState().setMarkdownSource(!preview)
            }}
            testId="viewer-md"
          />
        )}
        {!showingImage && !showingMarkdown && (
          <>
            <TextInput
              size="xs"
              surface="raised"
              className="ml-2 w-40"
              placeholder="Search in file"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (!isPlainEnter(e.nativeEvent)) return
                e.preventDefault()
                stepMatch(e.shiftKey ? -1 : 1)
              }}
              data-testid="viewer-search"
            />
            {query && (
              <span className="readout text-2xs text-ink-faint" data-testid="viewer-match-count">
                {matchAt >= 0 ? `${matchAt + 1}/${matchLines.length}` : `${matches.size} lines`}
              </span>
            )}
          </>
        )}
        {isSvg && <ShowAs preview={svgPreview} onChange={setSvgPreview} testId="viewer-svg" />}
        {!remote && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto shrink-0"
            onClick={() => {
              void platform.fs
                .resolve(projectId, path, sessionId ?? undefined)
                .then(({ path: abs }) => platform.system.openInIde(abs))
                .catch((e) => setToast(`Could not open in IDE: ${errorMessage(e)}`))
            }}
            data-testid="viewer-open-ide"
          >
            Open in IDE
          </Button>
        )}
        {remoteIde && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto shrink-0"
            onClick={() => void remoteIde.open(path, {})}
            title={remoteIde.title}
            data-testid="viewer-open-ide"
          >
            {remoteIde.label}
          </Button>
        )}
      </header>

      {error !== null ? (
        <div className="p-3">
          <p className="text-sm text-ink-muted" data-testid="viewer-error">
            Could not open this file — {error}
          </p>
          {candidates.length > 0 && (
            <div className="mt-2" data-testid="viewer-candidates">
              <p className="text-xs text-ink-faint">
                Files ending in <span className="readout text-ink-muted">{path}</span> — did you mean:
              </p>
              <ul className="mt-1 flex flex-col gap-0.5">
                {candidates.map((c) => (
                  <li key={c}>
                    <button
                      type="button"
                      data-testid={`viewer-candidate-${c}`}
                      onClick={() => {
                        const jumpNow = currentViewerJump()
                        if (jumpNow?.path === path) requestViewerJump(c, jumpNow.line)
                        useStore.getState().openFile(c, projectId, sessionId)
                      }}
                      className="readout rounded-md px-1 py-0.5 text-left text-xs text-ink underline decoration-ink-faint underline-offset-2 hover:decoration-ink"
                    >
                      {c}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : file === null ? (
        <SkeletonLines lines={8} className="p-3" label="Loading the file" />
      ) : showingImage && image ? (
        <div
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-auto bg-surface-floor p-4"
          data-testid="viewer-image"
        >
          <img
            src={`data:${image.mime};base64,${image.data}`}
            alt={`Preview of ${path}`}
            className="max-h-full max-w-full object-contain"
            data-testid="viewer-image-content"
          />
          <p className="readout shrink-0 text-2xs text-ink-faint">{formatBytes(file.bytes)}</p>
        </div>
      ) : showingMarkdown ? (
        <div className="min-h-0 flex-1 overflow-auto px-6 py-4" data-testid="viewer-markdown">
          <Markdown text={file.text} projectRoot={projectRoot} projectId={projectId} linkSessionId={sessionId} />
          {file.truncated && <p className="pt-2 text-xs text-ink-faint">{TRUNCATED_NOTICE}</p>}
        </div>
      ) : file.binary ? (
        <p className="p-3 text-sm text-ink-faint" data-testid="viewer-binary">
          {file.previewError ?? `Binary file (${formatBytes(file.bytes)})`}
        </p>
      ) : (
        <div
          ref={scrollRef}
          role="region"
          aria-label="Code"
          tabIndex={0}
          className="min-h-0 flex-1 overflow-auto font-mono text-xs leading-[18px] focus:outline-none"
          {...copyProps}
        >
          <div
            ref={rowsRef}
            className="relative w-full"
            style={{ height: `${virtualizer.getTotalSize()}px`, minWidth: `${rowsWidth}px` }}
          >
            {virtualItems.map((v) => (
              <div
                key={v.key}
                data-line={v.index}
                data-landed={v.index === landedIndex || undefined}
                data-current-match={(matchAt >= 0 && v.index === matchLines[matchAt]) || undefined}
                className={`absolute left-0 flex w-full ${
                  matchAt >= 0 && v.index === matchLines[matchAt]
                    ? 'bg-surface-hover'
                    : matches.has(v.index) || v.index === landedIndex
                      ? 'bg-surface-hover/50'
                      : ''
                }`}
                style={{ top: `${v.start}px`, height: `${v.size}px` }}
              >
                <span className="sticky left-0 w-12 shrink-0 select-none bg-surface-floor pr-2 text-right text-ink-faint">
                  {v.index + 1}
                </span>
                <span data-code className="whitespace-pre text-ink-muted">
                  {lines[v.index]}
                </span>
              </div>
            ))}
          </div>
          {file.truncated && <p className="p-2 text-xs text-ink-faint">{TRUNCATED_NOTICE}</p>}
        </div>
      )}
    </section>
  )
}

function isViewerImage(image: NonNullable<FsFile['image']>): boolean {
  return ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp', 'image/svg+xml'].includes(
    image.mime,
  )
}

function ShowAs({ preview, onChange, testId }: { preview: boolean; onChange: (preview: boolean) => void; testId: string }) {
  return (
    <Segmented
      label="Show the file as"
      size="sm"
      className="ml-2"
      value={preview ? 'preview' : 'text'}
      options={[
        { value: 'text', label: 'Text', testId: `${testId}-text` },
        { value: 'preview', label: 'Preview', testId: `${testId}-preview` },
      ]}
      onChange={(v) => onChange(v === 'preview')}
      testId={`${testId}-mode`}
    />
  )
}
