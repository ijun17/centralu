import { IconButton } from '../../components/IconButton.jsx'
import { CloseIcon, KeyIcon } from '../../components/icons.jsx'

export function SecretMark({ name, onRemove }: { name: string; onRemove?: () => void }) {
  return (
    <span className="flex items-center gap-1.5 rounded-md border border-line bg-surface-raised px-2 py-1 text-xs text-ink-muted" title={name} data-testid="secret-mark">
      <KeyIcon />
      <span className="sr-only">Secret</span>
      <span className="max-w-40 truncate">{name}</span>
      {onRemove && (
        <IconButton label={`Remove secret ${name}`} onClick={onRemove} placement="top">
          <CloseIcon size={11} />
        </IconButton>
      )}
    </span>
  )
}

export function MailSecrets({ secrets }: { secrets: readonly { name: string; path: string }[] }) {
  if (secrets.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-1">
      {secrets.map(({ name, path }) => (
        <SecretMark key={path} name={name} />
      ))}
      <span className="text-xs text-ink-faint" data-testid="secret-deleted-after">Deleted after 24 hours</span>
    </div>
  )
}
