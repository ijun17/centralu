import { memo, useEffect, useState, type ComponentType } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { needsAnswer, sessionLook, type SessionSummary } from '@cc/core'
import { isAssistantKind } from '@cc/protocol/client'
import type { PlacedPart } from '@cc/protocol/page-names'
import { TopBar } from '../app/TopBar.jsx'
import { RequestCards } from '../features/approval/RequestCards.jsx'
import { RowsSettled, useRowsSettled } from '../features/approval/RowApproval.jsx'
import { InboxButton } from '../features/inbox/InboxButton.jsx'
import { arrangeInbox, paneShows, rowOfMail } from '../features/inbox/inboxList.js'
import { InboxPane } from '../features/inbox/InboxPanel.jsx'
import { InboxRows } from '../features/inbox/InboxRows.jsx'
import { Clock } from '../features/schedules/Clock.jsx'
import { Composer } from '../features/session/Composer.jsx'
import { SessionPane, SessionView } from '../features/session/SessionView.jsx'
import { AssistantButton } from '../features/sidebar/AssistantButton.jsx'
import { GridButton } from '../features/sidebar/GridButton.jsx'
import { ProjectSessionDialogs } from '../features/sidebar/project/ProjectSessionDialogs.jsx'
import { ReportButton } from '../features/sidebar/ReportButton.jsx'
import { useRowsUi } from '../features/sidebar/rows/rowsUi.js'
import { SessionListRow } from '../features/sidebar/rows/SessionListRow.jsx'
import { AddProject, ProjectList, SearchBox, Sidebar } from '../features/sidebar/Sidebar.jsx'
import { blockProjectIds, projectLabelOf } from '../store/names.js'
import { sidebarSessionsOf, useInbox, useSelectedSessionId } from '../store/selectors.js'
import { useStore, type AppState } from '../store/store.js'
import { sessionFacts } from './facts.js'
import { sessionNamed } from './named.js'
import { usePlaces, type Place, type PlaceFacts } from './places.js'
import { hearPresses } from './press.js'

type Given = { facts: PlaceFacts; host: HTMLElement }

function sessionsFor(s: AppState, { state, project, session }: PlaceFacts): SessionSummary[] {
  const only = session && sessionNamed(s, session)
  const listed = blockProjectIds(s.projects).flatMap((id) => sidebarSessionsOf(s, id))
  const alone = Object.values(s.sessions).filter((x) => !x.projectId && !isAssistantKind(x.kind))
  const states = state?.split(/\s+/)
  return [...listed, ...alone].filter((x) => (!session || x.id === only) && (!states || states.includes(sessionLook(x))) && (!project || projectLabelOf(s.projects, x.projectId) === project))
}

const useSessionHere = ({ facts: { session }, host }: Given): string | undefined => {
  const named = session ?? host.parentElement?.closest('[session]')?.getAttribute('session')
  return useStore((s) => (named ? sessionNamed(s, named) : (s.focusedSessionId ?? undefined)))
}

function SessionList({ facts }: Given) {
  const sessions = useStore(useShallow((s) => sessionsFor(s, facts)))
  const projects = useStore((s) => s.projects)
  const focusedSessionId = useSelectedSessionId()
  const { rows, dialogs } = useRowsUi()
  return (
    <session-list role="list" className="block" state={facts.state} project={facts.project} empty={sessions.length === 0}>
      {sessions.map((s) => (
        <SessionListRow
          key={s.id}
          row={{ s, nested: false, depth: 0, parentId: null, below: [], folded: false }}
          projectId={s.projectId ?? ''}
          project={projectLabelOf(projects, s.projectId)}
          onReorder={NO_ORDER}
          focusedSessionId={focusedSessionId}
          {...rows}
        />
      ))}
      <ProjectSessionDialogs defaultTool="" sessions={sessions} {...dialogs} />
    </session-list>
  )
}
const NO_ORDER = () => {}

const SessionCount = ({ facts }: Given) => <session-count state={facts.state}>{useStore((s) => sessionsFor(s, facts).length)}</session-count>

function ChatPane(given: Given) {
  const id = useSessionHere(given)
  return id ? <SessionPane sessionId={id} /> : <SessionView />
}

function ChatInput(given: Given) {
  const id = useSessionHere(given)
  return id ? (
    <chat-input className="block">
      <Composer sessionId={id} />
    </chat-input>
  ) : null
}

function WaitingCards({ facts }: Given) {
  const waiting = useStore(useShallow((s) => sessionsFor(s, facts).filter(needsAnswer)))
  const projects = useStore((s) => s.projects)
  const { settled, waits } = useRowsSettled('')
  return (
    <waiting-cards className="block" empty={waiting.length === 0}>
      <RowsSettled.Provider value={settled}>
        {waiting.map((s) => (
          <chat-cards key={s.id} className="block" {...sessionFacts(s, projectLabelOf(projects, s.projectId))}>
            <button type="button" className="flex w-full items-baseline gap-1.5 px-3 pt-2 text-left text-sm text-ink hover:underline" onClick={() => useStore.getState().openWaiting(s.id)}>
              <span className="truncate">{s.name}</span>
              <span className="truncate text-xs text-ink-faint">{projectLabelOf(projects, s.projectId)}</span>
            </button>
            <RequestCards sessionId={s.id} approval={s.pendingApproval} questions={s.pendingQuestions} waits={waits} />
          </chat-cards>
        ))}
      </RowsSettled.Provider>
    </waiting-cards>
  )
}

function InboxList() {
  const now = Date.now()
  const items = useInbox(now)
  const mail = useStore((s) => s.mail)
  const opened = useStore((s) => s.mailOpen?.mail.id)
  const list = arrangeInbox(items, mail, now)
  const [everythingOpen, setEverythingOpen] = useState(false)
  const { openMail, openWaiting } = useStore.getState()
  return (
    <InboxRows
      list={list}
      cursor={opened ? rowOfMail(list, opened) : -1}
      show={({ mail: m, about }) => (about ? openWaiting(about.id) : void openMail(m))}
      openSession={openWaiting}
      everythingOpen={everythingOpen}
      onToggleEverything={() => setEverythingOpen(!everythingOpen)}
    />
  )
}

function MailPane() {
  const opened = useStore((s) => s.mailOpen)
  return <InboxPane shows={paneShows(opened, undefined)} onOpenSession={(id) => useStore.getState().openWaiting(id)} />
}

const DRAWS: Record<PlacedPart, ComponentType<Given>> = {
  'side-bar': Sidebar,
  'top-bar': TopBar,
  'search-box': () => <SearchBox />,
  'assistant-button': AssistantButton,
  'grid-button': GridButton,
  'report-button': ReportButton,
  'add-project': AddProject,
  'project-list': ProjectList,
  'session-list': SessionList,
  'session-count': SessionCount,
  'inbox-button': InboxButton,
  'clock-button': () => <Clock />,
  'inbox-list': InboxList,
  'mail-pane': MailPane,
  'chat-pane': ChatPane,
  'chat-input': ChatInput,
  'waiting-cards': WaitingCards,
}

const Drawn = memo(function Drawn({ place: { part, facts, host, box } }: { place: Place }) {
  const Part = DRAWS[part]
  return createPortal(<Part facts={facts} host={host} />, box)
})

export function Placed() {
  const places = usePlaces((s) => s.places)
  useEffect(() => {
    document.addEventListener('click', hearPresses, true)
    return () => document.removeEventListener('click', hearPresses, true)
  }, [])
  return places.map((place) => <Drawn key={place.key} place={place} />)
}
