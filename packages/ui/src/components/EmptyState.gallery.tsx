import { entry } from '../../../../apps/web/src/design/entry.js'
import { Button } from './Button.js'
import { EMPTY_FORMS, EmptyState } from './EmptyState.js'

const press = () => {}

export default entry({
  name: 'EmptyState',
  file: 'packages/ui/src/components/EmptyState.tsx',
  rows: { prop: 'form', values: EMPTY_FORMS, default: 'line' },
  render: ({ row }) =>
    row === 'pane' ? (
      <EmptyState form="pane" className="h-40 w-96" title="No saved views yet" hint="Save one from a view’s menu to find it here" />
    ) : (
      <EmptyState className="w-72 px-3 py-2">No commits yet</EmptyState>
    ),
  props: [
    { name: 'title, hint', meaning: 'A pane’s words: that there is none, then how to get some' },
    { name: 'children', meaning: 'A line’s words; under a pane, the action that fills it' },
    { name: 'size', values: ['xs', 'sm'], meaning: 'A line’s, as the rows of its list: `xs` for what a machine wrote, `sm` for a list of controls' },
    { name: 'as', values: ['p', 'li', 'div'], meaning: 'A line’s element: `li` inside a list' },
    { name: 'className', meaning: 'Where it sits: its padding, and a pane’s height' },
  ],
  rules: ['design-system.md §11', 'design-system.md §4'],
  do: [
    {
      draw: () => (
        <EmptyState form="pane" className="h-40 w-96 gap-2" title="Nothing pinned to this board" hint="Pin a view to keep it one click away">
          <Button onClick={press}>New view</Button>
        </EmptyState>
      ),
      why: 'The action that fills it right under the words (design-system.md §11)',
    },
  ],
  dont: [
    {
      draw: () => <EmptyState className="w-72 px-3 py-2">Empty</EmptyState>,
      why: '"Empty" says less than its neighbours: say what is missing, and how to get some (design-system.md §11)',
    },
  ],
})
