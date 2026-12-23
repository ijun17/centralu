import { entry } from '../../../../apps/web/src/design/entry.js'
import { Disclosure } from './Disclosure.js'

const toggle = () => {}

export default entry({
  name: 'Disclosure',
  file: 'packages/ui/src/components/Disclosure.tsx',
  rows: { prop: 'open', values: [false, true] },
  render: ({ row = false }) => (
    <Disclosure open={row} onToggle={toggle} data-testid="gallery-disclosure">
      12 steps
    </Disclosure>
  ),
  props: [{ name: 'open', meaning: 'The chevron turns, and `aria-expanded` says it; what it opens is a `Fold` under it' }],
  rules: ['design-system.md §11', 'design-system.md §9'],
  do: [
    {
      draw: () => (
        <Disclosure open={false} onToggle={toggle} data-testid="gallery-disclosure-words">
          Show the original notice
        </Disclosure>
      ),
      why: 'The words say what is folded, not only "More" (design-system.md §11)',
    },
  ],
  dont: [
    {
      draw: () => <button className="text-xs text-ink-faint">▸ 12 steps</button>,
      why: 'A fold drawn by hand: no `aria-expanded`, and a chevron that does not turn (design-system.md §11)',
    },
  ],
  guard: 'guard/hand-made-looks (button)',
})
