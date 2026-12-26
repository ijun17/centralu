import type { OsFiles, OsWatcher, WatchListener } from './port.js'

export const LOOK_AGAIN_MS = 100

export function watchAgain(watch: OsFiles['watch'], modifiedAt: (folder: string) => bigint | null): OsFiles['watch'] {
  const live = new Map<OsWatcher, { folder: string; listener: WatchListener; at: bigint | null }>()
  let due: NodeJS.Timeout | undefined
  const look = () => {
    for (const seen of live.values()) {
      const at = modifiedAt(seen.folder)
      if (at === seen.at) continue
      seen.at = at
      seen.listener('rename', null)
    }
  }
  const lookSoon = () => {
    clearTimeout(due)
    if (live.size > 0) due = setTimeout(look, LOOK_AGAIN_MS).unref()
  }
  return (folder, options, listener) => {
    const at = modifiedAt(folder)
    const watcher = watch(folder, options, listener)
    const close = watcher.close.bind(watcher)
    watcher.close = () => {
      close()
      if (live.delete(watcher)) lookSoon()
    }
    live.set(watcher, { folder, listener, at })
    lookSoon()
    return watcher
  }
}
