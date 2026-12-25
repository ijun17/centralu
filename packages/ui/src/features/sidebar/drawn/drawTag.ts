import { createElement, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { layoutClass, layoutFact, layoutTag, type LayoutElement } from '@cc/protocol/sidebar-layout'
import { layoutFactsOf, type DrawnThing } from './things.jsx'

export type TagProps = HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> } & { [data: `data-${string}`]: string | undefined }

export function drawTag(node: Pick<LayoutElement, 'name' | 'classes' | 'holdsList'>, props: TagProps, ...inside: ReactNode[]): ReactNode {
  const className = [...node.classes.map(layoutClass), props.className].filter(Boolean).join(' ')
  return createElement(layoutTag(node.name), { 'data-sl-holds-list': node.holdsList ? '' : undefined, ...props, className }, ...inside)
}

export function factAttributes(thing: DrawnThing): TagProps {
  return Object.fromEntries(Object.entries(layoutFactsOf(thing)).map(([fact, value]) => [layoutFact(fact), value]))
}
