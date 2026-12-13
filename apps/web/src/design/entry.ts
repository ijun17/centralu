import type { ReactNode } from 'react'

export type Axis<V> = { prop: string; values: readonly V[]; default?: NoInfer<V> }

export type Example = { draw: () => ReactNode; why: string }

export type EntryOf<R, C, S extends string> = {
  name: string
  also?: readonly string[]
  file: string
  rows: Axis<R>
  columns?: Axis<C>
  states?: readonly S[]
  render: (cell: { row?: NoInfer<R>; column?: NoInfer<C>; state?: NoInfer<S> }) => ReactNode
  props?: readonly PropLine[]
  rules: readonly string[]
  do: readonly Example[]
  dont: readonly Example[]
  guard?: string
}

export type PropLine = { name: string; values?: readonly string[]; meaning: string }

type AxisInfo = { prop: string; values: readonly string[]; default: string | null }

export type Entry = {
  name: string
  also: readonly string[]
  file: string
  rows: AxisInfo
  columns: AxisInfo | null
  states: readonly string[]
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

export function section(doc: string, ref: string): string {
  const n = /§(\d+)/.exec(ref)?.[1]
  const start = n === undefined ? -1 : doc.search(new RegExp(`^## ${n}\\. `, 'm'))
  if (start < 0) return ''
  const next = doc.slice(start + 3).search(/^## /m)
  return doc.slice(start, next < 0 ? undefined : start + 3 + next).trim()
}

export function useOf(doc: string, name: string): { need: string; use: string } | null {
  for (const line of section(doc, '§11').split('\n')) {
    const cells = line.split(' | ')
    if (cells.length !== 2) continue
    const [need = '', use = ''] = cells
    if (use.startsWith(`\`${name}\``)) return { need: need.replace(/^\|\s*/, ''), use: use.replace(/\s*\|$/, '') }
  }
  return null
}
