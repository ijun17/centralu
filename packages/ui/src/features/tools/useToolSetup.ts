import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ToolName, ToolSetup, ToolStatus } from '@cc/protocol/client'
import type { MachineRef } from '@cc/platform/ports'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { oneAtATime } from '../../app/oneAtATime.js'
import { loadErrorText } from '../../app/useLoad.js'
import { useWhileVisible } from '../../app/useWhileVisible.js'
import { useStore } from '../../store/store.js'
import { setupStates, withLiveSetups } from './setupLine.js'

export function useLiveTools(tools: ToolStatus[] | null, machine?: MachineRef | null): ToolStatus[] | null {
  const states = useStore((s) => setupStates(s.toolSetups))
  return useMemo(() => (tools && !machine ? withLiveSetups(tools, useStore.getState().toolSetups) : tools), [tools, states, machine])
}

const LINKED_POLL_MS = 1500

export function useToolSetupActions(tool: ToolName, machine: MachineRef | null | undefined, underWay: boolean, redetect?: () => void | Promise<void>) {
  const platform = usePlatform()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const linked = !!machine
  const [poll] = useState(oneAtATime)

  const run = useCallback(
    async (act: () => Promise<ToolSetup>): Promise<boolean> => {
      setBusy(true)
      setError(null)
      const before = useStore.getState().toolSetups[tool]
      try {
        const setup = await act()
        if (!linked && useStore.getState().toolSetups[tool] === before) useStore.setState((s) => ({ toolSetups: { ...s.toolSetups, [tool]: setup } }))
        else void redetect?.()
        return true
      } catch (e) {
        setError(loadErrorText(e))
        return false
      } finally {
        setBusy(false)
      }
    },
    [linked, redetect, tool],
  )

  useWhileVisible(() => poll(() => redetect?.()), LINKED_POLL_MS, { onReturn: 'always', enabled: linked && underWay && !!redetect }, [redetect])

  return {
    busy,
    error,
    install: () => run(() => platform.agents.installTool({ tool, machine })),
    cancelInstall: () => run(() => platform.agents.cancelInstallTool({ tool, machine })),
    signIn: (way?: string) => run(() => platform.agents.signIn({ tool, way, machine })),
    signInWithKey: (key: string) => run(() => platform.agents.signInWithKey({ tool, key, machine })),
    cancelSignIn: () => run(() => platform.agents.cancelSignIn({ tool, machine })),
    openPage: (uri: string) => void platform.system.openUrl(uri).catch((e: unknown) => setError(loadErrorText(e))),
  }
}

export function useReloadOnReconnect(reload: () => Promise<void>): void {
  const connection = useStore((s) => s.connection)
  const was = useRef(connection)
  useEffect(() => {
    if (connection === 'connected' && was.current !== 'connected') void reload()
    was.current = connection
  }, [connection, reload])
}
