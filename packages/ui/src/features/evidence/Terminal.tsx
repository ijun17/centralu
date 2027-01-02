import { useCallback, useEffect, useRef, useState } from 'react'
import type { Terminal as Xterm } from '@xterm/xterm'
import { errorMessage, type CommandRunInfo, type TerminalInfo } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { CloseIcon, PlusIcon, RestartIcon, StopIcon } from '../../components/icons.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { SkeletonLines } from '../../components/Skeleton.jsx'
import { CommandLogView } from '../../components/CommandLogView.jsx'
import { mountXterm } from '../../components/xterm.js'
import { NameAndNote } from '../../components/NameAndNote.jsx'
import { useStore } from '../../store/store.js'
import { resyncsOf } from '../../store/machines.js'
import { TabActions } from '../files/tabActions.jsx'

export function TerminalPane({ projectId }: { projectId: string }) {
  const platform = usePlatform()
  const [terminals, setTerminals] = useState<TerminalInfo[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const cmdRuns = useStore((s) => s.commandRuns[projectId])
  const runningCmds = Object.values(cmdRuns ?? {})
    .filter((r) => r.running)
    .sort((a, b) => a.startedAt - b.startedAt)

  const loadGen = useRef(0)

  const early = useRef(new Map<string, string[]>())
  useEffect(
    () =>
      platform.events.onTerminalOutput((e) => {
        early.current.get(e.terminalId)?.push(e.data)
      }),
    [platform],
  )
  const mounted = useRef(new Set<string>())
  const holdEarly = (list: readonly TerminalInfo[]) => {
    for (const t of list) early.current.set(t.terminalId, [])
  }
  const takeEarly = useCallback((terminalId: string) => {
    const held = early.current.get(terminalId) ?? []
    early.current.delete(terminalId)
    return held
  }, [])

  const load = useCallback(async () => {
    const gen = ++loadGen.current
    try {
      const list = (await platform.terminal.list({ projectId })).terminals
      if (gen !== loadGen.current) return
      if (list.length === 0) {
        const t = await platform.terminal.create({ projectId, cols: 80, rows: 24 })
        if (gen !== loadGen.current) return
        holdEarly([t])
        setTerminals([t])
        setError(null)
        return
      }
      holdEarly(list.filter((t) => !mounted.current.has(viewKey(resyncs.current, t.terminalId))))
      setTerminals(list)
      setError(null)
    } catch (e) {
      if (gen === loadGen.current) setError(errorMessage(e))
    }
  }, [platform, projectId])

  const hostResyncs = useStore((s) => resyncsOf(s, projectId))
  const resyncs = useRef(hostResyncs)
  resyncs.current = hostResyncs

  useEffect(() => {
    early.current.clear()
    setTerminals(null)
    setError(null)
    void load()
  }, [load, hostResyncs])

  const add = async () => {
    try {
      const t = await platform.terminal.create({ projectId, cols: 80, rows: 24 })
      holdEarly([t])
      setTerminals((prev) => [...(prev ?? []), t])
      setError(null)
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  const close = async (terminalId: string) => {
    await platform.terminal.close({ terminalId }).catch(() => {})
    await load()
  }

  return (
    <terminal-view className="flex min-h-0 flex-1 flex-col" data-testid="evidence-terminal">
      <TabActions>
        <IconButton label="New terminal" onClick={() => void add()} testId="terminal-add" align="right">
          <PlusIcon size={16} />
        </IconButton>
      </TabActions>

      {error && (
        <LoadFailed
          what="the terminal"
          error={error}
          onRetry={() => {
            setError(null)
            void load()
          }}
          className="px-3 py-2"
          testId="terminal-error"
        />
      )}
      {terminals === null && !error && (
        <SkeletonLines lines={3} className="px-3 py-2" label="Opening the terminal" />
      )}

      <div className="flex min-h-0 flex-1 flex-col" data-testid="terminal-stack">
        {runningCmds.map((r) => (
          <CommandTerminal key={r.runId} projectId={projectId} run={r} />
        ))}
        {(terminals ?? []).map((t) => (
          <TerminalView
            key={viewKey(hostResyncs, t.terminalId)}
            viewKey={viewKey(hostResyncs, t.terminalId)}
            info={t}
            takeEarly={takeEarly}
            mounted={mounted.current}
            onClose={(id) => void close(id)}
          />
        ))}
      </div>
    </terminal-view>
  )
}

function CommandTerminal({ projectId, run }: { projectId: string; run: CommandRunInfo }) {
  const stopCommand = useStore((s) => s.stopCommand)
  const label = useStore((s) => s.projects[projectId]?.commands.find((c) => c.command === run.command)?.label)
  return (
    <div
      className="flex min-h-0 flex-1 flex-col border-b border-line last:border-b-0"
      data-testid={`cmd-term-${run.command}`}
    >
      <div className="flex items-center gap-1.5 px-3 py-1">
        <span className="breathe size-1.5 shrink-0 rounded-full bg-ink" role="img" aria-label="A command is running" />
        <NameAndNote>
          {label && <span className="text-2xs text-ink-muted">{label}</span>}
          <span className="font-mono text-2xs text-ink-faint" title={run.command}>
            {run.command}
          </span>
        </NameAndNote>
        <span className="ml-auto">
          <IconButton
            label="Stop command (the log stays in the run window)"
            onClick={() => void stopCommand(projectId, run.command)}
            testId={`cmd-term-stop-${run.command}`}
            align="right"
          >
            <StopIcon />
          </IconButton>
        </span>
      </div>
      <div className="min-h-0 flex-1">
        <CommandLogView
          projectId={projectId}
          command={run.command}
          runId={run.runId}
          surfaceTestId={`cmd-log-surface-${run.runId}`}
        />
      </div>
    </div>
  )
}

function viewKey(resyncs: number, terminalId: string): string {
  return `${resyncs}:${terminalId}`
}

function TerminalView({
  viewKey: key,
  info,
  takeEarly,
  mounted,
  onClose,
}: {
  viewKey: string
  info: TerminalInfo
  takeEarly: (terminalId: string) => string[]
  mounted: Set<string>
  onClose: (terminalId: string) => void
}) {
  const platform = usePlatform()
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Xterm | null>(null)
  const idRef = useRef(info.terminalId)
  const historyRef = useRef(info.history)
  historyRef.current = info.history
  const [dead, setDead] = useState(!info.alive)

  useEffect(() => {
    const el = hostRef.current
    if (!el) return

    return mountXterm(el, platform, 'shell', { cursorBlink: true, scrollback: 5000 }, (term, fit) => {
      termRef.current = term
      fit()
      if (historyRef.current) term.write(historyRef.current)
      for (const chunk of takeEarly(info.terminalId)) term.write(chunk)
      mounted.add(key)

      const offOutput = platform.events.onTerminalOutput((e) => {
        if (e.terminalId === idRef.current) term.write(e.data)
      })
      const offExit = platform.events.onTerminalExit((e) => {
        if (e.terminalId !== idRef.current) return
        setDead(true)
        term.write(`\r\n\x1b[2m— shell exited${e.exitCode !== null ? ` (${e.exitCode})` : ''} —\x1b[0m\r\n`)
      })
      const onData = term.onData((data) => {
        void platform.terminal.input({ terminalId: idRef.current, data }).catch(() => {})
      })

      return {
        onSize: (cols, rows) => void platform.terminal.resize({ terminalId: idRef.current, cols, rows }).catch(() => {}),
        dispose: () => {
          onData.dispose()
          offOutput()
          offExit()
          mounted.delete(key)
          termRef.current = null
        },
      }
    })
  }, [platform, info.terminalId, key, takeEarly, mounted])

  const restarting = useRef(false)
  const restart = async () => {
    const term = termRef.current
    if (!term || restarting.current) return
    restarting.current = true
    try {
      const next = await platform.terminal.restart({ terminalId: idRef.current, cols: term.cols, rows: term.rows })
      if (termRef.current !== term) return
      idRef.current = next.terminalId
      setDead(!next.alive)
      term.reset()
      if (next.history) term.write(next.history)
    } catch (e) {
      if (termRef.current === term) term.write(`\r\n\x1b[2m— could not restart: ${errorMessage(e)} —\x1b[0m\r\n`)
    } finally {
      restarting.current = false
    }
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col border-b border-line last:border-b-0"
      data-testid={`terminal-${info.terminalId}`}
    >
      <div className="flex items-center gap-1.5 px-3 py-1">
        <span className="font-mono truncate text-2xs text-ink-faint">{info.title}</span>
        {dead && (
          <IconButton
            label="Restart the shell"
            onClick={() => void restart()}
            testId={`terminal-restart-${info.terminalId}`}
          >
            <RestartIcon size={12} />
          </IconButton>
        )}
        <span className="ml-auto">
          <IconButton
            label="Close terminal (the shell exits)"
            onClick={() => onClose(idRef.current)}
            testId={`terminal-close-${info.terminalId}`}
            align="right"
          >
            <CloseIcon size={11} />
          </IconButton>
        </span>
      </div>
      <div ref={hostRef} className="min-h-0 flex-1 px-3 pb-1" data-testid={`terminal-surface-${info.terminalId}`} />
    </div>
  )
}
