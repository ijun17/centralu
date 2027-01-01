import { startNumberedLists } from '@cc/core'
import { errorMessage } from '@cc/protocol/client'
import { createContext, Fragment, memo, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform, type ExtraProps, type Options, type UrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { unified } from 'unified'
import { useCapability } from '../../app/PlatformProvider.jsx'
import { contextMenu } from '../../components/contextMenu.js'
import { Modal } from '../../components/Modal.jsx'
import { WebLink } from '../../components/WebLink.jsx'
import { useStore } from '../../store/store.js'
import { requestViewerJump } from '../../app/jump.js'
import { isImageLinkPath, localLinkPath, parseFileRef, parseMarkdownFileRef, type FileRef } from './filePath.js'
import { advanceSplit, piecesOf, type MarkdownSplit } from './markdownBlocks.js'
import { useKnownFile } from './knownFiles.js'
import { localImagePath, readReplyImage, replyImageKey } from './localImages.js'
import { images, useHeldImage } from '../../store/images.js'
import { ReplyImage } from './ReplyImage.jsx'
import { useWideBlocks } from './wideBlocks.js'

export const Markdown = memo(function Markdown({
  text: written,
  tone = 'normal',
  ...scope
}: LinkScopeProps & { text: string; tone?: MarkdownTone }) {
  const split = useRef<MarkdownSplit | null>(null)
  const text = startNumberedLists(written)
  if (split.current?.text !== text) split.current = advanceSplit(split.current, text)
  const root = useRef<HTMLDivElement>(null)
  useWideBlocks(root)
  return (
    <div ref={root} className={`cc-md max-w-[80ch] ${TONE_CLASS[tone]}`} data-testid="markdown">
      {piecesOf(split.current).map((piece, i) => (
        <Fragment key={i}>
          {i > 0 && '\n'}
          <MarkdownBlock text={piece} {...scope} />
        </Fragment>
      ))}
    </div>
  )
})

export type MarkdownTone = 'normal' | 'muted'

const TONE_CLASS: Record<MarkdownTone, string> = {
  normal: 'text-ink/90',
  muted: 'text-ink-muted [&_strong]:text-ink-muted [&_a]:text-ink-muted [&_h1]:text-ink-muted [&_h2]:text-ink-muted [&_h3]:text-ink-muted [&_h4]:text-ink-muted [&_th]:text-ink-muted',
}

const GFM = unified().use(remarkGfm, { singleTilde: false }).freeze().data()

const REMARK_PLUGINS: Options['remarkPlugins'] = [
  function withGfm() {
    this.data(GFM)
  },
]

const SHORT_CELL_CHARS = 10

type MarkdownNode = NonNullable<ExtraProps['node']>

const charsIn = (node: MarkdownNode | MarkdownNode['children'][number]): number => {
  if (node.type === 'text') return node.value.length
  if (!('children' in node)) return 0
  return node.tagName === 'img' ? Infinity : node.children.reduce((sum, child) => sum + charsIn(child), 0)
}

const cellWrap = (node: ExtraProps['node']) => (node && charsIn(node) <= SHORT_CELL_CHARS ? 'whitespace-nowrap' : undefined)

type LinkScope = Record<'projectRoot' | 'projectId' | 'sessionId' | 'linkSessionId', string | null>

type LinkScopeProps = Pick<LinkScope, 'projectRoot'> & Partial<LinkScope>

const LinkScopeContext = createContext<LinkScope>({ projectRoot: null, projectId: null, sessionId: null, linkSessionId: null })

const COMPONENTS: Options['components'] = {
  th: ({ node, ...props }) => <th {...props} className={cellWrap(node)} />,
  td: ({ node, ...props }) => <td {...props} className={cellWrap(node)} />,
  img: function Image({ node: _node, src, alt, ...props }) {
    const { sessionId } = useContext(LinkScopeContext)
    const label = typeof alt === 'string' ? alt : ''
    if (typeof src !== 'string' || !src) return label ? <span>{label}</span> : null
    if (/^https?:/i.test(src)) return <img {...props} src={src} alt={label} />
    const path = localImagePath(src)
    if (path === null) return label ? <span>{label}</span> : null
    if (!sessionId) return <span className={`${label ? '' : 'font-mono '}text-ink-faint`}>{label || path}</span>
    return <ReplyImage key={path} path={path} alt={label} sessionId={sessionId} />
  },
  a: function Anchor({ node: _node, href, children, ...props }) {
    const { projectRoot, projectId, sessionId, linkSessionId } = useContext(LinkScopeContext)
    if (typeof href === 'string' && /^(https?:|mailto:)/i.test(href)) {
      return (
        <WebLink {...props} href={href}>
          {children}
        </WebLink>
      )
    }
    if (typeof href === 'string') {
      const ref = parseMarkdownFileRef(href, projectRoot)
      if (ref) {
        return (
          <CheckedFileLink refInfo={ref} projectId={projectId} sessionId={linkSessionId} plain={children}>
            {children}
          </CheckedFileLink>
        )
      }
      const local = sessionId ? localLinkPath(href) : null
      if (local && sessionId) {
        return (
          <ExternalFileLink key={local} written={local} sessionId={sessionId}>
            {children}
          </ExternalFileLink>
        )
      }
    }
    return <>{children}</>
  },
  code: function Code({ node: _node, children, ...props }) {
    const { projectRoot, projectId, linkSessionId } = useContext(LinkScopeContext)
    const ref = typeof children === 'string' ? parseFileRef(children, projectRoot) : null
    const plain = <code {...props}>{children}</code>
    if (!ref) return plain
    return (
      <CheckedFileLink refInfo={ref} projectId={projectId} sessionId={linkSessionId} plain={plain}>
        <code>{children}</code>
      </CheckedFileLink>
    )
  },
}

export const MarkdownBlock = memo(function MarkdownBlock({ text, projectRoot, projectId = null, sessionId = null, linkSessionId = null }: LinkScopeProps & { text: string }) {
  return (
    <LinkScopeContext value={{ projectRoot, projectId, sessionId, linkSessionId }}>
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} urlTransform={keepLocalDestinations} components={COMPONENTS}>
        {text}
      </ReactMarkdown>
    </LinkScopeContext>
  )
})

const keepLocalDestinations: UrlTransform = (url, key, node) => {
  if (key === 'src' && node.tagName === 'img' && localImagePath(url) !== null) return url
  if (key === 'href' && node.tagName === 'a' && localLinkPath(url) !== null) return url
  return defaultUrlTransform(url)
}

function CheckedFileLink({
  refInfo,
  projectId,
  sessionId,
  plain,
  children,
}: {
  refInfo: FileRef
  projectId: string | null
  sessionId: string | null
  plain: ReactNode
  children: ReactNode
}) {
  const fs = useStore((s) => s.platform?.fs ?? null)
  if (!useKnownFile(fs, projectId, sessionId, refInfo.path)) return <>{plain}</>
  return (
    <FileLink refInfo={refInfo} projectId={projectId} sessionId={sessionId}>
      {children}
    </FileLink>
  )
}

export function FileLink({
  refInfo,
  projectId,
  sessionId = null,
  children,
}: {
  refInfo: FileRef
  projectId: string | null
  sessionId?: string | null
  children: ReactNode
}) {
  const openFile = useStore((s) => s.openFile)
  const revealFile = useStore((s) => s.revealFile)
  const fileManager = useCapability('fileManagerName')
  return (
    <button
      type="button"
      className="cursor-pointer underline decoration-ink-faint underline-offset-2 hover:decoration-ink"
      title={`Open ${refInfo.path}${refInfo.line === null ? '' : ` at line ${refInfo.line}`} · Right-click: Reveal in ${fileManager}`}
      data-testid="file-link"
      onClick={() => {
        if (refInfo.line !== null) requestViewerJump(refInfo.path, refInfo.line)
        openFile(refInfo.path, projectId, sessionId)
      }}
      {...contextMenu(() => void revealFile(refInfo.path, projectId, sessionId))}
    >
      {children}
    </button>
  )
}

function ExternalFileLink({
  written,
  sessionId,
  children,
}: {
  written: string
  sessionId: string
  children: ReactNode
}) {
  const platform = useStore((s) => s.platform)
  const toast = (msg: string) => useStore.getState().setToast(msg)
  const remote = useStore((s) => !!s.sessions[sessionId]?.machine)
  const fileManager = useCapability('fileManagerName')
  const isImage = isImageLinkPath(written)
  const [previewed, setPreviewed] = useState(false)
  const [loading, setLoading] = useState(false)
  const busyRef = useRef(false)
  const revealBusyRef = useRef(false)
  const reqIdRef = useRef(0)

  useEffect(() => {
    const id = ++reqIdRef.current
    setPreviewed(false)
    setLoading(false)
    busyRef.current = false
    revealBusyRef.current = false
    return () => {
      if (reqIdRef.current === id) reqIdRef.current += 1
    }
  }, [written, sessionId])

  const reveal = () => {
    if (!platform || revealBusyRef.current) return
    if (remote) {
      toast('This file is on another machine and cannot be revealed here')
      return
    }
    const id = reqIdRef.current
    revealBusyRef.current = true
    void platform.desktopFiles
      .revealMessageFile(sessionId, written)
      .then(
        (res) => {
          if (reqIdRef.current !== id) return
          if (!res.supported) toast(res.reason ?? 'Showing files is not available here')
        },
        (err: unknown) => {
          if (reqIdRef.current !== id) return
          const msg = errorMessage(err)
          toast(msg.includes(written) ? msg : `Could not show ${written}: ${msg}`)
        },
      )
      .finally(() => {
        if (reqIdRef.current === id) revealBusyRef.current = false
      })
  }

  const openImage = () => {
    if (!platform || busyRef.current) return
    const id = reqIdRef.current
    busyRef.current = true
    setLoading(true)
    void images
      .want(replyImageKey(sessionId, written), () => readReplyImage(platform, sessionId, written))
      .then((answer) => {
        if (reqIdRef.current !== id) return
        if (!answer) return setPreviewed(true)
        if (answer.reason === 'failed') return toast(answer.message.includes(written) ? answer.message : `Could not open ${written}: ${answer.message}`)
        if (!remote && answer.file && (answer.reason === 'too_large' || answer.reason === 'not_an_image')) {
          void platform.desktopFiles.revealMessageImage(answer.file).then(
            () => {
              if (reqIdRef.current === id) toast(answer.message)
            },
            () => {
              if (reqIdRef.current === id) toast(answer.message)
            },
          )
          return
        }
        toast(answer.message)
      })
      .finally(() => {
        if (reqIdRef.current === id) {
          busyRef.current = false
          setLoading(false)
        }
      })
  }

  const title = isImage
    ? `Preview ${written}${remote ? '' : ` · Right-click: Reveal in ${fileManager}`}`
    : remote
      ? `${written} (on another machine)`
      : `Reveal ${written} in ${fileManager}`

  return (
    <>
      <button
        type="button"
        className={`${loading ? 'cursor-wait' : 'cursor-pointer'} underline decoration-ink-faint underline-offset-2 hover:decoration-ink`}
        title={title}
        aria-busy={loading || undefined}
        data-testid="external-file-link"
        data-path={written}
        onClick={isImage ? openImage : reveal}
        {...contextMenu(reveal)}
      >
        {children}
      </button>
      {previewed && (
        <LinkedImage
          imageKey={replyImageKey(sessionId, written)}
          written={written}
          remote={remote}
          onClose={() => setPreviewed(false)}
          onUndrawable={() => {
            setPreviewed(false)
            toast(`Could not decode image: ${written}`)
          }}
        />
      )}
    </>
  )
}

function LinkedImage({
  imageKey,
  written,
  remote,
  onClose,
  onUndrawable,
}: {
  imageKey: string
  written: string
  remote: boolean
  onClose: () => void
  onUndrawable: () => void
}) {
  const platform = useStore((s) => s.platform)
  const toast = useStore((s) => s.setToast)
  const image = useHeldImage(imageKey)
  if (!image?.ok) return null
  const { url, file } = image
  return (
    <Modal onClose={onClose} testId="image-lightbox">
      <div className="flex flex-col items-center gap-2">
        <h2 className="sr-only">Image preview: {written}</h2>
        <img
          src={url}
          alt={written}
          className="max-h-[calc(86vh/var(--text-zoom))] max-w-[calc(92vw/var(--text-zoom))] rounded-lg border border-line"
          onError={onUndrawable}
        />
        {!remote && file && platform && (
          <button
            type="button"
            className="text-xs text-ink-faint underline underline-offset-2 hover:text-ink"
            onClick={() => {
              void platform.desktopFiles.revealMessageImage(file).then(
                (res) => {
                  if (!res.supported) toast(res.reason ?? 'Showing files is not available here')
                },
                (err: unknown) => toast(`Could not show ${file}: ${errorMessage(err)}`),
              )
            }}
          >
            Reveal in {platform.capabilities.fileManagerName}
          </button>
        )}
      </div>
    </Modal>
  )
}
