import { entry } from '../../../../apps/web/src/design/entry.js'
import { MenuDivider, MenuItem } from './Menu.js'
import { PopoverSurface } from './Popover.js'

const press = () => {}

export default entry({
  name: 'Menu',
  also: ['MenuItem', 'MenuDivider', 'RowMenu'],
  file: 'packages/ui/src/components/Menu.tsx',
  rows: { prop: 'danger', values: [false, true], default: false },
  states: ['disabled', 'pending'],
  render: ({ row, state }) => (
    <PopoverSurface role="menu" className="w-48">
      <MenuItem label="Rename" onClick={press} testId="gallery-menu-rename" />
      <MenuDivider />
      <MenuItem
        label="Delete…"
        danger={row}
        disabled={state === 'disabled'}
        pending={state === 'pending'}
        title={state === 'disabled' ? 'Says why it cannot be pressed' : undefined}
        onClick={press}
        testId="gallery-menu-delete"
      />
    </PopoverSurface>
  ),
  props: [
    { name: 'open, anchor, trigger, onClose, side, align', meaning: 'As a Popover’s: Menu is a Popover with the menu role' },
    { name: 'className', meaning: 'Its width: `w-48` for a row’s menu, wider for one that reads out a state' },
    { name: 'RowMenu', meaning: 'The menu of a row or a header (`RowMenu.tsx`): lined up at its right end, opened by its button or by a right-click' },
    { name: 'MenuItem trailing', meaning: 'A mark at the item’s right end, a machine’s link state' },
    { name: 'MenuItem title', meaning: 'With `disabled`, why it cannot be pressed' },
    { name: 'MenuItem describedBy', meaning: 'The id of text read with the item: why the last attempt failed' },
  ],
  rules: ['design-system.md §11', 'design-system.md §9'],
  do: [
    {
      draw: () => (
        <PopoverSurface role="menu" className="w-48">
          <MenuItem label="Open" onClick={press} testId="gallery-menu-do-open" />
          <MenuItem label="Rename" onClick={press} testId="gallery-menu-do-rename" />
          <MenuDivider />
          <MenuItem label="Delete…" danger onClick={press} testId="gallery-menu-do-delete" />
        </PopoverSurface>
      ),
      why: 'The dangerous item below a MenuDivider, apart from the everyday ones (design-system.md §11)',
    },
  ],
  dont: [
    {
      draw: () => (
        <PopoverSurface role="menu" className="w-48">
          <MenuItem label="Open" onClick={press} testId="gallery-menu-dont-open" />
          <MenuItem label="Delete…" danger onClick={press} testId="gallery-menu-dont-delete" />
          <MenuItem label="Rename" onClick={press} testId="gallery-menu-dont-rename" />
        </PopoverSurface>
      ),
      why: 'A dangerous item among the everyday ones: a slip on its neighbour lands on it (design-system.md §11)',
    },
  ],
  guard: 'guard/hand-made-looks (menu)',
})
