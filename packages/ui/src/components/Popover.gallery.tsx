import { entry } from '../../../../apps/web/src/design/entry.js'
import { POPOVER_SIDES, PopoverSurface } from './Popover.js'

const body = <p className="px-2 py-1.5 text-sm text-ink-muted">What the button opened</p>

export default entry({
  name: 'Popover',
  also: ['PopoverSurface', 'PlacedPopover', 'OuterLayer'],
  file: 'packages/ui/src/components/Popover.tsx',
  rows: { prop: 'side', values: POPOVER_SIDES, default: 'below' },
  render: ({ row }) => (
    <PopoverSurface side={row} className="w-56">
      {body}
    </PopoverSurface>
  ),
  props: [
    { name: 'open', meaning: 'Shown while true, and for its exit after; its parts are mounted only while it shows' },
    { name: 'anchor', meaning: 'The element it hangs off, or the point of a right-click; a null anchor while it closes keeps it in place' },
    { name: 'trigger', meaning: 'The button that opens it, when it is not the anchor itself: a press on it is not outside, and Escape gives it the keyboard back' },
    { name: 'onClose', meaning: 'Escape, a press outside, the window losing focus, or a window opening over the screen' },
    { name: 'closeOnBlur', values: ['true', 'into-frame'], meaning: '`into-frame` for one whose work goes on in the browser: it stays when the window loses focus, and a press in a report or a mini app still closes it' },
    { name: 'align', values: ['left', 'right'], meaning: 'The anchor edge it lines up with; `right` for a button at the right end of a row' },
    { name: 'role, label', meaning: '`dialog` with its name for a popover of controls or figures; a `Menu` sets its own role. A `dialog` takes the keyboard when it opens and gives it back when it closes' },
    { name: 'focusOn', meaning: 'What inside it takes the keyboard when it opens, for a layer that is not a `dialog`: a `Menu` opened by a key starts on its first item. It gives the keyboard back when it closes' },
    { name: 'className', meaning: 'Its width only' },
    { name: 'OuterLayer', meaning: 'What a popover and a `Modal` give their content, so a layer opened inside stands above and closes first; nothing else sets it' },
  ],
  rules: ['design-system.md §11', 'design-system.md §9'],
  do: [
    {
      draw: () => (
        <PopoverSurface side="above" className="w-56">
          {body}
        </PopoverSurface>
      ),
      why: 'Above its button when there is no room below: it rises from the button and its shadow falls upward (design-system.md §9)',
    },
  ],
  dont: [
    {
      draw: () => <div className="w-56 rounded-md border border-line bg-surface-raised p-2.5 shadow-(--shadow-popover)">{body}</div>,
      why: 'A popover drawn by hand: its corner and padding drift, and it is clipped by the panel it sits in (design-system.md §11)',
    },
  ],
  guard: 'guard/hand-made-looks (popover)',
})
