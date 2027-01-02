import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { centraluCallOf, centraluCallTitle, runsShell, titleHoldsInput } from '@cc/protocol/client'
import { pathText } from '../../../app/format.js'
import { usePlatform } from '../../../app/PlatformProvider.jsx'
import { useLoad } from '../../../app/useLoad.js'
import { isOpenCall, useStore, type ChatItem } from '../../../store/store.js'
import { ChevronIcon } from '../../../components/icons.jsx'
import { Fold } from '../../../components/Fold.jsx'
import { growFrom } from '../../../components/grow.js'
import { FileLink } from '../Markdown.jsx'
import { titlePieces } from '../filePath.js'
import { CentraluCallHeader } from './CentraluCall.jsx'
import { CentraluCallBody, InputFields, answerRepeats, inputRepeats } from './CentraluCallBody.jsx'
import { shownCall } from './callName.js'
import { useKeptOpen } from './keptOpen.js'
import { Badge } from '../../../components/Badge.jsx'
import { factText } from '../../../page/facts.js'

export function ToolCard({
  item,
  sessionId,
  insideCall,
  projectRoot,
  projectId,
  hit,
  children,
}: {
  item: Extract<ChatItem, { kind: 'tool' }>
  sessionId: string
  insideCall: string | undefined
  projectRoot: string | null
  projectId: string | null
  hit: boolean
  children: ReactNode
}) {
  const [kept, keep] = useKeptOpen({ sessionId, item, insideCall }, 'card')
  const open = kept || hit
  useEffect(() => {
    if (hit) keep(true)
  }, [hit, keep])
  const read = useMemo(() => centraluCallOf(item), [item])
  const known = useStore((s) => shownCall(item, s.externalApps) !== null)
  const call = known ? read : null
  const pieces = useMemo(
    () => titlePieces(item.title, item.paths, projectRoot),
    [item.title, item.paths, projectRoot],
  )
  const linked = pieces.some((p) => p.ref)
  const output = (item.result ?? item.live ?? '').trimEnd()
  const ownTitle = item.title === item.tool ? '' : item.title
  const title = call ? centraluCallTitle(item, call) : ownTitle
  const longTitle =
    (title.includes('\n') || title.length > 60) && !(call && answerRepeats(output, title))
  const running = isOpenCall(item)
  const toggle = () => {
    const target = useStore.getState().searchTargets[sessionId]
    if (hit && target) useStore.getState().clearSearchTarget(sessionId, target.at)
    keep(!open)
  }
  const name = (
    <span className="max-w-48 min-w-0 self-baseline truncate rounded-md bg-surface-hover/50 px-1.5 py-0.5 text-2xs text-ink-muted" title={item.tool}>
      {item.tool}
    </span>
  )
  const marks = (
    <>
      {running && <span className="size-1.5 shrink-0 rounded-full bg-ink-muted" aria-label="running" />}
      {item.ok === false && <span className="shrink-0 text-2xs text-ink-muted">failed</span>}
      <span className="shrink-0 text-ink-faint">
        <ChevronIcon open={open} />
      </span>
    </>
  )

  const titleInput = longTitle ? (
    <>
      {runsShell(item.tool) && <span className="select-none text-ink-faint">$ </span>}
      {pathText(title)}
    </>
  ) : null
  const inAndOut = (input: ReactNode) => (
    <>
      <Fold open={input !== null}>
        <div className="border-t border-line px-3 py-2" data-testid="tool-card-input">
          <Badge className="mb-1 block">
            Input
          </Badge>
          <div className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-surface-hover/25 px-2.5 py-1.5 font-mono text-xs leading-body text-ink-muted">
            {input}
          </div>
        </div>
      </Fold>

      {call && item.result && item.result.trim() && (
        <div className="border-t border-line px-3 py-2" data-testid="tool-card-output">
          <CentraluCallBody result={item.result} open={open} onOpen={() => keep(true)} />
        </div>
      )}

      {!call && output && (
        <div className="border-t border-line px-2.5 py-1.5">
          {input !== null && (
            <Badge className="mb-1 block px-0.5">
              Output
            </Badge>
          )}
          <ToolOutput text={output} live={running} />
        </div>
      )}
    </>
  )

  return (
    <tool-call
      tool={item.tool}
      input={factText(title)}
      result={item.ok === false ? 'failed' : running ? 'running' : 'ok'}
      className={
        call
          ? `block rounded-lg border bg-surface-hover/15 ${item.ok === false ? 'border-dashed border-ink-muted' : 'border-line-strong'}`
          : `block rounded-lg border bg-surface-raised/40 ${item.ok === false ? 'border-dashed border-line-strong' : 'border-line'}`
      }
      data-testid="tool-card"
      data-call={item.callId}
      data-centralu-call={call ? (call.app ? 'app' : 'centralu') : undefined}
    >
      <tool-header className="block">
        {call ? (
          <CentraluCallHeader
            item={item}
            call={call}
            sessionId={sessionId}
            open={open}
            onToggle={toggle}
          />
        ) : linked ? (
          <div className="flex w-full items-baseline">
            <button
              className="flex min-w-0 shrink items-center py-2 pl-3 pr-2.5 text-left"
              onClick={toggle}
              aria-expanded={open}
              data-testid="tool-card-toggle"
            >
              {name}
            </button>
            <span className="font-mono min-w-0 truncate py-2 text-xs text-ink-muted" data-testid="tool-card-title" title={item.title}>
              {pieces.map((p, i) =>
                p.ref ? (
                  <FileLink key={i} refInfo={p.ref} projectId={projectId} sessionId={sessionId}>
                    {pathText(p.text)}
                  </FileLink>
                ) : (
                  <span key={i}>{pathText(p.text)}</span>
                ),
              )}
            </span>
            <div
              className="flex min-h-[2rem] flex-1 shrink-0 items-center justify-end gap-2.5 self-stretch px-3"
              onClick={toggle}
              aria-hidden
            >
              {marks}
            </div>
          </div>
        ) : (
          <button
            className="flex w-full items-center gap-2.5 px-3 py-2 text-left"
            onClick={toggle}
            aria-expanded={open}
            data-testid="tool-card-toggle"
            title={item.title}
          >
            {name}
            <span className="font-mono min-w-0 flex-1 self-baseline truncate text-xs text-ink-muted" data-testid="tool-card-title">
              {pathText(title)}
            </span>
            {marks}
          </button>
        )}
      </tool-header>

      {open &&
        (call || titleHoldsInput(item) || !item.callId ? (
          inAndOut(titleInput)
        ) : (
          <GivenInput sessionId={sessionId} callId={item.callId} parentCallId={insideCall} output={output} otherwise={titleInput}>
            {inAndOut}
          </GivenInput>
        ))}

      {children}
    </tool-call>
  )
}

function GivenInput({
  sessionId,
  callId,
  parentCallId,
  output,
  otherwise,
  children,
}: {
  sessionId: string
  callId: string
  parentCallId: string | undefined
  output: string
  otherwise: ReactNode
  children: (input: ReactNode) => ReactNode
}) {
  const { messages } = usePlatform()
  const { data: input, loading } = useLoad(async () => {
    const { input } = await messages.toolInput({ sessionId, callId, parentCallId })
    return input && !inputRepeats(input, output) ? input : null
  }, [messages, sessionId, callId, parentCallId])
  if (loading) return children(null)
  return children(input ? <InputFields input={input} /> : otherwise)
}

function ToolOutput({ text, live }: { text: string; live: boolean }) {
  const ref = useRef<HTMLPreElement>(null)
  const liveHeight = useRef<number | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (live) {
      liveHeight.current = el.clientHeight
      el.scrollTop = el.scrollHeight
    } else if (liveHeight.current !== null) {
      growFrom(el, liveHeight.current, 'bottom')
      liveHeight.current = null
    }
  }, [text, live])
  return (
    <pre
      ref={ref}
      className={`whitespace-pre-wrap break-words font-mono text-xs leading-body transition-colors ${live ? 'max-h-64 overflow-hidden text-ink-faint' : 'text-ink-muted'}`}
      data-testid={live ? 'tool-card-live' : 'tool-card-output'}
    >
      {text}
    </pre>
  )
}
