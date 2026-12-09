import { entry } from '../../../../apps/web/src/design/entry.js'
import { Badge, BADGE_TONES } from './Badge.js'

export default entry({
  name: 'Badge',
  file: 'packages/ui/src/components/Badge.tsx',
  rows: { prop: 'tone', values: BADGE_TONES, default: 'faint' },
  columns: { prop: 'readout', values: [false, true], default: false },
  render: ({ row, column }) => (
    <Badge tone={row} readout={column}>
      Runs 12
    </Badge>
  ),
  props: [
    { name: 'as', meaning: 'Keeps the document’s element: a heading where the label heads a section' },
    { name: 'className', meaning: 'Placement only, as with Button' },
  ],
  rules: ['design-system.md §11', 'design-system.md §4'],
  do: [
    {
      draw: () => (
        <Badge as="h3" readout>
          Models
        </Badge>
      ),
      why: '`readout` among values and counts, in the figures’ font (design-system.md §11)',
    },
  ],
  dont: [
    { draw: () => <span className="text-2xs uppercase text-ink-faint">Models</span>, why: 'A small uppercase label drawn by hand (design-system.md §11)' },
  ],
  guard: 'guard/hand-made-looks (badge)',
})
