import { useEffect } from 'react'
import { runsOlderCli } from '@cc/protocol/client'
import type { SessionSummary } from '@cc/core'
import { Button } from '../../components/Button.jsx'
import { useStore } from '../../store/store.js'
import { useToolMeta } from '../../store/selectors.js'

export function AgentVersionNotice({ session }: { session: SessionSummary }) {
  const machine = session.machine ?? null
  const versions = useStore((s) => (machine ? s.machineAgentVersions[machine] : s.agentVersions) ?? null)
  const installed = versions?.installed[session.tool] ?? null
  const autoApply = versions?.autoApply ?? false
  const label = useToolMeta(session.tool).label
  const apply = useStore((s) => s.applyAgentVersions)
  const check = useStore((s) => s.checkMachineAgentVersions)
  const known = versions !== null
  useEffect(() => {
    if (machine && session.live && !known) void check(machine)
  }, [machine, session.live, known, check])
  if (!session.live || !runsOlderCli(session.agentVersion, installed)) return null
  const text = `${label} ${installed} installed — this session runs ${session.agentVersion}`
  return (
    <span className="flex min-w-0 items-center gap-1.5" data-testid="agent-version-notice">
      <span
        className="readout truncate text-xs text-ink-faint"
        data-testid="agent-version-text"
        title={
          autoApply
            ? `${text}. It restarts on ${installed} by itself once it is idle; the conversation continues.`
            : `${text}. The conversation continues after a restart.`
        }
      >
        {text}
      </span>
      <Button
        variant="quiet"
        size="xs"
        className="shrink-0"
        data-testid="agent-version-apply"
        title="Restart every idle session on the installed version. Busy sessions keep running."
        onClick={() => void apply(machine)}
      >
        Update idle sessions
      </Button>
    </span>
  )
}
