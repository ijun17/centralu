import { entry } from '../../../../apps/web/src/design/entry.js'
import { Button } from './Button.js'
import { Segmented, SEGMENTED_LAYOUTS, SEGMENTED_SIZES } from './Segmented.js'

const pick = () => {}

export default entry({
  name: 'Segmented',
  file: 'packages/ui/src/components/Segmented.tsx',
  rows: { prop: 'layout', values: SEGMENTED_LAYOUTS, default: 'row' },
  columns: { prop: 'size', values: SEGMENTED_SIZES, default: 'md' },
  states: ['disabled', 'dim'],
  render: ({ row, column, state }) => (
    <Segmented
      label="Tool"
      layout={row}
      size={column}
      value="a"
      onChange={pick}
      options={[
        { value: 'a', label: 'Claude Code' },
        { value: 'b', label: 'Codex' },
        { value: 'c', label: 'OpenCode', disabled: state === 'disabled', dim: state === 'dim' },
      ]}
    />
  ),
  props: [
    { name: 'label', meaning: 'The name of the radio group, for assistive technology' },
    {
      name: 'options',
      meaning: 'Each with its value and label; `disabled` is skipped by the arrow keys, `dim` can still be picked and the screen says below why it will not work yet',
    },
    { name: 'optionClassName', meaning: 'An option’s inside layout, never its colours' },
  ],
  rules: ['design-system.md §11', 'design-system.md §10'],
  do: [
    {
      draw: () => (
        <Segmented
          label="Hand off to"
          layout="wrap"
          value="a"
          onChange={pick}
          options={[
            { value: 'a', label: 'Claude Code' },
            { value: 'b', label: 'Codex' },
            { value: 'c', label: 'OpenCode' },
            { value: 'd', label: 'Antigravity' },
          ]}
        />
      ),
      why: '`layout="wrap"` when the options can be wider than the dialog: the row breaks between whole options, never inside one (design-system.md §11)',
    },
  ],
  dont: [
    {
      draw: () => (
        <span className="flex gap-1.5">
          <Button size="sm">Claude Code</Button>
          <Button size="sm">Codex</Button>
        </span>
      ),
      why: 'A row of buttons for one of several: Segmented is a radio group, one Tab stop, the arrow keys pick (design-system.md §11)',
    },
  ],
})
