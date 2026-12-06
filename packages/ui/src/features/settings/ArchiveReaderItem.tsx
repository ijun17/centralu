import type { ChatItem } from '../../store/store.js'
import { EmptyState } from '../../components/EmptyState.jsx'
import { Markdown } from '../session/Markdown.jsx'

/**
 * One item of a conversation read in the session archive (#204), drawn plainly: the words, the tool calls by name, the
 * boundaries. A archived session's and a kept app-agent run's (#378) are read the same way.
 */
export function ReaderItem({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case 'user':
      return (
        <li className="rounded-md bg-surface-raised px-2.5 py-1.5 text-sm whitespace-pre-wrap text-ink">
          {item.from && <span className="mr-1.5 text-2xs text-ink-faint">from {item.from.name}</span>}
          {item.text}
          {item.attachments?.length ? (
            <span className="ml-1.5 text-2xs text-ink-faint">
              +{item.attachments.length} {item.attachments.length === 1 ? 'attachment' : 'attachments'}
            </span>
          ) : null}
        </li>
      )
    case 'assistant':
      return (
        <li className="text-sm">
          <Markdown text={item.text} projectRoot={null} />
        </li>
      )
    case 'tool':
      return <li className="font-mono text-2xs text-ink-faint">▸ {item.title || item.tool}</li>
    case 'approval':
      return (
        <li className="text-2xs text-ink-faint">
          Approval · {item.summary}
          {item.decision ? ` — ${item.decision}` : ''}
        </li>
      )
    case 'mark':
      return <li className="border-t border-line pt-1 text-center text-2xs text-ink-faint">{item.text}</li>
    case 'image':
      return <li className="text-2xs text-ink-faint">[image]</li>
    case 'reasoning':
      return null
  }
}


/**
 * An archived conversation's messages, as both readers list them: the way to earlier ones while there are more, then the items,
 * or the line saying nothing was said
 */
export function ReaderMessages({ items, older, nothing }: { items: ChatItem[] | null; older: (() => void) | null; nothing: string }) {
  return (
    <>
      {older && (
        <button type="button" className="mt-2 text-xs text-ink-faint hover:text-ink" onClick={older} data-testid="trash-reader-older">
          Load earlier messages
        </button>
      )}
      <ol className="mt-2 space-y-2" data-testid="trash-reader-messages">
        {items?.length === 0 && (
          <EmptyState as="li" size="sm">
            {nothing}
          </EmptyState>
        )}
        {items?.map((it, i) => <ReaderItem key={`${it.storedSeq ?? 'x'}-${i}`} item={it} />)}
      </ol>
    </>
  )
}
