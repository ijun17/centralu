import { entry } from '../../../../apps/web/src/design/entry.js'
import { Surface } from './Surface.js'

export default entry({
  name: 'Surface',
  file: 'packages/ui/src/components/Surface.tsx',
  rows: { prop: 'as', values: ['div', 'button'], default: 'div' },
  render: ({ row }) =>
    row === 'button' ? (
      <Surface as="button" className="block w-72 px-4 py-3 text-left text-md text-ink transition-colors hover:border-line-strong">
        What is waiting on me?
      </Surface>
    ) : (
      <Surface className="w-72 px-4 py-3.5 text-sm text-ink-muted">A card that rests on the floor</Surface>
    ),
  props: [
    { name: 'as', meaning: 'The element: a form, a list item, a span inside text, a button for a card pressed whole' },
    { name: 'dim', meaning: 'Not available now: the floor shows through, as a tool card does until its tool is ready' },
    { name: 'className', meaning: 'Where it sits and what it holds: its padding, its width, a shadow when it hangs over the screen' },
  ],
  rules: ['design-system.md §11', 'design-system.md §1'],
  do: [
    {
      draw: () => (
        <Surface as="ul" className="w-72 divide-y divide-line text-sm text-ink">
          <li className="px-4 py-3">Allow always</li>
          <li className="px-4 py-3">Ask each time</li>
        </Surface>
      ),
      why: 'One card for a list, its rows split by hairlines, as a settings card is (design-system.md §11)',
    },
  ],
  dont: [
    {
      draw: () => (
        <Surface className="w-72 p-3">
          <Surface className="px-3 py-2 text-sm text-ink-muted">A card inside a card</Surface>
        </Surface>
      ),
      why: 'A card inside a card reads as a box in a box (design-system.md §7)',
    },
  ],
  guard: 'guard/hand-made-looks (surface)',
})
