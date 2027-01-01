import { entry } from '../../../../apps/web/src/design/entry.js'
import { TEXT_INPUT_FONTS, TEXT_INPUT_SIZES, TEXT_INPUT_SURFACES, TEXT_INPUT_TEXTS, TextField, TextInput } from './TextField.js'

export default entry({
  name: 'TextInput',
  also: ['TextField', 'FieldLabel', 'TextArea'],
  file: 'packages/ui/src/components/TextField.tsx',
  rows: { prop: 'size', values: TEXT_INPUT_SIZES, default: 'md' },
  columns: { prop: 'surface', values: TEXT_INPUT_SURFACES, default: 'floor' },
  states: ['invalid', 'disabled'],
  render: ({ row, column, state }) => (
    <TextInput aria-label="Search" placeholder="Search" size={row} surface={column} invalid={state === 'invalid'} disabled={state === 'disabled'} />
  ),
  props: [
    { name: 'text', values: TEXT_INPUT_TEXTS, meaning: '`sm` for the name or command a dialog is for' },
    { name: 'font', values: TEXT_INPUT_FONTS, meaning: '`mono` for paths, commands, ids and values a machine reads' },
    { name: 'invalid', meaning: 'The frame in the danger ink' },
    {
      name: 'label, hint, error (TextField)',
      meaning: 'The input under its label, a hint after a dot, and the problem below, tied by `aria-describedby`; the frame turns red only with `invalid`',
    },
    { name: 'className', meaning: 'Placement only, as with Button' },
    { name: 'label (TextArea)', meaning: 'A text of several lines in a form, sent by the form’s own button; a message is a `TextComposer`' },
    { name: 'hint (FieldLabel)', meaning: 'The line over a field that is not a TextField: a select, a `Segmented`' },
  ],
  rules: ['design-system.md §11', 'design-system.md §10'],
  do: [
    {
      draw: () => <TextField label="Name" hint="shown in the sidebar" defaultValue="centralu" size="sm" />,
      why: 'A field with its label is a TextField, which ties the label, the hint and the problem to the input (design-system.md §11)',
    },
    {
      draw: () => <TextField label="Name" error="Another project has this name." defaultValue="centralu" size="sm" />,
      why: 'A problem found while typing is said below, without a red frame: a hint, not an alarm (TextField.tsx)',
    },
  ],
  dont: [
    {
      draw: () => <input aria-label="Name" className="rounded-md border border-line bg-surface-floor px-2 py-1 text-xs" defaultValue="centralu" />,
      why: 'A framed text field drawn by hand (design-system.md §11)',
    },
  ],
  guard: 'guard/hand-made-looks (input)',
})
