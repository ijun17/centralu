import { useState, type ReactNode } from 'react'
import { entry } from '../../../../apps/web/src/design/entry.js'
import { Button } from './Button.js'
import { ChipPresence } from './ChipPresence.js'
import { Pill } from './Pill.js'

const chip = () => <Pill size="line">Second</Pill>

function ChipRow({ children }: { children: ReactNode }) {
  return (
    <span className="flex items-center gap-1">
      <Pill size="line">First</Pill>
      {children}
      <Pill size="line">Third</Pill>
    </span>
  )
}

function Toggled({ draw }: { draw: (shown: boolean) => ReactNode }) {
  const [shown, setShown] = useState(true)
  return (
    <span className="flex items-center gap-3">
      <Button size="sm" onClick={() => setShown((v) => !v)}>
        {shown ? 'Remove the second' : 'Add the second'}
      </Button>
      <ChipRow>{draw(shown)}</ChipRow>
    </span>
  )
}

export default entry({
  name: 'ChipPresence',
  file: 'packages/ui/src/components/ChipPresence.tsx',
  rows: { prop: 'shown', values: [true, false] },
  render: ({ row = true }) => (
    <ChipRow>
      <ChipPresence shown={row}>{chip}</ChipPresence>
    </ChipRow>
  ),
  props: [{ name: 'children', meaning: 'Draws the chip, told whether it is leaving; what it shows then is held by the caller' }],
  rules: ['design-system.md §9', 'design-system.md §11'],
  do: [
    {
      draw: () => <Toggled draw={(shown) => <ChipPresence shown={shown}>{chip}</ChipPresence>} />,
      why: 'The chip gives back its width as it fades, so the others slide (design-system.md §9)',
    },
  ],
  dont: [
    {
      draw: () => <Toggled draw={(shown) => shown && chip()} />,
      why: 'A chip drawn only while it is there: it blinks out and the others jump (design-system.md §9)',
    },
  ],
})
