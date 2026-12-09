import type { ReactNode } from 'react'

/**
 * A gallery entry: one shared component drawn as the matrix of its variants and states, with its props, examples to
 * follow and to avoid, and the rules it is drawn by. Written beside the component as `<Name>.gallery.tsx` and listed in
 * entries.ts; the gallery page and docs/design-system/catalog.md are both drawn from it.
 */

/** A prop the matrix runs along: its values are an array the component exports, so a new variant shows by itself */
export type Axis<V> = { prop: string; values: readonly V[]; default?: NoInfer<V> }

/** One example, drawn with the real component, and its one-line reason: a rule already written, with where it is */
export type Example = { draw: () => ReactNode; why: string }

export type EntryOf<R, C, S extends string> = {
  /** The export it shows, and those drawn with it (TextField with TextInput) */
  name: string
  also?: readonly string[]
  /** The component's file, from the repository root */
  file: string
  rows: Axis<R>
  columns?: Axis<C>
  /** States the props set; hover and focus are the pointer's and the keyboard's, live on the page */
  states?: readonly S[]
  /** One cell; an axis left undefined is the prop left out, so the declared default can be checked against it */
  render: (cell: { row?: NoInfer<R>; column?: NoInfer<C>; state?: NoInfer<S> }) => ReactNode
  /** The props the axes do not cover, each with what it is for (and its values, where the component exports them) */
  props?: readonly PropLine[]
  /** Sections the entry is drawn by, as `design-system.md §11`; the page shows each whole */
  rules: readonly string[]
  do: readonly Example[]
  dont: readonly Example[]
  /** The lint rule that catches a copy of this look */
  guard?: string
}

export type PropLine = { name: string; values?: readonly string[]; meaning: string }

type AxisInfo = { prop: string; values: readonly string[]; default: string | null }

/** An entry with its types put away, so entries of different components sit in one list */
export type Entry = {
  name: string
  also: readonly string[]
  file: string
  rows: AxisInfo
  columns: AxisInfo | null
  states: readonly string[]
  /** By index into the axes and states; an index left out is the prop left out */
  draw: (at: { row?: number; column?: number; state?: number }) => ReactNode
  props: readonly PropLine[]
  rules: readonly string[]
  do: readonly Example[]
  dont: readonly Example[]
  guard: string | null
}

const info = <V,>(axis: Axis<V>): AxisInfo => ({
  prop: axis.prop,
  values: axis.values.map(String),
  default: axis.default === undefined ? null : String(axis.default),
})

export function entry<R, C = never, S extends string = never>(e: EntryOf<R, C, S>): Entry {
  const states = e.states ?? []
  return {
    name: e.name,
    also: e.also ?? [],
    file: e.file,
    rows: info(e.rows),
    columns: e.columns ? info(e.columns) : null,
    states,
    draw: ({ row, column, state }) =>
      e.render({
        row: row === undefined ? undefined : e.rows.values[row],
        column: column === undefined ? undefined : e.columns?.values[column],
        state: state === undefined ? undefined : states[state],
      }),
    props: e.props ?? [],
    rules: e.rules,
    do: e.do,
    dont: e.dont,
    guard: e.guard ?? null,
  }
}

/** A `design-system.md §n` section of `doc`: from its `## n.` heading to the next `## ` */
export function section(doc: string, ref: string): string {
  const n = /§(\d+)/.exec(ref)?.[1]
  const start = n === undefined ? -1 : doc.search(new RegExp(`^## ${n}\\. `, 'm'))
  if (start < 0) return ''
  const next = doc.slice(start + 3).search(/^## /m)
  return doc.slice(start, next < 0 ? undefined : start + 3 + next).trim()
}

/** What §11's table says about a component: its "Need" (when to use it) and its "Use" cell, from the row that starts with it */
export function useOf(doc: string, name: string): { need: string; use: string } | null {
  for (const line of section(doc, '§11').split('\n')) {
    const cells = line.split(' | ')
    if (cells.length !== 2) continue
    const [need = '', use = ''] = cells
    if (use.startsWith(`\`${name}\``)) return { need: need.replace(/^\|\s*/, ''), use: use.replace(/\s*\|$/, '') }
  }
  return null
}
