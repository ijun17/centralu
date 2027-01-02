import { Fragment, memo } from 'react'
import type { SessionSummary } from '@cc/core'
import { childrenGroupKey } from '../../../store/foldGroups.js'
import { useStore } from '../../../store/store.js'
import { useProjectMachine } from '../../../store/selectors.js'
import { MachineBadge, MachineBadgePlaceholder, useBadgePlace } from '../../machines/MachineTag.jsx'
import { DotsIcon } from '../../../components/icons.jsx'
import { IconButton } from '../../../components/IconButton.jsx'
import { Fold } from '../../../components/Fold.jsx'
import { MAX_LEVEL, ENDS_WITH_THE_BUTTON, rowButton, rowMenuSpot, type RowLevel } from '../layout.js'
import { GroupToggle } from './GroupToggle.jsx'
import { SessionBadges } from '../marks/SessionBadges.jsx'
import { foldKeys } from './groupFold.js'
import { sessionFacts } from '../../../page/facts.js'
import { SessionRow } from './SessionRow.jsx'
import { SessionNameInput } from './SessionNameInput.jsx'
import type { RowsUi } from './rowsUi.js'
import { SessionMenu } from '../menus/SessionMenu.jsx'
import { SessionMark } from '../marks/SessionMark.jsx'
import { holdsSession, treeRows, type TreeRow } from '../tree.js'

export const SessionListRow = memo(SessionListRowView, sameRow)

type Props = Parameters<typeof SessionListRowView>[0]

export function SessionListRows({ sessions, ...rowProps }: Omit<Props, 'row' | 'hidesScreen'> & { sessions: SessionSummary[] }) {
  const foldedGroups = useStore((s) => s.prefs.foldedGroups)
  return <SessionBranches rows={treeRows(sessions, (id) => foldedGroups.includes(childrenGroupKey(id)))} {...rowProps} />
}

function SessionBranches({ rows, ...rowProps }: Omit<Props, 'row' | 'hidesScreen'> & { rows: TreeRow[] }) {
  const ready = useStore((s) => s.workspaceReady)
  return (
    <>
      {rows.map((row) => (
        <Fragment key={row.s.id}>
          <SessionListRow row={row} hidesScreen={row.folded && holdsSession(row.below, rowProps.focusedSessionId)} {...rowProps} />
          {row.below.length > 0 && (
            <li>
              <Fold open={!row.folded} quick instant={!ready} testId={`children-of-${row.s.id}`}>
                <ul>
                  <SessionBranches rows={row.below} {...rowProps} />
                </ul>
              </Fold>
            </li>
          )}
        </Fragment>
      ))}
    </>
  )
}

function sameRow(a: Props, b: Props): boolean {
  for (const k in a) if (k !== 'row' && !Object.is(Reflect.get(a, k), Reflect.get(b, k))) return false
  for (const k in b) if (!(k in a)) return false
  const x = a.row
  const y = b.row
  if (x.s !== y.s || x.nested !== y.nested || x.depth !== y.depth || x.parentId !== y.parentId || x.folded !== y.folded) return false
  return x.below.length === y.below.length && x.below.every((child, i) => child.s === y.below[i]?.s)
}

function SessionListRowView({
  row: { s, nested, depth, parentId, below, folded: childrenFolded },
  hidesScreen = false,
  projectId,
  project,
  inApp = false,
  onReorder,
  focusedSessionId,
  renaming,
  setRenaming,
  sessionMenu,
  setSessionMenu,
  setHandingOff,
  setConfirming,
}: {
  row: TreeRow
  hidesScreen?: boolean
  projectId: string
  project: string
  inApp?: boolean
  onReorder: (rowId: string, draggedId: string, before: boolean) => void
  focusedSessionId: string | null
} & RowsUi) {
  const focusSession = useStore((s) => s.focusSession)
  const renameSession = useStore((s) => s.rename)
  const setGroupsFolded = useStore((s) => s.setGroupsFolded)
  const focused = focusedSessionId === s.id
  const groupKey = childrenGroupKey(s.id)
  const blockMachine = useProjectMachine(projectId)
  const elsewhere = s.machine && s.machine !== blockMachine ? s.machine : null
  const badge = useBadgePlace()
  const marked = { s, background: { tasks: s.backgroundTasks, testId: `background-mark-${s.id}` } }
  return (
    <SessionRow
      id={s.id}
      projectId={s.projectId ?? projectId}
      parentId={parentId}
      nested={inApp ? depth + 1 : nested}
      level={Math.min((inApp ? 2 : 1) + depth, MAX_LEVEL) as RowLevel}
      onScreen={focused || hidesScreen || renaming === s.id}
      draggable={renaming !== s.id}
      facts={{ ...sessionFacts(s, project), starred: !!s.starred, folded: childrenFolded }}
      onPress={() => focusSession(s.id)}
      onMenu={(el) => setSessionMenu({ id: s.id, el })}
      onReorder={(draggedId, before) => onReorder(s.id, draggedId, before)}
    >
      {renaming === s.id ? (
        <div className={rowButton}>
          <SessionMark {...marked} />
          <SessionNameInput
            id={s.id}
            initial={s.name}
            onDone={(name) => {
              setRenaming(null)
              if (name && name !== s.name) void renameSession(s.id, name)
            }}
          />
        </div>
      ) : (
        <>
          <button
            onClick={() => focusSession(s.id)}
            onKeyDown={foldKeys(below.length > 0, childrenFolded, (next) => setGroupsFolded([groupKey], next))}
            onDoubleClick={() => setRenaming(s.id)}
            data-testid={`${inApp ? 'app-session-row' : 'session-row'}-${s.id}`}
            aria-current={focused ? 'page' : undefined}
            className={rowButton}
          >
            <SessionMark {...marked} />
            <session-name className="truncate">{s.name}</session-name>
            <session-badges className="flex shrink-0 items-center gap-2 empty:hidden">
              {elsewhere && <MachineBadgePlaceholder ref={badge.ref} machine={elsewhere} />}
              <SessionBadges s={s} />
            </session-badges>
          </button>
          {elsewhere && (
            <span className={ENDS_WITH_THE_BUTTON}>
              <MachineBadge
                machine={elsewhere}
                testId={`session-machine-${s.id}`}
                className={`absolute ${badge.at ? '' : 'invisible'}`}
                style={badge.at ? { left: badge.at.left, top: badge.at.top } : undefined}
              />
            </span>
          )}
          {below.length > 0 && (
            <GroupToggle
              as="session-fold"
              folded={childrenFolded}
              label={`${childrenFolded ? 'Show' : 'Hide'} the ${below.length === 1 ? 'session' : `${below.length} sessions`} ${s.name} started`}
              testId={`children-fold-${s.id}`}
              onToggle={() => setGroupsFolded([groupKey], !childrenFolded)}
            />
          )}
          <IconButton
            label={`Actions for ${s.name}`}
            onClick={(e) => {
              const el = e.currentTarget
              setSessionMenu((cur) => (cur?.id === s.id ? null : { id: s.id, el }))
            }}
            testId={`session-menu-${s.id}`}
            anchor={{ as: 'session-actions', className: rowMenuSpot(sessionMenu?.id === s.id), 'data-testid': `session-actions-${s.id}` }}
          >
            <DotsIcon size={14} />
          </IconButton>
          <SessionMenu
            open={sessionMenu?.id === s.id}
            session={s}
            anchorEl={sessionMenu?.id === s.id ? sessionMenu.el : null}
            onClose={() => setSessionMenu(null)}
            onRename={() => setRenaming(s.id)}
            onStar={() => void useStore.getState().setStarred(s.id, !s.starred)}
            onHandoff={() => setHandingOff(s.id)}
            onDelete={() => setConfirming(s.id)}
          />
        </>
      )}
    </SessionRow>
  )
}
