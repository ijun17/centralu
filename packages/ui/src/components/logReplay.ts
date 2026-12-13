export type LogReplay = {
  chunk(data: string): void
  exit(code: number | null): void
  replay(history: string, exitCode?: number | null): void
  fail(): void
  drop(): void
}

export const UNREAD_LOG_LINE = '\x1b[2m— earlier output could not be read —\x1b[0m\r\n'

export function exitLine(code: number | null): string {
  return `\r\n\x1b[2m— exited${code !== null ? ` (${code})` : ''} —\x1b[0m\r\n`
}

export function logReplay(write: (data: string) => void): LogReplay {
  let held: string[] | null = []
  let exited = false
  const drawExit = (code: number | null) => {
    if (exited) return
    exited = true
    if (held) held.push(exitLine(code))
    else write(exitLine(code))
  }
  const release = (history: string | null, draw: boolean) => {
    const chunks = held
    held = null
    if (!chunks || !draw) return
    write(history ?? UNREAD_LOG_LINE)
    for (const chunk of chunks) write(chunk)
  }
  return {
    chunk(data) {
      if (held) held.push(data)
      else write(data)
    },
    exit: drawExit,
    replay(history, exitCode = null) {
      release(history, true)
      if (exitCode !== null) drawExit(exitCode)
    },
    fail: () => release(null, true),
    drop: () => release(null, false),
  }
}
