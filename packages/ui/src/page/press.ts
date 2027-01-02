import { useStore } from '../store/store.js'
import type { COMMANDS } from './build.js'
import { projectNamed, sessionNamed } from './named.js'
import { PAGE_LAYER } from './templates.js'

type Command = (typeof COMMANDS)[number]

const sessionOf = (from: Element): string | undefined => {
  const named = from.closest('[session]')?.getAttribute('session')
  const s = useStore.getState()
  return named ? sessionNamed(s, named) : (s.focusedSessionId ?? undefined)
}

function openWhatItIs(from: Element): void {
  const s = useStore.getState()
  const thing = from.closest('[mail], [report], [path], [session], app-row, [project]')
  const at = (fact: string) => thing?.getAttribute(fact)
  const project = projectNamed(s, from.closest('[project]')?.getAttribute('project') ?? '')
  const mail = at('mail')
  const report = at('report')
  const path = at('path')
  if (mail) {
    const item = [...(s.mail?.waiting ?? []), ...(s.mail?.feed ?? [])].find((m) => m.id === mail)
    if (item) void s.openMail(item)
    s.toggleInbox(true)
  } else if (report) s.openReport(report)
  else if (path) s.openFile(path, project ?? null)
  else if (thing?.localName === 'app-row') {
    const app = s.externalApps.find((a) => a.projectId === project && a.name === at('name'))
    if (app?.projectId) s.openApp(app.projectId, app.appId)
  } else if (at('session')) {
    const id = sessionOf(from)
    if (id) s.openWaiting(id)
  } else if (project) s.focusProject(project)
}

const ACTS: Record<Exclude<Command, 'press'>, (from: Element, value: string) => void> = {
  open: openWhatItIs,
  send(from, text) {
    const id = sessionOf(from)
    if (id && text.trim()) void useStore.getState().send(id, text)
  },
  stop(from) {
    const id = sessionOf(from)
    if (id) void useStore.getState().interrupt(id)
  },
  archive(from) {
    const id = sessionOf(from)
    const s = useStore.getState()
    const name = id && s.sessions[id]?.name
    if (id) void s.archiveSession(id, 'keep', false).then((asks) => asks && s.setToast(`${name} was not archived${asks[0] ? `. Archiving it drops: ${asks[0]}` : ': it is still working'}`))
  },
  start(from, text) {
    const s = useStore.getState()
    const named = from.closest('[project]')?.getAttribute('project')
    const id = named ? projectNamed(s, named) : s.focusedProjectId
    if (id) void s.startSessionNow(id, text)
  },
}

function pressOurs(button: Element, which: string): void {
  const part = button.closest(PAGE_LAYER)?.parentElement
  const ours = [...(part?.querySelectorAll<HTMLElement>(which || 'button') ?? [])].find((el) => !part?.contains(el.closest(PAGE_LAYER)))
  const pressed = ours?.matches('button') ? ours : ours?.querySelector('button')
  pressed?.click()
}

export function hearPresses({ target, isTrusted }: MouseEvent): void {
  const button = isTrusted && target instanceof Element ? target.closest(`${PAGE_LAYER} button[command]`) : null
  if (!button) return
  const value = button.getAttribute('value') ?? ''
  const command = button.getAttribute('command')
  if (command === 'press') return pressOurs(button, value)
  Object.entries(ACTS).find(([name]) => name === command)?.[1](button, value)
}
