import type { ReactNode } from 'react'
import designSystem from '../../../../docs/design-system.md?raw'
import { section, useOf, type Entry, type Example } from './entry.js'

/** An entry's anchor on the page */
export const entryId = (entry: Entry) => `entry-${entry.name.toLowerCase()}`

const th = 'px-3 py-1 text-left text-xs font-medium text-ink-faint'
const td = 'px-3 py-2 align-middle'

function Table({ head, rows }: { head: readonly ReactNode[]; rows: readonly (readonly ReactNode[])[] }) {
  return (
    <table className="mb-5 text-sm">
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={i} className={th}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((cells, r) => (
          <tr key={r} className="border-t border-line">
            {cells.map((cell, c) => (
              <td key={c} className={td}>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Examples({ title, examples }: { title: string; examples: readonly Example[] }) {
  return (
    <div className="min-w-0 flex-1">
      <h3 className="pb-2 text-sm font-semibold">{title}</h3>
      <ul>
        {examples.map((e) => (
          <li key={e.why} className="border-t border-line py-3">
            <div className="flex pb-2">{e.draw()}</div>
            <p className="text-xs text-ink-muted">{e.why}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}

const label = (h: string) => <span className="readout text-ink-muted">{h}</span>

/**
 * One entry: what it is for (design-system.md §11's own words), the matrix of its two axes, its states down the first
 * axis, its props, examples to follow and to avoid, and the sections it is drawn by, read whole from the document
 */
export function EntryView({ entry }: { entry: Entry }) {
  const use = useOf(designSystem, entry.name)
  const { rows, columns, states } = entry
  const axisProps = [rows, ...(columns ? [columns] : [])]
  return (
    <>
      <p className="readout pb-1 text-xs text-ink-faint">{entry.file}</p>
      {use && (
        <p className="pb-4 text-md">
          {use.need}. <span className="text-ink-muted">{use.use}</span>
        </p>
      )}
      <Table
        head={[label(rows.prop), ...(columns ? columns.values.map((v) => label(`${columns.prop}=${v}`)) : [''])]}
        rows={rows.values.map((value, r) => [label(value), ...(columns ? columns.values.map((_, c) => entry.draw({ row: r, column: c })) : [entry.draw({ row: r })])])}
      />
      {states.length > 0 && (
        <Table head={[label(rows.prop), label('rest'), ...states.map(label)]} rows={rows.values.map((value, r) => [label(value), entry.draw({ row: r }), ...states.map((_, s) => entry.draw({ row: r, state: s }))])} />
      )}
      <Table
        head={['Prop', 'Values', 'Default', 'What it is for']}
        rows={[
          ...axisProps.map((a) => [label(a.prop), a.values.join(', '), a.default ?? '', '']),
          ...entry.props.map((p) => [label(p.name), p.values?.join(', ') ?? '', '', p.meaning]),
        ]}
      />
      <div className="flex gap-8 pb-5">
        <Examples title="Do" examples={entry.do} />
        <Examples title="Don’t" examples={entry.dont} />
      </div>
      {entry.guard && <p className="pb-3 text-xs text-ink-muted">A copy of this look fails {entry.guard}.</p>}
      {entry.rules.map((ref) => (
        <details key={ref} className="border-t border-line py-2">
          <summary className="cursor-pointer text-xs text-ink-muted">{ref}</summary>
          <pre className="max-h-96 overflow-y-auto whitespace-pre-wrap pt-2 font-mono text-xs text-ink-muted">{section(designSystem, ref)}</pre>
        </details>
      ))}
    </>
  )
}
