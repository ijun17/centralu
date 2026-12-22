import { entry } from '../../../../apps/web/src/design/entry.js'
import { CheckRow } from './CheckRow.js'

const change = () => {}

export default entry({
  name: 'CheckRow',
  file: 'packages/ui/src/components/CheckRow.tsx',
  rows: { prop: 'checked', values: [false, true] },
  columns: { prop: 'danger', values: [false, true], default: false },
  states: ['disabled'],
  render: ({ row = false, column, state }) => (
    <CheckRow checked={row} danger={column} disabled={state === 'disabled'} onChange={change} testId="gallery-check-row">
      Delete the worktree too
    </CheckRow>
  ),
  props: [
    { name: 'danger', meaning: 'Ticking it destroys something: red only while it is ticked' },
    { name: 'hint', meaning: 'A fainter line under the words: the path it is about, or what follows from it' },
  ],
  rules: ['design-system.md §11'],
  do: [
    {
      draw: () => (
        <CheckRow checked={false} onChange={change} hint="~/worktrees/fix-login" testId="gallery-check-hint">
          Delete the worktree too
        </CheckRow>
      ),
      why: 'What the choice is about stands under its words (design-system.md §11)',
    },
  ],
  dont: [
    {
      draw: () => <p className="text-xs text-danger">☐ Delete the worktree too</p>,
      why: 'Red before it is ticked: nothing is at risk yet (design-system.md §11)',
    },
  ],
  guard: 'guard/hand-made-looks (input)',
})
