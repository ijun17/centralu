import { useMemo } from 'react'
import { chainRoot } from '@cc/protocol/client'
import { Button } from '../../components/Button.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { INBOX_HOLDS } from '../../store/names.js'
import { useStore } from '../../store/store.js'
import { FoldedGroup } from './FoldedGroup.jsx'
import { InboxGroup } from './InboxGroup.jsx'
import { answersRow, mailChains, type InboxRow } from './inboxList.js'
import { MailRow, WaitingMailRow } from './MailRows.jsx'
import { useLeavingCards } from './useLeavingCards.js'

const GROUPS = [
  { title: 'Needs your answer', answers: true, testId: 'inbox-to-answer' },
  { title: 'To check', answers: false, testId: 'inbox-to-check' },
] as const

export function InboxRows({
  list,
  cursor,
  settled,
  show,
  openSession,
  everythingOpen,
  onToggleEverything,
}: {
  list: readonly InboxRow[]
  cursor: number
  settled: boolean
  show: (row: InboxRow, place: number) => void
  openSession: (id: string) => void
  everythingOpen: boolean
  onToggleEverything: () => void
}) {
  const mail = useStore((s) => s.mail)
  const loadOlderMail = useStore((s) => s.loadOlderMail)
  const shownRows = useLeavingCards(list)
  const feed = mail?.feed ?? []
  const waiting = mail?.waiting
  const chains = useMemo(() => mailChains(feed, waiting), [feed, waiting])
  const nothingWaiting = list.length === 0
  if (nothingWaiting && feed.length === 0) return <Nothing />
  return (
    <div className="flex min-h-0 flex-col overflow-y-auto" data-testid="inbox-list">
      {nothingWaiting && <Nothing />}
      {GROUPS.map(({ title, answers, testId }) => {
        const rows = shownRows.filter(({ row }) => answersRow(row) === answers)
        return (
          <InboxGroup key={testId} title={title} testId={testId} count={list.filter((row) => answersRow(row) === answers).length} shown={rows.length > 0}>
            {rows.map(({ row, place }) => (
              <WaitingMailRow
                key={row.mail.id}
                row={row}
                active={place === cursor}
                leaving={place === null}
                settled={settled}
                onShow={() => place !== null && show(row, place)}
                onOpen={() => openSession(row.mail.id)}
              />
            ))}
          </InboxGroup>
        )
      })}
      {feed.length > 0 && (
        <FoldedGroup label="All mail" count={chains.length} unread={chains.filter((c) => c.unread).length} open={everythingOpen} onToggle={onToggleEverything} testId="inbox-everything">
          {chains.map((c) => (
            <MailRow key={chainRoot(c.latest)} chain={c} />
          ))}
          {mail?.older && (
            <li className="text-center">
              <Button size="sm" variant="quiet" onClick={() => void loadOlderMail()} data-testid="mail-earlier">
                Earlier messages
              </Button>
            </li>
          )}
        </FoldedGroup>
      )}
    </div>
  )
}

function Nothing() {
  return <EmptyState form="pane" className="px-4 py-10" testId="inbox-empty" title="Nothing waiting" hint={`${INBOX_HOLDS} show up here`} />
}
