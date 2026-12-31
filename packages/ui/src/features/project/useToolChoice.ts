import { useState } from 'react'
import { canStart, type ToolName, type ToolStatus } from '@cc/protocol/client'
import type { MachineRef } from '@cc/platform/ports'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { usableChoice } from '../../store/usableChoice.js'
import { useToolMeta } from '../../store/selectors.js'
import { useLiveTools, useReloadOnReconnect } from '../tools/useToolSetup.js'

export function useToolChoice(initial: ToolName | null, machine?: MachineRef) {
  const platform = usePlatform()
  const [picked, setTool] = useState<ToolName | null>(null)
  const detected = useLoad<ToolStatus[]>(() => platform.agents.detect({ machine }), [platform, machine])
  const tools = useLiveTools(detected.data ?? null, machine)
  useReloadOnReconnect(detected.reload)
  const anyReady = !tools || tools.some(canStart)
  const found = tools && usableChoice(tools, initial)
  if (!picked && found) setTool(found)
  const tool = picked ?? found ?? (tools && anyReady ? '' : (initial ?? ''))
  const toolMeta = useToolMeta(tool)

  function info(t: ToolName) {
    return tools?.find((x) => x.name === t)
  }
  const usable = (t: ToolName) => !tools || canStart(info(t))
  const blocked = !tool || !usable(tool)
  return { tool, anyReady, setTool, toolMeta, tools, info, usable, blocked, detectError: detected.error, redetect: detected.reload }
}
