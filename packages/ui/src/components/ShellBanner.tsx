import type { ReactNode } from 'react'

export function ShellBanner({
  children,
  role,
  testId,
}: {
  children: ReactNode
  role?: 'status' | 'alert'
  testId?: string
}) {
  return (
    <notice-bar
      className="flex h-8 min-w-0 shrink-0 items-center gap-3 border-b border-line-chrome bg-surface-side px-4 text-xs text-ink-muted"
      data-testid={testId}
      role={role}
    >
      {children}
    </notice-bar>
  )
}
