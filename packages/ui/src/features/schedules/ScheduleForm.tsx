import type { ReactNode } from 'react'
import { Button } from '../../components/Button.jsx'
import { Fold } from '../../components/Fold.jsx'
import { useHeld, usePresence } from '../../components/presence.js'
import { Segmented } from '../../components/Segmented.jsx'
import { FieldLabel, TextArea, TextField } from '../../components/TextField.jsx'
import { machineNameOf, projectLabelOf } from '../../store/names.js'
import { useStore, type AppState } from '../../store/store.js'
import { SettingsSelect } from '../settings/OtherChoice.jsx'
import { whoOf } from './ScheduleList.jsx'
import { isComplete, REPEATS, writtenIn, zoneElsewhere, type OpenForm, type ScheduleDraft, type Target } from './scheduleDraft.js'

type Choice = { id: string; name: string; group: string; machine: string | null }

const REPEAT_WORDS: Record<(typeof REPEATS)[number], string> = { daily: 'Every day', weekdays: 'Weekdays', weekly: 'Every week', hourly: 'Every hour', once: 'Once' }
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const canReach = (s: Pick<AppState, 'machines'>, machine: string | null | undefined): boolean => !machine || s.machines[machine]?.status === 'connected'

const TARGETS: Record<Target, { words: string; label: string; choices: (s: Pick<AppState, 'projects' | 'sessions' | 'machines'>) => Choice[] }> = {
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
}
const isTarget = (value: string): value is Target => value in TARGETS
const TARGET_KINDS = Object.keys(TARGETS).filter(isTarget)

export function ScheduleForm({ form, draft, onChange, onSave, onClose }: { form: OpenForm; draft: ScheduleDraft; onChange: (part: Partial<ScheduleDraft>) => void; onSave: () => void; onClose: () => void }) {
  const { saving, error, of } = form
  const projects = useStore((s) => s.projects)
  const sessions = useStore((s) => s.sessions)
  const machines = useStore((s) => s.machines)
  const said = useHeld(error)
  const kind = draft.target
  const target = kind && TARGETS[kind]
  const who = useStore((s) => (of && !target ? whoOf(s, of) : undefined))
  const offered = (target?.choices({ projects, sessions, machines }) ?? []).filter((c) => (draft.of ? c.machine === draft.of.machine : canReach({ machines }, c.machine)))
  const picked = offered.find((c) => kind && c.id === draft.ids[kind])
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
      <TextArea
        label="What to do"
        value={draft.text}
        onChange={(e) => onChange({ text: e.target.value })}
        placeholder="Look at the new issues and mail me what matters"
        data-testid="schedule-text"
      />
      <div>
        <FieldLabel hint={who}>Who does it</FieldLabel>
        <Segmented label="Who does it" value={draft.target} options={TARGET_KINDS.map((value) => ({ value, label: TARGETS[value].words, testId: `schedule-to-${value}` }))} onChange={(target) => onChange({ target })} />
      </div>
      {kind && target && (
        <PickField label={target.label} value={picked?.id ?? ''} onPick={(id) => onChange({ target: kind, ids: { ...draft.ids, [kind]: id } })} testId="schedule-target">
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

function PickField({ label, value, onPick, testId, children }: { label: string; value: string; onPick: (value: string) => void; testId: string; children: ReactNode }) {
  return (
    <label className="cc-fade block min-w-28 flex-1">
      <FieldLabel>{label}</FieldLabel>
      <SettingsSelect tone="compact" className="w-full" value={value} onChange={(e) => onPick(e.target.value)} data-testid={testId}>
        {children}
      </SettingsSelect>
    </label>
  )
}
