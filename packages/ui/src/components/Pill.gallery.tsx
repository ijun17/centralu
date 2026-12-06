import { entry } from '../../../../apps/web/src/design/entry.js'
import { Pill, PILL_EDGES, PILL_SIZES, PILL_TONES } from './Pill.js'

const press = () => {}

export default entry({
  name: 'Pill',
  file: 'packages/ui/src/components/Pill.tsx',
  rows: { prop: 'edge', values: PILL_EDGES, default: 'quiet' },
  columns: { prop: 'size', values: PILL_SIZES, default: 'bar' },
  states: ['pressable'],
  render: ({ row, column, state }) => (
    <Pill edge={row} size={column} onClick={state === 'pressable' ? press : undefined}>
      Update
    </Pill>
  ),
  props: [
    {
      name: 'tone',
      values: PILL_TONES,
      meaning: 'Overrides the edge’s own ink when the content should speak louder: `signal` keeps a waiting count’s glow, `bright` is the same white without',
    },
    { name: 'onClick', meaning: 'With it the capsule is a `<button>` and lights under the pointer; without it, a `<span>`' },
    { name: 'className', meaning: 'Placement only, as with Button' },
  ],
  rules: ['design-system.md §6', 'design-system.md §1', 'design-system.md §11'],
  do: [
    { draw: () => <Pill edge="solid">1</Pill>, why: 'A solid white edge: an approval or a question waits on the person (design-system.md §1)' },
    { draw: () => <Pill edge="dashed">Update failed</Pill>, why: 'A dashed white edge: an error to look at, which outranks a wait (design-system.md §1)' },
  ],
  dont: [
    { draw: () => <Pill edge="solid">Updating…</Pill>, why: 'A white edge on what waits on nobody: white is only for what waits on the person (design-system.md §1)' },
    {
      draw: () => <span className="rounded-full border border-line px-2.5 text-xs text-ink-muted">Update</span>,
      why: 'A capsule drawn by hand: its padding, hover and fill drift from the others (design-system.md §11)',
    },
  ],
  guard: 'guard/hand-made-looks (capsule)',
})
