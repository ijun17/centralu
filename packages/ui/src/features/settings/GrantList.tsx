import { errorMessage } from '@cc/protocol/client'
import { useEffect, useState, type ReactNode } from 'react'
import type { Load } from '../../app/useLoad.js'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { SkeletonLines } from '../../components/Skeleton.jsx'
import { formatDay } from '../../app/format.js'
import { Button } from '../../components/Button.jsx'
import { SettingsEmpty } from './SettingsLayout.jsx'

export function GrantList<T>({
  load,
  keyOf,
  row,
  dateOf,
  action,
  what,
  empty,
  testIds,
}: {
  load: Load<T[]>
  keyOf: (item: T) => string
  row: (item: T) => ReactNode
  dateOf: (item: T) => number
  action: { label: string; failed: string; testId: (item: T) => string; run: (item: T) => Promise<unknown> }
  what: string
  empty: string
  testIds: { list: string; empty: string; failed: string; error: string; row?: (item: T) => string }
}) {
  const [gone, setGone] = useState<string[]>([])
  useEffect(() => setGone([]), [load.data])
  const [running, setRunning] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)

  const takeBack = async (item: T) => {
    const key = keyOf(item)
    if (running.includes(key)) return
    setRunning((r) => [...r, key])
    setError(null)
    try {
      await action.run(item)
      setGone((g) => [...g, key])
      void load.reload()
    } catch (e) {
      setError(errorMessage(e) || action.failed)
    } finally {
      setRunning((r) => r.filter((k) => k !== key))
    }
  }

  const list = load.data?.filter((item) => !gone.includes(keyOf(item)))
  return (
    <>
      {error && (
        <p className="px-4 py-2.5 text-sm text-ink-faint" role="alert" data-testid={testIds.error}>
          {error}
        </p>
      )}
      {load.error !== null && (
        <div className="px-4 py-3">
          <LoadFailed what={what} error={load.error} onRetry={() => void load.reload()} testId={testIds.failed} />
        </div>
      )}
      {list === undefined ? (
        load.error === null && (
          <div className="px-4 py-3">
            <SkeletonLines lines={2} />
          </div>
        )
      ) : list.length === 0 ? (
        <SettingsEmpty testId={testIds.empty}>{empty}</SettingsEmpty>
      ) : (
        <ul className="divide-y divide-line" data-testid={testIds.list}>
          {list.map((item) => (
            <li key={keyOf(item)} className="flex items-center gap-2 px-4 py-2.5" data-testid={testIds.row?.(item)}>
              {row(item)}
              <span className="readout ml-auto shrink-0 text-2xs text-ink-faint">{formatDay(dateOf(item))}</span>
              <Button
                variant="danger-quiet"
                size="sm"
                className="shrink-0"
                data-testid={action.testId(item)}
                disabled={running.includes(keyOf(item))}
                onClick={() => void takeBack(item)}
              >
                {action.label}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
