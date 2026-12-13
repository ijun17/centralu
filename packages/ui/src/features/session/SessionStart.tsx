import { useEffect, useMemo, useState } from 'react'
import type { ToolName } from '@cc/protocol/client'
import { useStore } from '../../store/store.js'
import { toolMeta, useProjectMachine, useTools } from '../../store/selectors.js'
import { useLoad } from '../../app/useLoad.js'
import { useRefusals } from '../project/useToolChoice.js'
import { ToolSetupLine } from '../tools/ToolSetupLine.jsx'
import { useLiveTools, useReloadOnReconnect } from '../tools/useToolSetup.js'
import { PastConversations } from './PastConversations.jsx'

export function SessionStart({
  sessionId,
  projectId,
  tool,
}: {
  sessionId: string
  projectId: string
  tool: string
}) {
  const offer = useToolOffer(projectId, tool)
  const listed = [tool, ...offer.shown.map((t) => t.name).filter((t) => t !== tool && offer.ready(t))]
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center px-4" data-testid="session-start">
      <div className="min-h-6 flex-[2]" aria-hidden />
      <ToolSwitch sessionId={sessionId} tool={tool} offer={offer} />
      <div className="flex min-h-0 w-full max-w-[560px] flex-[3] flex-col overflow-y-auto pb-6">
        <PastConversations sessionId={sessionId} projectId={projectId} tool={tool} tools={listed} />
      </div>
    </div>
  )
}

function useToolOffer(projectId: string, tool: string) {
  const tools = useTools()
  const platform = useStore((s) => s.platform)
  const machine = useProjectMachine(projectId)
  const found = useLoad(
    () => (platform ? platform.agents.detect(machine ?? undefined) : Promise.resolve([])),
    [platform, machine],
  )
  const list = useLiveTools(found.data ?? null, machine)
  useReloadOnReconnect(found.reload)
  const trusted = useStore((s) => !!s.projects[projectId]?.trusted)
  const demands = useMemo(() => ({ projectTrusted: trusted }), [trusted])
  const refusal = useRefusals(list, demands, machine ?? undefined)

  const ready = (t: ToolName) => {
    if (found.error) return true
    const d = list?.find((x) => x.name === t)
    return !!d && d.installed && d.loggedIn && refusal(t) === null
  }
  const needsSetup = (t: ToolName) => {
    const d = list?.find((x) => x.name === t)
    return !!d && (d.setup?.install === 'centralu' || d.setup?.signIn === 'centralu') && !(d.installed && d.loggedIn)
  }
  const shown = tools.filter((t) => t.name === tool || ready(t.name) || needsSetup(t.name))
  const asking = found.loading && !found.data && !found.error
  return { tools, machine, found, list, refusal, ready, needsSetup, shown, asking }
}

function ToolSwitch({ sessionId, tool, offer }: { sessionId: string; tool: string; offer: ReturnType<typeof useToolOffer> }) {
  const { tools, machine, found, list, refusal, needsSetup, shown, asking } = offer
  const [setupFor, setSetupFor] = useState<ToolName | null>(null)
  const stillNeeds = setupFor !== null && setupFor !== tool && needsSetup(setupFor)
  useEffect(() => {
    if (setupFor !== null && !stillNeeds) setSetupFor(null)
  }, [setupFor, stillNeeds])
  const lit = stillNeeds ? setupFor : tool

  const pick = (t: ToolName) => {
    if (t === tool) {
      setSetupFor(null)
      return
    }
    if (needsSetup(t)) {
      setSetupFor(t)
      return
    }
    setSetupFor(null)
    void useStore.getState().switchTool(sessionId, t)
    useStore.getState().askComposerFocus(sessionId)
  }

  return (
    <div className="flex flex-col items-center">
    <div
      className="inline-flex gap-0.5 rounded-full border border-line p-0.5"
      role="radiogroup"
      aria-label="Tool"
      data-testid="session-start-tools"
    >
      {shown.map((t) => {
        const on = t.name === lit
        return (
          <button
            key={t.name}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => pick(t.name)}
            data-testid={`session-start-tool-${t.name}`}
            className={`rounded-full px-3.5 py-1 text-sm transition-colors ${
              on ? 'bg-surface-hover text-ink' : 'text-ink-muted hover:bg-surface-hover/50 hover:text-ink'
            } ${needsSetup(t.name) && !on ? 'opacity-50' : ''}`}
          >
            {t.label}
          </button>
        )
      })}
      {asking && (
        <span
          className="cc-skeleton h-7 w-20 animate-pulse rounded-full bg-surface-hover/50"
          role="status"
          aria-label="Looking for other tools"
        />
      )}
    </div>
    <ToolSetupLine
      status={list?.find((x) => x.name === setupFor)}
      label={setupFor ? toolMeta(tools, setupFor).label : ''}
      login={setupFor ? toolMeta(tools, setupFor).login : ''}
      machine={machine}
      shown={stillNeeds}
      refusal={setupFor ? refusal(setupFor) : null}
      terminal={{
        login: (label, command) => `${label} needs a login — run ${command} in a terminal`,
        missing: (label, detail) => `${label} not found (${detail})`,
      }}
      redetect={() => void found.reload()}
      testId="session-start-tool-blocked"
      className="mt-2 max-w-[560px] text-center text-xs leading-body text-ink-muted"
    />
    </div>
  )
}
