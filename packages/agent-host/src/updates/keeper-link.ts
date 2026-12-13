import { PROTOCOL_VERSION, type HostBuild } from '@cc/protocol'
import { hostBusy, type ActivitySnapshot } from '../idle.js'
import { tryParseJson } from '../kernel/json-value.js'

export function hostBuild(commit: string, sourceJson: string | undefined): HostBuild {
  const build: HostBuild = { commit, protocolVersion: PROTOCOL_VERSION }
  if (!sourceJson) return build
  const source = tryParseJson(sourceJson)
  if (typeof source !== 'object' || source === null) return build
  const text = (k: string) => {
    const v = (source as Record<string, unknown>)[k]
    return typeof v === 'string' && v.length > 0 && v.length <= 4096 ? v : undefined
  }
  const version = text('version')
  const bundlePath = text('bundlePath')
  const copyDir = text('copyDir')
  return { ...build, ...(version ? { version } : {}), ...(bundlePath ? { bundlePath } : {}), ...(copyDir ? { copyDir } : {}) }
}

export { hostBusy, type ActivitySnapshot } from '../idle.js'

const ACTIVITY_POLL_MS = 5_000

export function startActivityReport(
  snapshot: () => ActivitySnapshot,
  write: (line: string) => void,
  intervalMs = ACTIVITY_POLL_MS,
): () => void {
  let last: boolean | null = null
  const tick = () => {
    let busy: boolean
    try {
      busy = hostBusy(snapshot())
    } catch {
      return
    }
    if (busy === last) return
    last = busy
    write(JSON.stringify({ activity: { busy } }))
  }
  tick()
  const timer = setInterval(tick, intervalMs)
  timer.unref()
  return () => clearInterval(timer)
}
