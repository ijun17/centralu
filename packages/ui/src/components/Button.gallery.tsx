import { entry } from '../../../../apps/web/src/design/entry.js'
import { Button, BUTTON_SHAPES, BUTTON_SIZES, BUTTON_VARIANTS } from './Button.js'
import { Kbd } from './primitives.js'

export default entry({
  name: 'Button',
  file: 'packages/ui/src/components/Button.tsx',
  rows: { prop: 'variant', values: BUTTON_VARIANTS, default: 'secondary' },
  columns: { prop: 'size', values: BUTTON_SIZES, default: 'md' },
  states: ['disabled', 'busy', 'pill'],
  render: ({ row, column, state }) => (
    <Button variant={row} size={column} shape={state === 'pill' ? 'pill' : undefined} disabled={state === 'disabled'} busy={state === 'busy'} busyText="Continuing…">
      Continue
    </Button>
  ),
  props: [
    { name: 'variant', meaning: '`danger` is the last press of a confirmation. `danger-quiet` is a delete or revoke in a row of a list that does not ask first: gray like the buttons beside it, red under the pointer and on keyboard focus' },
    { name: 'shape', values: BUTTON_SHAPES, meaning: '`pill` is the capsule action of a waiting row or a question: one size of its own, a fill under the pointer. `answer` is an answer of a card that asks for permission: no frame, one look whatever the variant and size' },
    { name: 'keyHint', meaning: 'The key that presses it, drawn before the label and kept while busy' },
    { name: 'onRaised', meaning: 'On a raised card: `primary` fills with the floor so it still reads as a button' },
    { name: 'aria-pressed', meaning: 'A framed button that is on is brighter, as a picked `Segmented` option; a `ghost` is held filled; a picked `choice` stays selected' },
    { name: 'busy, busyText', meaning: 'The action is running: disabled, so a second press cannot start it twice, with `busyText` in place of the label' },
    { name: 'className', meaning: 'Placement only: a colour or a size there competes with the variant’s' },
  ],
  rules: ['design-system.md §11', 'design-system.md §10', 'design-system.md §1'],
  do: [
    {
      draw: () => (
        <span className="flex gap-2">
          <Button size="sm">Cancel</Button>
          <Button size="sm" variant="primary">
            Archive
          </Button>
        </span>
      ),
      why: 'In place, Cancel comes first, then the action, and the action repeats the verb of the question (ux-writing.md §1.11)',
    },
    { draw: () => <Button variant="primary">Hand off</Button>, why: '`primary` is the action a dialog is for, said as a verb (design-system.md §11, ux-writing.md §1.3)' },
    {
      draw: () => (
        <Button shape="pill" keyHint={<Kbd live>y</Kbd>}>
          Allow
        </Button>
      ),
      why: 'A waiting row’s answer is a pill, with the key that presses it before the label (design-system.md §11)',
    },
    {
      draw: () => (
        <Button shape="answer" keyHint={<Kbd live>y</Kbd>}>
          Allow
        </Button>
      ),
      why: 'On a card that asks for permission the answer has no frame: the card’s own edge says it waits (design-system.md §11)',
    },
  ],
  dont: [
    {
      draw: () => (
        <Button size="sm" variant="danger">
          Delete
        </Button>
      ),
      why: 'Solid red in a row of a list: the column of red is the loudest thing on the page; the row takes `danger-quiet` (design-system.md §10)',
    },
    {
      draw: () => <Button className="border-ink-signal">Save</Button>,
      why: 'A white frame: white is only for what waits on the person, and `className` is placement only (design-system.md §1)',
    },
    {
      draw: () => <Button size="sm">Cancel</Button>,
      why: 'Cancel on a button that halts work in progress (an install, a sign-in): it reads Stop; Cancel belongs to the dialog (design-system.md §11)',
    },
  ],
  guard: 'guard/hand-made-looks (button)',
})
