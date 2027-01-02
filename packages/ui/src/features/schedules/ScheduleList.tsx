import { useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { formatWhen } from '@cc/core'
import { plainLine, type Schedule, type ScheduleAct, type ScheduleRun } from '@cc/protocol/client'
import { Button } from '../../components/Button.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { Fold } from '../../components/Fold.jsx'
import { InlineConfirm } from '../../components/InlineConfirm.jsx'
import { useKeptFocus } from '../../components/keptFocus.js'
import { ListRow, RowLines } from '../../components/ListRow.jsx'
import { LoadFailedFold } from '../../components/LoadFailed.jsx'
import { SkeletonLines } from '../../components/Skeleton.jsx'
import { Unreached } from '../../components/Unreached.jsx'
import { useLeavingRows } from '../../components/useLeavingRows.js'
import { machineNameOf, projectLabelOf, sessionNameOf } from '../../store/names.js'
import { scheduleRows, type StartsByItself } from '../../store/schedules.js'
import { useStore, type AppState } from '../../store/store.js'
import { zoneElsewhere } from './scheduleDraft.js'

const LINE_MAX = 140
const ACTS: Record<ScheduleAct | 'edit', string> = { run: 'Run now', pause: 'Pause', resume: 'Resume', edit: 'Edit', delete: 'Delete…' }
const isAct = (what: string): what is keyof typeof ACTS => what in ACTS
const RESULTS: Record<string, string> = { sent: 'Sent', skipped: 'Skipped', failed: 'Failed' }

export const pressOf = (id: string, what: string): string => `${what} ${id}`

export function whoOf(s: AppState, { to, machine }: Schedule): string {
  if (to.kind === 'person') return 'You'
  const session = to.sessionId ? s.sessions[to.sessionId] : undefined
  if (session) return sessionNameOf(s.machines, session)
  const project = to.projectId ? projectLabelOf(s.projects, to.projectId) : ''
  const name = to.kind === 'new' ? `New session in ${project || to.name || 'a project'}` : [to.name, to.kind === 'miniapp' && project].filter(Boolean).join(' in ')
  return machine ? `${name} on ${machineNameOf(s.machines, machine)}` : name
}

export type Acting = { acting: readonly string[]; onAct: (id: string, what: ScheduleAct) => void }

export function ScheduleList({ acting, onAct, onEdit }: { onEdit: (schedule: Schedule) => void } & Acting) {
  const schedules = useStore((s) => s.schedules)
  const sessions = useStore((s) => s.sessions)
  const rows = useMemo(() => scheduleRows({ schedules, sessions }), [schedules, sessions])
  const shown = useLeavingRows(rows, (row) => row.id)
  const [openId, setOpenId] = useState<string | null>(null)
  const place = useRef<HTMLDivElement>(null)
  useKeptFocus(place)
  return (
    <schedule-list ref={place} className="block outline-none">
      <LoadFailedFold what="the schedules" error={schedules?.trouble ?? null} onRetry={() => void useStore.getState().refreshSchedules()} className="px-4 pt-2" testId="schedules-trouble" />
      {shown.length === 0 && schedules === null ? (
        <SkeletonLines className="px-4 py-3" label="Loading the schedules" testId="schedules-loading" />
      ) : shown.length === 0 && schedules?.trouble === undefined ? (
        <EmptyState form="pane" className="cc-fade px-4 py-10" testId="schedules-empty" title="No schedules yet" hint="Make one here, or ask an agent to do something at a set time" />
      ) : (
        <ul className="flex flex-col gap-0.5 p-1" data-testid="schedules-list">
          {shown.map(({ row, place }) => (
            <ScheduleRow key={row.id} schedule={row} open={openId === row.id} leaving={place === null} onToggle={() => setOpenId(openId === row.id ? null : row.id)} acting={acting} onAct={onAct} onEdit={() => onEdit(row)} />
          ))}
        </ul>
      )}
      <Unreached what="schedules" unreached={schedules?.unreached} className="px-4 pb-3 pt-1" testId="schedules-unreached" />
    </schedule-list>
  )
}

function ScheduleRow({ schedule, open, leaving, onToggle, ...does }: { schedule: StartsByItself; open: boolean; leaving: boolean; onToggle: () => void; onEdit: () => void } & Acting) {
  const { id, text, words, zone, next, paused, to } = schedule
  const [who, project] = useStore(useShallow((s) => [whoOf(s, schedule), to.projectId ? projectLabelOf(s.projects, to.projectId) : undefined]))
  const line = plainLine(text, LINE_MAX)
  const time = next === null ? undefined : formatWhen(next)
  const often = zoneElsewhere(zone) ? `${words} (${zone})` : words
  return (
    <ListRow
      as="schedule-row"
      facts={{ text: line, time, session: to.sessionId ?? undefined, project, paused }}
      compact
      leaving={leaving}
      expanded={open}
      onClick={onToggle}
      testId={`schedule-${id}`}
      below={
        <Fold open={open}>
          <ScheduleDetails schedule={schedule} {...does} />
        </Fold>
      }
    >
      <span className="cc-fade block">
        <RowLines title={line} strong={!paused} end={paused ? 'Paused' : time}>
          <span className="min-w-0 truncate">{[often, who].filter(Boolean).join(' · ')}</span>
        </RowLines>
      </span>
    </ListRow>
  )
}

function ScheduleDetails({ schedule, acting, onAct, onEdit }: { schedule: StartsByItself; onEdit: () => void } & Acting) {
  const { id, text, to, by, runs, can, ownTimer } = schedule
  const place = useRef<HTMLDivElement>(null)
  useKeptFocus(place)
  const [asking, setAsking] = useState(false)
  const setBy = useStore((s) => (by.sessionId ? (s.sessions[by.sessionId]?.name ?? by.name) : null))
  const press = (what: keyof typeof ACTS) => {
    if (what === 'edit') onEdit()
    else if (what === 'delete') setAsking(true)
    else onAct(id, what)
  }
  return (
    <div ref={place} className="px-3 pb-2.5 pt-1 text-xs leading-body text-ink-muted outline-none" data-testid={`schedule-details-${id}`}>
      <p className="whitespace-pre-wrap break-words text-sm">{text}</p>
      <p className="mt-1 text-ink-faint">{ownTimer ? 'The agent set this timer itself, and only it can change it. It ends when the agent stops.' : setBy && `Set by ${setBy}`}</p>
      {runs.length > 0 && (
        <ul className="mt-2 grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-3" aria-label="Last runs">
          {runs.map((run) => (
            <RunLine key={run.at} run={run} ofApp={to.kind === 'miniapp'} />
          ))}
        </ul>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {can.filter(isAct).map((what) => (
          <Button key={what === 'resume' ? 'pause' : what} size="sm" className="aria-disabled:opacity-50" aria-disabled={acting.includes(pressOf(id, what)) || undefined} onClick={() => press(what)} data-testid={`schedule-${what}-${id}`}>
            {ACTS[what]}
          </Button>
        ))}
      </div>
      <Fold open={asking}>
        <InlineConfirm text="Delete this schedule? It does not run again." yesLabel="Delete" tone="danger" onYes={() => onAct(id, 'delete')} onNo={() => setAsking(false)} testId={`schedule-confirm-${id}`} />
      </Fold>
    </div>
  )
}

function RunLine({ run: { at, result, why, sessionId, runId }, ofApp }: { run: ScheduleRun; ofApp: boolean }) {
  const known = useStore((s) => sessionId !== null && s.sessions[sessionId] !== undefined)
  const open = () => {
    if (sessionId === null) return
    useStore.getState().focusSession(sessionId)
    useStore.getState().toggleSchedules(false)
  }
  const sent = ofApp ? (runId ? 'Ran' : 'Started') : RESULTS.sent
  const said = [result === 'sent' ? sent : (RESULTS[result] ?? result), why].filter(Boolean).join('. ')
  return (
    <li className="contents">
      <span className="readout text-ink-faint">{formatWhen(at)}</span>
      <span className="break-words">{said}</span>
      {known ? (
        <Button variant="ghost" size="xs" onClick={open} aria-label={`Open the session of ${formatWhen(at)}`}>
          Open
        </Button>
      ) : (
        <span />
      )}
    </li>
  )
}
