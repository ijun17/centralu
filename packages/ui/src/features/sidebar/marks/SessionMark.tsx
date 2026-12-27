import { isMirrored, sessionLook, type SessionSummary } from '@cc/core'
import { saidState } from '@cc/protocol/client'
import { useStore } from '../../../store/store.js'
import { whyStopped } from '../../../components/primitives.jsx'
import { ToolMark } from './ToolMark.jsx'

type Marked = { s: SessionSummary; background?: { tasks: SessionSummary['backgroundTasks']; testId: string } }

export function SessionMark({ s, background }: Marked) {
  const machines = useStore((st) => st.machines)
  return (
    <ToolMark
      tool={s.tool}
      state={saidState(s)}
      look={sessionLook(s)}
      asleep={!s.live && !isMirrored(s, machines)}
      interruption={s.interruption ?? null}
      why={whyStopped(s)}
      background={background}
    />
  )
}

export function SessionMarkName(marked: Marked) {
  return (
    <>
      <SessionMark {...marked} />
      <span className="truncate">{marked.s.name}</span>
    </>
  )
}
