import { useState, type ReactNode } from 'react'
import { sentenceStart, type CacheSessionStats, type CacheStats, type CacheWindowStats } from '@cc/protocol/client'
import { cacheHitRate, cacheWindowName, cacheWriteShare, percentOf, rebuildBreakdown } from '@cc/core'
import { Tooltip } from '../../components/primitives.jsx'
import { Badge } from '../../components/Badge.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { formatCount } from '../../app/format.js'

/**
 * The prompt cache in the usage dropdown (docs/agent-host/prompt-cache.md): hit rate, input make-up, then the sessions
 * that rebuilt most (a rebuild is what costs). Five hours and today behind one switch: at 420px two columns of six
 * figures would read as a table to compare.
 */
export function CacheSection({
  cache,
  toolLabel,
  canOpen,
  onOpen,
}: {
  cache: CacheStats
  /** "Claude Code", "Codex": named in the note that the tool reports reads only */
  toolLabel: string
  /** Whether a session is on this screen to be opened (a deleted one, or one of a machine that went away, is not) */
  canOpen: (sessionId: string) => boolean
  onOpen: (sessionId: string) => void
}) {
  const [picked, setPicked] = useState(0)
  const w = cache.windows[picked] ?? cache.windows[0]
  if (!w) return null
  const name = cacheWindowName(w, cache.countingSince)
  const rate = cacheHitRate(w)
  const writeShare = cacheWriteShare(w)

  return (
    <section className="mt-5 border-t border-line pt-3" data-testid="usage-cache" data-window={w.id}>
      <div className="flex items-center gap-2">
        <span className="text-xs uppercase text-ink-faint">Prompt cache</span>
        {cache.windows.length > 1 && (
          <span className="ml-auto flex rounded-md border border-line p-px" role="group" aria-label="Cache window">
            {cache.windows.map((x, i) => (
              <button
                key={x.id}
                type="button"
                aria-pressed={x === w}
                onClick={() => setPicked(i)}
                data-testid={`usage-cache-window-${x.id}`}
                className={`rounded px-1.5 text-2xs leading-body ${
                  x === w ? 'bg-surface-hover text-ink' : 'text-ink-faint hover:text-ink-muted'
                }`}
              >
                {shortName(x)}
              </button>
            ))}
          </span>
        )}
      </div>

      {rate === null ? (
        <EmptyState className="mt-2" testId="usage-cache-empty">
          No model requests {name.startsWith('since') ? name : `in the ${name}`}
        </EmptyState>
      ) : (
        <>
          <p className="mt-2 flex items-baseline gap-2">
            <span className="readout text-md text-ink" data-testid="usage-cache-rate">
              {percentOf(rate)}%
            </span>
            <span className="text-xs text-ink-muted">
              cache hit · {name}
            </span>
          </p>
          {writeShare !== null && (
            <p className="mt-0.5 text-xs text-ink-muted" data-testid="usage-cache-write-share">
              <Tooltip
                testId="usage-cache-write-share-tip"
                content={
                  <span className="block max-w-[260px] text-ink-muted">
                    {cache.writes
                      ? 'What writing to the cache cost, of everything the cache cost: reads count 0.1 of an uncached input token, a five-minute write 1.25 and an hour-long write 2 (Anthropic). The hit rate counts tokens, which hides that a write costs far more than a read.'
                      : 'What the input not read from the cache cost, of everything the cache cost: a read counts a tenth of an uncached input token or less, the rest at its full price (a 30-minute write is 1.25 for GPT-5.6 and later). This tool reports no writes, so the uncached input stands in.'}
                  </span>
                }
              >
                <span className="underline decoration-dotted decoration-ink-faint underline-offset-2">
                  {cache.writes ? 'writes' : 'uncached input'}: {percentOf(writeShare)}% of cache cost
                </span>
              </Tooltip>
            </p>
          )}
          <InputBar w={w} writes={cache.writes} />
          <dl className="mt-2 space-y-0.5 text-xs" data-testid="usage-cache-figures">
            <Figure swatch="bg-ink-muted" label="Read from cache" value={formatCount(w.cacheReadTokens)} testId="read" />
            <Figure
              // No mark for a figure that is not there: the bar has no such part either
              swatch={cache.writes ? 'bg-ink' : undefined}
              label="Written to cache"
              value={cache.writes ? formatCount(w.cacheCreationTokens) : 'not reported'}
              testId="written"
            />
            <Figure swatch="bg-ink-faint" label="Uncached input" value={formatCount(w.inputTokens)} testId="uncached" />
            <Figure
              label={
                <Tooltip
                  testId="usage-cache-rebuild-tip"
                  content={
                    <span className="block max-w-[260px] text-ink-muted">
                      {cache.writes
                        ? 'A request that wrote at least half its input to the cache (4k tokens or more): its cached prompt had expired or changed, so it was paid again at the write price.'
                        : 'A request that read less than half its input from the cache (4k tokens or more not read): the rest was paid in full.'}{' '}
                      The cause is a guess from what happened in the session just before it.
                    </span>
                  }
                >
                  <span className="underline decoration-dotted decoration-ink-faint underline-offset-2">Rebuilds</span>
                </Tooltip>
              }
              value={`${w.rebuilds} of ${w.requests} requests`}
              testId="rebuilds"
            />
          </dl>
          {w.rebuilds > 0 && w.rebuildCauses && (
            <p className="mt-1 pl-3.5 text-2xs leading-body text-ink-faint" data-testid="usage-cache-causes">
              {`${w.rebuilds} rebuild${w.rebuilds === 1 ? '' : 's'}${
                w.rebuildTokens !== undefined ? ` · ${formatCount(w.rebuildTokens)} ${cache.writes ? 'written' : 'uncached'}` : ''
              }: ${rebuildBreakdown(w.rebuildCauses, w.expiredIdleMs)}`}
            </p>
          )}
          {!cache.writes && (
            <p className="mt-2 text-2xs leading-body text-ink-faint" data-testid="usage-cache-reads-only">
              {toolLabel} reports cache reads only, not writes: the hit rate is cached input over all input.
            </p>
          )}
          {w.sessions.length > 0 && (
            <TopSessions sessions={w.sessions} writes={cache.writes} canOpen={canOpen} onOpen={onOpen} />
          )}
        </>
      )}
      {Date.parse(cache.countingSince) > Date.parse(w.since) && (
        <p className="mt-2 text-2xs text-ink-faint" data-testid="usage-cache-since">
          Counted by the host since it started; earlier requests are not known.
        </p>
      )}
    </section>
  )
}

/** "5 h", "Today": the switch's words, shorter than the window's own name */
function shortName(w: CacheWindowStats): string {
  if (w.id === '5h') return '5 h'
  return sentenceStart(w.label)
}

/** The input's make-up as one bar, by brightness: writes (the cost) brightest; the figures below carry swatches as legend */
function InputBar({ w, writes }: { w: CacheWindowStats; writes: boolean }) {
  const total = w.inputTokens + w.cacheReadTokens + w.cacheCreationTokens
  const parts = [
    { tone: 'bg-ink-muted', n: w.cacheReadTokens, what: 'read from cache' },
    ...(writes ? [{ tone: 'bg-ink', n: w.cacheCreationTokens, what: 'written to cache' }] : []),
    { tone: 'bg-ink-faint', n: w.inputTokens, what: 'uncached' },
  ].filter((p) => p.n > 0)
  return (
    <span className="mt-2 flex h-1.5 gap-0.5 overflow-hidden rounded-full" aria-hidden data-testid="usage-cache-bar">
      {parts.map((p) => (
        <span
          key={p.what}
          className={`block h-full min-w-0.5 ${p.tone}`}
          style={{ flexGrow: p.n / total, flexBasis: 0 }}
          title={`${formatCount(p.n)} ${p.what}`}
        />
      ))}
    </span>
  )
}

function Figure({
  swatch,
  label,
  value,
  testId,
}: {
  swatch?: string
  label: ReactNode
  value: string
  testId: string
}) {
  return (
    <div className="flex items-center gap-2" data-testid={`usage-cache-${testId}`}>
      <span className={`size-1.5 shrink-0 rounded-full ${swatch ?? ''}`} aria-hidden />
      <dt className="text-ink-muted">{label}</dt>
      <dd className="readout ml-auto text-ink">{value}</dd>
    </div>
  )
}

/** The sessions that cost the cache most: by writes, or uncached input for a reads-only tool. Rows open their session */
function TopSessions({
  sessions,
  writes,
  canOpen,
  onOpen,
}: {
  sessions: CacheSessionStats[]
  writes: boolean
  canOpen: (sessionId: string) => boolean
  onOpen: (sessionId: string) => void
}) {
  return (
    <div className="mt-3" data-testid="usage-cache-sessions">
      <Badge>{writes ? 'Most cache writes' : 'Most uncached input'}</Badge>
      <ul className="mt-1 space-y-px">
        {sessions.map((s) => {
          const title = s.name || 'Deleted session'
          const figure = `${formatCount(writes ? s.cacheCreationTokens : s.inputTokens)}${
            s.rebuilds ? ` · ${s.rebuilds} rebuild${s.rebuilds === 1 ? '' : 's'}${s.rebuildTokens !== undefined ? ` (${formatCount(s.rebuildTokens)})` : ''}` : ''
          }`
          // Why this session rebuilt, under its name
          const causes = s.rebuilds > 0 ? rebuildBreakdown(s.rebuildCauses) : ''
          const body = (
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex items-center gap-2">
                <span className="truncate">{title}</span>
                <span className="readout ml-auto shrink-0 text-ink-faint">{figure}</span>
              </span>
              {causes && (
                <span className="truncate text-2xs text-ink-faint" data-testid={`usage-cache-session-causes-${s.sessionId}`}>
                  {causes}
                </span>
              )}
            </span>
          )
          return (
            <li key={s.sessionId}>
              {canOpen(s.sessionId) ? (
                <button
                  type="button"
                  onClick={() => onOpen(s.sessionId)}
                  className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left text-xs text-ink-muted hover:bg-surface-hover hover:text-ink"
                  data-testid={`usage-cache-session-${s.sessionId}`}
                >
                  {body}
                </button>
              ) : (
                <span
                  className="flex items-center gap-2 px-1 py-0.5 text-xs text-ink-faint"
                  data-testid={`usage-cache-session-${s.sessionId}`}
                >
                  {body}
                </span>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
