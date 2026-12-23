import { useEffect, useRef, useState } from 'react'
import { launchRefusal, type AdapterCapabilities, type LaunchDemands, type ToolName, type ToolStatus } from '@cc/protocol/client'
import type { MachineRef } from '@cc/platform/ports'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { toolMeta, useToolMeta } from '../../store/selectors.js'
import { useLiveTools, useReloadOnReconnect } from '../tools/useToolSetup.js'

export function useToolChoice(initial: ToolName, machine?: MachineRef, demands?: LaunchDemands) {
  const platform = usePlatform()
  const [tool, setTool] = useState<ToolName>(initial)
  const toolMeta = useToolMeta(tool)
  const detected = useLoad<ToolStatus[]>(() => platform.agents.detect({ machine }), [platform, machine])
  const tools = useLiveTools(detected.data ?? null, machine)
  useReloadOnReconnect(detected.reload)
  const refusal = useRefusals(tools, demands, machine)

  const autoPicked = useRef(false)
  useEffect(() => {
    if (!tools || autoPicked.current) return
    autoPicked.current = true
    const ok = (t: ToolName) => {
      const d = tools.find((x) => x.name === t)
      return d?.installed === true && d.loggedIn
    }
    setTool((cur) => (ok(cur) ? cur : (tools.find((x) => x.installed && x.loggedIn)?.name ?? cur)))
  }, [tools])

  function info(t: ToolName) {
    return tools?.find((x) => x.name === t)
  }
  const usable = (t: ToolName) => {
    const d = info(t)
    return !tools || (d?.installed === true && d.loggedIn && refusal(t) === null)
  }
  const blocked = tools ? !usable(tool) : false
  return { tool, setTool, toolMeta, tools, info, usable, refusal, blocked, detectError: detected.error, redetect: detected.reload }
}


export function useRefusals(tools: readonly ToolStatus[] | null, demands: LaunchDemands | undefined, machine?: MachineRef): (t: ToolName) => string | null {
  const platform = usePlatform()
  const caps = useLoad<Map<ToolName, AdapterCapabilities>>(
    async () =>
      new Map(
        (await Promise.all((tools ?? []).map((t) => platform.agents.capabilities({ tool: t.name, machine }).then((c) => [t.name, c] as const, () => null)))).filter(
          (e): e is readonly [ToolName, AdapterCapabilities] => e !== null,
        ),
      ),
    [platform, machine, tools],
  ).data
  return (t) => {
    const c = caps?.get(t)
    return c && demands ? launchRefusal(c, toolMeta(tools ?? [], t).label, demands) : null
  }
}
