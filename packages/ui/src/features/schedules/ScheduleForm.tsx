import type { ReactNode } from 'react'
import type { Schedule } from '@cc/protocol/client'
import { Button } from '../../components/Button.jsx'
import { Fold } from '../../components/Fold.jsx'
import { useHeld, usePresence } from '../../components/presence.js'
import { Segmented } from '../../components/Segmented.jsx'
import { FieldLabel, TextArea, TextField } from '../../components/TextField.jsx'
import { buildCatalog } from '../../store/app-catalog.js'
import { machineNameOf, projectLabelOf } from '../../store/names.js'
import { useStore, type AppState } from '../../store/store.js'
import { PickField } from './PickField.jsx'
import { whoOf } from './ScheduleList.jsx'
import { ToolField } from './ToolField.jsx'
import { calledApp, isComplete, keptTool, REPEATS, writtenIn, zoneElsewhere, type OpenForm, type ScheduleDraft, type Target } from './scheduleDraft.js'

type Known = Pick<AppState, 'projects' | 'sessions' | 'machines' | 'externalApps'>
type Choice = { id: string; name: string; group: string; machine: string | null; cannotRun?: boolean }

const REPEAT_WORDS: Record<(typeof REPEATS)[number], string> = { daily: 'Every day', weekdays: 'Weekdays', weekly: 'Every week', hourly: 'Every hour', once: 'Once' }
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const canReach = (s: Pick<AppState, 'machines'>, machine: string | null | undefined): boolean => !machine || s.machines[machine]?.status === 'connected'

const TARGETS: Record<Target, { words: string; label: string; choices: (s: Known) => Choice[] }> = {
  new: {
    words: 'New session',
    label: 'Project',
    choices: ({ projects }) => Object.values(projects).filter((p) => !p.placeOf).map((p) => ({ id: p.id, name: p.name, group: '', machine: p.machine ?? null })),
  },
  session: {
    words: 'Existing session',
    label: 'Session',
    choices: ({ projects, sessions }) => Object.values(sessions).map((x) => ({ id: x.id, name: x.name, group: projectLabelOf(projects, x.projectId), machine: x.machine ?? null })),
  },
  miniapp: {
    words: 'Mini app',
    label: 'Mini app',
    choices: ({ projects, externalApps, machines }) =>
      buildCatalog(externalApps, machines).external.filter((a) => !projects[a.projectId]?.placeOf).map((a) => ({ id: a.key, name: a.title, group: projectLabelOf(projects, a.projectId), machine: a.info.machine ?? null, cannotRun: !a.status.runnable })),
  },
}
const isTarget = (value: string): value is Target => value in TARGETS
const TARGET_KINDS = Object.keys(TARGETS).filter(isTarget)

export function ScheduleForm({ form, draft, onChange, onSave, onClose }: { form: OpenForm; draft: ScheduleDraft; onChange: (part: Partial<ScheduleDraft>) => void; onSave: () => void; onClose: () => void }) {
  const { saving, error, of } = form
  const projects = useStore((s) => s.projects)
  const sessions = useStore((s) => s.sessions)
  const machines = useStore((s) => s.machines)
  const externalApps = useStore((s) => s.externalApps)
  const said = useHeld(error)
  const kind = draft.target
  const target = kind && TARGETS[kind]
  const who = useStore((s) => (of && !target ? whoOf(s, of) : undefined))
  const had = draft.of && kind === 'miniapp' ? appHad(draft.of, projects) : null
  const known = target?.choices({ projects, sessions, machines, externalApps }) ?? []
  const there = had ? [had, ...known.filter((c) => c.id !== had.id)] : known
  const offered = there
    .filter((c) => (draft.of ? c.machine === draft.of.machine : canReach({ machines }, c.machine)))
    .filter((c) => !c.cannotRun || c.id === had?.id || (kind && c.id === draft.ids[kind]))
  const picked = offered.find((c) => kind && c.id === draft.ids[kind])
  const appName = useHeld(kind === 'miniapp' ? picked?.name : null) ?? ''
  return (
    <form
      className="grid gap-3 px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault()
        onSave()
      }}
      aria-busy={saving || undefined}
      data-testid="schedule-form"
    >
      <div>
        <Fold open={kind !== 'miniapp'} className="pb-3">
          <TextArea
            label="What to do"
            value={draft.text}
            onChange={(e) => onChange({ text: e.target.value })}
            placeholder="Look at the new issues and mail me what matters"
            data-testid="schedule-text"
          />
        </Fold>
        <FieldLabel hint={who}>Who does it</FieldLabel>
        <Segmented label="Who does it" value={draft.target} options={TARGET_KINDS.map((value) => ({ value, label: TARGETS[value].words, testId: `schedule-to-${value}` }))} onChange={(target) => onChange({ target })} />
      </div>
      {kind && target && (
        <div>
          <PickField label={target.label} value={picked?.id ?? ''} onPick={(id) => onChange({ target: kind, ids: { ...draft.ids, [kind]: id }, ...(kind === 'miniapp' && { tool: null }) })} testId="schedule-target">
            {!picked && <option value="">Choose a {target.label.toLowerCase()}</option>}
            {byGroup(offered).map(([group, list]) => {
              const options = list.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.machine ? `${c.name} on ${machineNameOf(machines, c.machine)}` : c.name}
                </option>
              ))
              return group ? (
                <optgroup key={group} label={group}>
                  {options}
                </optgroup>
              ) : (
                options
              )
            })}
          </PickField>
          <Fold open={kind === 'miniapp' && picked !== undefined} className="pt-3">
            <ToolField key={draft.ids.miniapp} app={draft.ids.miniapp} appName={appName} tool={draft.tool} had={draft.of && had?.id === draft.ids.miniapp ? keptTool(draft.of) : null} choosing={'tool' in form.changed} onPick={(tool) => onChange({ target: kind, ids: draft.ids, tool })} />
          </Fold>
        </div>
      )}
      <WhenFields draft={draft} change={onChange} hint={zoneElsewhere(draft.of?.zone) ?? (picked?.machine ? `on ${machineNameOf(machines, picked.machine)}` : undefined)} />
      <Fold open={error !== null}>
        <p className="break-words text-xs leading-body text-danger" role="alert" data-testid="schedule-error">
          Could not save the schedule: {said}
        </p>
      </Fold>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose} data-testid="schedule-cancel">
          Cancel
        </Button>
        <Button type="submit" variant="primary" onRaised disabled={!isComplete(form, draft, picked !== undefined)} aria-disabled={saving || undefined} data-testid="schedule-save">
          {saving ? 'Saving…' : draft.of ? 'Save' : 'Schedule'}
        </Button>
      </div>
    </form>
  )
}

function appHad(of: Schedule, projects: AppState['projects']): Choice | null {
  const id = calledApp(of)
  return id === null ? null : { id, name: of.to.name ?? '', group: of.to.projectId ? projectLabelOf(projects, of.to.projectId) : '', machine: of.machine }
}

function byGroup(choices: readonly Choice[]): [string, Choice[]][] {
  const groups = new Map<string, Choice[]>()
  for (const c of choices) groups.set(c.group, [...(groups.get(c.group) ?? []), c])
  return [...groups]
}

function WhenFields({ draft, change, hint }: { draft: ScheduleDraft; change: (part: Partial<ScheduleDraft>) => void; hint?: string }) {
  const { repeat, day, date, time, of } = draft
  const written = of && writtenIn(of)
  const dated = repeat === 'weekly' || repeat === 'once' ? repeat : null
  const field = useHeld(dated)
  return (
    <div className="flex flex-wrap gap-2">
      <PickField label="When" value={repeat} onPick={(value) => change({ repeat: REPEATS.find((r) => r === value) ?? 'asWritten' })} testId="schedule-repeat">
        {written && <option value="asWritten">{written}</option>}
        {REPEATS.map((r) => (
          <option key={r} value={r}>
            {REPEAT_WORDS[r]}
          </option>
        ))}
      </PickField>
      <Coming when={dated !== null}>
        {field === 'weekly' ? (
          <PickField label="Day" value={day} onPick={(value) => change({ day: value })} testId="schedule-day">
            {DAY_NAMES.map((name, i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </PickField>
        ) : (
          <TextField type="date" label="Date" text="sm" size="sm" fieldClassName="cc-fade min-w-28 flex-1" value={date} onChange={(e) => change({ date: e.target.value })} data-testid="schedule-date" />
        )}
      </Coming>
      <Coming when={repeat !== 'hourly' && repeat !== 'asWritten'}>
        <TextField type="time" label="Time" hint={hint} text="sm" size="sm" fieldClassName="min-w-28 flex-1" value={time} onChange={(e) => change({ time: e.target.value })} data-testid="schedule-time" />
      </Coming>
    </div>
  )
}

function Coming({ when, children }: { when: boolean; children: ReactNode }) {
  const { shown, leaving } = usePresence(when)
  return shown ? (
    <div inert={leaving} className={`flex min-w-28 flex-1 ${leaving ? 'cc-fade-out' : 'cc-fade'}`}>
      {children}
    </div>
  ) : null
}
