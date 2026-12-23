import { useEffect, useRef } from 'react'
import { usePlatform } from '../app/PlatformProvider.jsx'
import { logReplay } from './logReplay.js'
import { mountXterm } from './xterm.js'

export function CommandLogView({
  projectId,
  command,
  runId,
  surfaceTestId,
}: {
  projectId: string
  command: string
  runId: string
  surfaceTestId: string
}) {
  const platform = usePlatform()
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = hostRef.current
    if (!el) return

    return mountXterm(el, platform, 'log', { disableStdin: true, scrollback: 5000 }, (term) => {
      const log = logReplay((data) => term.write(data))
      const offOutput = platform.events.onTerminalOutput((e) => {
        if (e.terminalId !== runId) return
        log.chunk(e.data)
      })
      const offExit = platform.events.onTerminalExit((e) => {
        if (e.terminalId !== runId) return
        log.exit(e.exitCode)
      })
      void platform.commands
        .log({ projectId, command })
        .then((r) => r.run)
        .then((run) => {
          if (!run) return log.fail()
          if (run.runId !== runId) return log.drop()
          log.replay(run.history, run.running ? null : run.exitCode)
        })
        .catch(() => log.fail())

      return {
        onSize: (cols, rows) => void platform.commands.resize({ projectId, command, cols, rows }).catch(() => {}),
        dispose: () => {
          offOutput()
          offExit()
        },
      }
    })
  }, [platform, projectId, command, runId])

  return <div ref={hostRef} className="h-full px-1 py-1" data-testid={surfaceTestId} />
}
