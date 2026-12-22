import { entry } from '../../../../apps/web/src/design/entry.js'
import { OptionRow } from './OptionRow.js'

const pick = () => {}

export default entry({
  name: 'OptionRow',
  file: 'packages/ui/src/components/OptionRow.tsx',
  rows: { prop: 'selected', values: [false, true] },
  columns: { prop: 'active', values: [false, true], default: false },
  states: ['disabled'],
  render: ({ row, column, state }) => (
    <div className="w-64">
      <OptionRow selected={row} active={column} disabled={state === 'disabled'} onClick={pick} data-testid="gallery-option-row">
        <span className="truncate">Fix the login redirect</span>
      </OptionRow>
    </div>
  ),
  props: [
    { name: 'selected', meaning: 'The picked one: it stays filled, and says so as `aria-pressed`' },
    { name: 'active', meaning: 'The row the keys are on, while the keyboard stays in a field' },
    { name: 'role', values: ['option'], meaning: 'In a listbox under a field (the command palette, suggestions): out of the Tab order' },
    { name: 'hint', meaning: 'A fainter second line' },
    { name: 'onClick', meaning: 'Left out, the row is a line to read: nothing to press' },
  ],
  rules: ['design-system.md §11', 'design-system.md §10'],
  do: [
    {
      draw: () => (
        <div className="w-64">
          <OptionRow hint="2 days ago" onClick={pick} data-testid="gallery-option-hint">
            <span className="truncate">Fix the login redirect</span>
          </OptionRow>
        </div>
      ),
      why: 'When it was, or where it is, stands under the name (design-system.md §11)',
    },
  ],
  dont: [
    {
      draw: () => <button className="w-64 px-2 py-1 text-left text-sm text-ink-muted">Fix the login redirect</button>,
      why: 'A row drawn by hand: its fills for the pointer, the keys and the pick drift apart (design-system.md §11)',
    },
  ],
  guard: 'guard/hand-made-looks (button)',
})
