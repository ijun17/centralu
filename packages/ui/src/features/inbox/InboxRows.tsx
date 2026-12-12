import { useMemo } from 'react'
import { chainRoot } from '@cc/protocol/client'
import { Button } from '../../components/Button.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { projectLabelOf } from '../../store/names.js'
import { useStore } from '../../store/store.js'
import { FoldedGroup } from './FoldedGroup.jsx'
import { InboxGroup } from './InboxGroup.jsx'
import { InboxSessionRow } from './InboxSessionRow.jsx'
import { answersRow, mailChains, type WaitingRow } from './inboxList.js'
import { MailRow, WaitingMailRow } from './MailRows.jsx'
import { useLeavingCards } from './useLeavingCards.js'

/** The list's two groups (owner, 2026-12-07; the words of the Inbox proposal's designs B and C) */
const GROUPS = [
  { title: 'Needs your answer', answers: true, testId: 'inbox-to-answer' },
  { title: 'To check', answers: false, testId: 'inbox-to-check' },
] as const

/**
 * The Inbox's list (design §8): what waits on the person in its two groups, the row the keys are on filled, and every mail by time
 * folded under "All mail". `show` opens a row at its place; `settled` lets a row answer an approval (#543).
 */
export function InboxRows({
  list,
  cursor,
  settled,
  show,
  everythingOpen,
  onToggleEverything,
}: {
  list: readonly WaitingRow[]
  cursor: number
  settled: boolean
  show: (row: WaitingRow, place: number) => void
  /** "All mail" open: held by the Inbox, as a layout switch draws this list again */
  everythingOpen: boolean
  onToggleEverything: () => void
}) {
  const projects = useStore((s) => s.projects)
  const mail = useStore((s) => s.mail)
  const loadOlderMail = useStore((s) => s.loadOlderMail)
  const shownRows = useLeavingCards(list)
  const feed = mail?.feed ?? []
  const waiting = mail?.waiting
  const chains = useMemo(() => mailChains(feed, waiting), [feed, waiting])
  // Nothing to act on: every mail folded under All mail is no reason for the list to look as if something waited
  const nothingWaiting = list.length === 0
  if (nothingWaiting && feed.length === 0) return <Nothing />
  return (
    // However much there is, the list keeps to the panel and scrolls inside it (#1772); the header stays put
    <div className="flex min-h-0 flex-col overflow-y-auto" data-testid="inbox-list">
      {nothingWaiting && <Nothing />}
      {GROUPS.map(({ title, answers, testId }) => {
        const rows = shownRows.filter(({ row }) => answersRow(row) === answers)
        return (
          <InboxGroup key={testId} title={title} testId={testId} count={list.filter((row) => answersRow(row) === answers).length} shown={rows.length > 0}>
            {rows.map(({ row, place }) =>
              row.kind === 'mail' ? (
                <WaitingMailRow key={`m:${row.mail.id}`} mail={row.mail} active={place === cursor} leaving={place === null} onClick={() => place !== null && show(row, place)} />
              ) : (
                <InboxSessionRow
                  key={row.item.id}
                  it={row.item}
                  project={projectLabelOf(projects, row.item.projectId)}
                  active={place === cursor}
                  settled={settled}
                  onOpen={() => place !== null && show(row, place)}
                />
              ),
            )}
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
  return <EmptyState form="pane" className="px-4 py-10" testId="inbox-empty" title="Nothing waiting" hint="Finished agents and mail that needs your reply show up here" />
}
