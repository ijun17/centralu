import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Button } from '../components/Button.jsx'
import { useCopied } from './useCopied.js'
import { APP_VERSION } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'

const REPORT_FIELD_MAX = 20_000
const cut = (s: string) => s.slice(0, REPORT_FIELD_MAX)

export function reportCrash(platform: Platform | null | undefined, thrown: unknown, componentStack: string | null | undefined): void {
  try {
    const error = thrown instanceof Error ? thrown : null
    void platform?.ui
      .reportCrash({
        message: cut(error ? error.message : String(thrown)),
        stack: cut(error?.stack ?? ''),
        componentStack: cut(componentStack ?? ''),
        version: APP_VERSION,
      })
      .catch(() => {})
  } catch {}
}

export class ErrorBoundary extends Component<{ children: ReactNode; platform: Platform; instead?: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[centralu] render crashed', error, info.componentStack)
    reportCrash(this.props.platform, error, info.componentStack)
  }

  override render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    if (this.props.instead) return this.props.instead

    const detail = [error.message, error.stack?.split('\n').slice(1, 4).join('\n')].filter(Boolean).join('\n')
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-surface-floor p-8 text-ink">
        <p className="text-md" data-testid="app-crashed">
          Something in this screen crashed.
        </p>
        <p className="max-w-lg text-center text-sm leading-body text-ink-muted">
          Your sessions are not affected — they run in the agent host, not in this window. Reloading
          rebuilds the screen from the host.
        </p>
        <pre className="font-mono max-h-40 max-w-lg overflow-auto rounded-md border border-line bg-surface-raised p-3 text-2xs leading-body text-ink-faint">
          {detail}
        </pre>
        <div className="flex items-center gap-2">
          <Button size="md" data-testid="app-crashed-reload" onClick={() => location.reload()}>
            Reload
          </Button>
          <CopyDetails text={`${error.message}
${error.stack ?? ''}`} />
        </div>
      </div>
    )
  }
}

function CopyDetails({ text }: { text: string }) {
  const { copied, copy } = useCopied()
  return (
    <Button size="md" data-testid="app-crashed-copy" onClick={() => copy(text)}>
      {copied ? 'Copied' : 'Copy details'}
    </Button>
  )
}
