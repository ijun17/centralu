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
  programConnected: () => boolean = () => false,
  intervalMs = ACTIVITY_POLL_MS,
): () => void {
  let last: string | null = null
  const tick = () => {
    let line: string
    try {
      line = JSON.stringify({ activity: { busy: hostBusy(snapshot()), ...(programConnected() ? { programConnected: true } : {}) } })
    } catch {
      return
    }
    if (line === last) return
    last = line
    write(line)
  }
  tick()
  const timer = setInterval(tick, intervalMs)
  timer.unref()
  return () => clearInterval(timer)
}
