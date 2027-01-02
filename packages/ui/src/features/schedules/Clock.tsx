import { useRef, useState, type Dispatch, type Ref, type SetStateAction } from 'react'
import { errorMessage, type ScheduleAct } from '@cc/protocol/client'
import { Button } from '../../components/Button.jsx'
import { ClockIcon, TOP_BAR_ICON } from '../../components/icons.jsx'
import { Pill } from '../../components/Pill.jsx'
import { Popover } from '../../components/Popover.jsx'
import { sidebarProjectIdOf } from '../../store/names.js'
import { startByThemselves } from '../../store/schedules.js'
import { newSessionProjectOf, useStore } from '../../store/store.js'
import { draftNow, newDraft, toSave, type OpenForm, type ScheduleDraft } from './scheduleDraft.js'
import { ScheduleForm } from './ScheduleForm.jsx'
import { pressOf, ScheduleList, type Acting } from './ScheduleList.jsx'

function openForm(of: OpenForm['of']): OpenForm {
  const s = useStore.getState()
  const here = newSessionProjectOf(s)
  const fresh = newDraft(new Date(), { new: here ? sidebarProjectIdOf(s.projects, here) : '', session: s.focusedSessionId ?? '', miniapp: '' })
  return { of, fresh, changed: {}, saving: false, error: null }
}

export function Clock({ away = false, ref }: { away?: boolean; ref?: Ref<HTMLSpanElement> }) {
  const open = useStore((s) => s.schedulesOpen)
  const toggle = useStore((s) => s.toggleSchedules)
  const count = useStore(startByThemselves)
  const anchor = useRef<HTMLSpanElement>(null)
  const [form, setForm] = useState<OpenForm | null>(null)
  const [acting, setActing] = useState<readonly string[]>([])
  const act = async (id: string, what: ScheduleAct) => {
    const press = pressOf(id, what)
    if (acting.includes(press)) return
    setActing((all) => [...all, press])
    await useStore.getState().actOnSchedule(id, what)
    setActing((all) => all.filter((x) => x !== press))
  }
  return (
    <span ref={ref} className={`flex shrink-0 ${away ? 'pointer-events-none invisible absolute opacity-0' : 'transition-opacity duration-150'}`}>
      <clock-button ref={anchor} className="flex">
        <Pill tone={count > 0 ? 'muted' : 'faint'} onClick={() => toggle()} title="Schedules" aria-label={`Schedules, ${count} to start`} aria-haspopup="dialog" aria-expanded={open} data-testid="clock">
          <ClockIcon size={TOP_BAR_ICON} />
          <span className="readout text-md leading-none" data-testid="clock-count">
            {count}
          </span>
        </Pill>
      </clock-button>
      <Popover open={open} onClose={() => toggle(false)} anchor={anchor} closeOnBlur="into-frame" role="dialog" label="Schedules" testId="schedules" focusOn={form ? '[data-testid="schedule-text"], [data-testid="schedule-target"]' : undefined} className="w-[440px] max-w-[calc(100vw/var(--text-zoom)-1rem)]">
        <Schedules form={form} setForm={setForm} acting={acting} onAct={(id, what) => void act(id, what)} />
      </Popover>
    </span>
  )
}

function Schedules({ form, setForm, acting, onAct }: { form: OpenForm | null; setForm: Dispatch<SetStateAction<OpenForm | null>> } & Acting) {
  const kept = useStore((s) => s.schedules?.schedules)
  const draft = form && draftNow(form, kept ?? [])
  const change = (part: Partial<ScheduleDraft>) => setForm((f) => f && (f.saving ? f : { ...f, changed: { ...f.changed, ...part } }))
  const close = () => setForm((f) => (f?.saving ? f : null))
  const save = async () => {
    if (!draft || form.saving) return
    setForm({ ...form, saving: true, error: null })
    try {
      await useStore.getState().saveSchedule(toSave(form, draft))
      setForm(null)
    } catch (e) {
      const error = errorMessage(e)
      setForm({ ...form, saving: false, error })
      if (!useStore.getState().schedulesOpen) useStore.getState().setToast(`Could not save the schedule: ${error}`)
    }
  }
  return (
    <>
      <header className="-mx-1 -mt-1 flex min-h-header items-center gap-2 border-b border-line px-4 py-1">
        <h2 className="text-sm font-medium text-ink">{form ? (form.of ? 'Edit schedule' : 'New schedule') : 'Schedules'}</h2>
        {!form && (
          <Button size="sm" className="ml-auto" onClick={() => setForm(openForm(null))} data-testid="schedule-new">
            New schedule
          </Button>
        )}
      </header>
      <div key={form ? 'form' : 'list'} className="cc-fade -mx-1 -mb-1 max-h-[calc(70vh/var(--text-zoom))] overflow-y-auto">
        {draft ? (
          <schedule-form className="block">
            <ScheduleForm form={form} draft={draft} onChange={change} onSave={() => void save()} onClose={close} />
          </schedule-form>
        ) : (
          <ScheduleList acting={acting} onAct={onAct} onEdit={(schedule) => setForm(openForm(schedule))} />
        )}
      </div>
    </>
  )
}
