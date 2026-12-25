import { memo, useMemo, type ReactNode } from 'react'
import type { LayoutCondition, LayoutElement, LayoutNode, LayoutTextPart } from '@cc/protocol/sidebar-layout'
import { useStore } from '../../../store/store.js'
import { Fold } from '../../../components/Fold.jsx'
import { AssistantButton } from '../AssistantButton.jsx'
import { GridButton } from '../GridButton.jsx'
import { ReportButton } from '../ReportButton.jsx'
import { SearchField } from '../../palette/SearchField.jsx'
import { useDropLine, dropLine } from '../dragDrop.js'
import { PendingSessionRow } from '../rows/PendingSessionRow.jsx'
import { AddProjectButton } from '../AddProjectButton.jsx'
import { drawTag, factAttributes, type TagProps } from './drawTag.js'
import { DrawnRow } from './DrawnRow.jsx'
import { DrawnScroll } from './DrawnScroll.jsx'
import { NoProjects } from '../NoProjects.jsx'
import { NONE, useListed, useLists } from './lists.js'
import { PlaceContext, useFlag, useMiniapp, useNameOf, usePlace, useProject, useProposedHere, useSession, type DrawnThing, type Place } from './things.jsx'
import { Actions, Arrow, Badges, Counts, Mark, Name } from './RowParts.jsx'

export const DrawnNodes = memo(function DrawnNodes({ nodes }: { nodes: readonly LayoutNode[] }) {
  return nodes.map((node, i) => {
    if (node.kind === 'text') return <DrawnText key={i} parts={node.parts} />
    if (node.name === 'project' || node.name === 'session' || node.name === 'miniapp') return <ThingList key={i} node={node} />
    return node.when ? (
      <When key={i} condition={node.when} of={node.name}>
        <DrawnElement node={node} />
      </When>
    ) : (
      <DrawnElement key={i} node={node} />
    )
  })
})

function DrawnText({ parts }: { parts: readonly LayoutTextPart[] }) {
  return parts.map((part, i) => (typeof part === 'string' ? part : 'name' in part ? <NameOf key={i} of={part.name} /> : <CountOf key={i} list={part.count} />))
}
const NameOf = ({ of }: { of: Parameters<typeof useNameOf>[0] }) => useNameOf(of)
const CountOf = ({ list }: { list: Parameters<typeof useListed>[0] }) => useListed(list, usePlace()).length

function When({ condition, of, children }: { condition: LayoutCondition; of: LayoutElement['name']; children: ReactNode }) {
  const anyway = useProposedHere() && of === 'actions'
  return 'list' in condition ? (
    <WhenListed list={condition.list} anyway={anyway}>{children}</WhenListed>
  ) : (
    <WhenFlag {...condition} anyway={anyway}>{children}</WhenFlag>
  )
}
type Shown = { anyway: boolean; children: ReactNode }
const WhenListed = ({ list, anyway, children }: Shown & { list: Parameters<typeof useListed>[0] }) => (useListed(list, usePlace()).length > 0 || anyway ? children : null)
const WhenFlag = ({ flag, of, anyway, children }: Shown & { flag: Parameters<typeof useFlag>[0]; of: Parameters<typeof useFlag>[1] }) => (useFlag(flag, of) || anyway ? children : null)

const hasText = (node: LayoutElement): string | undefined => (node.inside.some((inside) => inside.kind === 'text') ? '' : undefined)

function DrawnElement({ node }: { node: LayoutElement }) {
  const inside = <DrawnNodes nodes={node.inside} />
  switch (node.name) {
    case 'scroll':
      return <DrawnScroll node={node}>{inside}</DrawnScroll>
    case 'row':
      return <DrawnRow node={node}>{inside}</DrawnRow>
    case 'fold':
      return <DrawnFold node={node} />
    case 'children':
      return <Children node={node} />
    case 'name':
      return <Name node={node} />
    case 'mark':
      return <Mark node={node} />
    case 'arrow':
      return <Arrow node={node} />
    case 'badges':
      return <Badges node={node} />
    case 'counts':
      return <Counts node={node} />
    case 'actions':
      return <Actions node={node} />
    case 'search':
      return drawTag(node, {}, <SearchField />)
    case 'assistant':
      return drawTag(node, {}, <AssistantButton />)
    case 'grid':
      return drawTag(node, {}, <GridButton />)
    case 'report':
      return drawTag(node, {}, <ReportButton />)
    case 'add-project':
      return drawTag(node, {}, <AddProjectButton />)
    default:
      return drawTag(node, { 'data-sl-text': hasText(node) }, inside)
  }
}

function Children({ node }: { node: LayoutElement }) {
  return drawTag(node, {}, usePlace().children)
}

function DrawnFold({ node }: { node: LayoutElement }) {
  const { thing } = usePlace()
  const ready = useStore((s) => s.workspaceReady)
  return drawTag(
    node,
    {},
    <Fold open={!thing?.folded} quick instant={!ready}>
      <DrawnNodes nodes={node.inside} />
    </Fold>,
  )
}

function ThingList({ node }: { node: LayoutElement }) {
  const place = usePlace()
  const ids = useListed(node.list ?? 'projects', place)
  const movesIn = node.list === 'project.sessions' ? place.projectId : null
  return (
    <>
      <ListOf>
        {ids.map((id) =>
        node.name === 'project' ? (
          <ProjectHere key={id} id={id} node={node} />
        ) : node.name === 'miniapp' ? (
          <MiniappHere key={id} id={id} node={node} />
        ) : (
          <SessionHere key={id} id={id} node={node} level={node.list === 'miniapp.sessions' ? 2 : 1} movesIn={movesIn} projectId={place.projectId} appKey={place.appKey} />
        ),
        )}
      </ListOf>
      {node.list === 'projects' && ids.length === 0 && <NoProjects />}
      {movesIn && <StartingHere projectId={movesIn} />}
    </>
  )
}

const ListOf = ({ children }: { children: ReactNode[] }) => children.length > 0 && <div role="list" className="contents">{children}</div>

export function StartingHere({ projectId }: { projectId: string }) {
  const sessions = useLists((l) => l.ofProject.get(projectId))
  return <PendingSessionRow projectId={projectId} sessions={sessions ?? []} />
}

function Here({ place, node, props }: { place: Place & { thing: DrawnThing }; node: LayoutElement; props?: TagProps }) {
  const drawn = drawTag(node, { ...factAttributes(place.thing), ...props, role: 'listitem' }, <DrawnNodes nodes={node.inside} />)
  return <PlaceContext value={place}>{node.when ? <When condition={node.when} of={node.name}>{drawn}</When> : drawn}</PlaceContext>
}

const ProjectHere = memo(function ProjectHere({ id, node }: { id: string; node: LayoutElement }) {
  const thing = useProject(id)
  const place = useMemo(() => thing && { projectId: id, appKey: null, thing, children: null }, [id, thing])
  const drop = useDropLine(thing?.drop?.mime ?? null, (dragged, before) => thing?.drop?.take(dragged, before))
  return place && <Here place={place} node={node} props={{ ...drop.handlers, className: dropLine(drop.edge) }} />
})

const MiniappHere = memo(function MiniappHere({ id, node }: { id: string; node: LayoutElement }) {
  const thing = useMiniapp(id)
  const projectId = thing?.app.projectId ?? null
  const place = useMemo(() => thing && { projectId, appKey: id, thing, children: null }, [projectId, id, thing])
  return place && <Here place={place} node={node} />
})

type Branch = { node: LayoutElement; level: number; movesIn: string | null; projectId: string | null; appKey: string | null }

const SessionHere = memo(function SessionHere({ id, node, level, movesIn, projectId, appKey }: { id: string } & Branch) {
  const thing = useSession(id, level, movesIn)
  const block = useLists((l) => projectId ?? l.projectOf.get(id) ?? null)
  const started = useMemo(() => <Started id={id} node={node} level={level + 1} movesIn={movesIn} projectId={block} appKey={appKey} />, [id, node, level, movesIn, block, appKey])
  const place = useMemo(() => thing && { projectId: block, appKey, thing, children: started }, [block, appKey, thing, started])
  return place && <Here place={place} node={node} />
})

function Started({ id, ...rest }: { id: string } & Branch) {
  const started = useLists((l) => l.children.get(id) ?? NONE)
  return <ListOf>{started.map((child) => <SessionHere key={child} id={child} {...rest} />)}</ListOf>
}
