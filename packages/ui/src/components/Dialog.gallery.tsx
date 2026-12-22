import { entry } from '../../../../apps/web/src/design/entry.js'
import { Button } from './Button.js'
import { DialogPanel } from './Dialog.js'
import { TextField } from './TextField.js'

const close = () => {}

export default entry({
  name: 'Dialog',
  also: ['DialogPanel'],
  file: 'packages/ui/src/components/Dialog.tsx',
  rows: { prop: 'error', values: [undefined, 'The project could not be renamed.'] },
  render: ({ row }) => (
    <DialogPanel title="Rename the project" onClose={close} error={row} action={<Button variant="primary">Rename</Button>}>
      <TextField label="Name" defaultValue="centralu" size="sm" />
    </DialogPanel>
  ),
  props: [
    { name: 'title', meaning: 'The question, and the dialog’s accessible name' },
    { name: 'action', meaning: 'The one button beside Cancel: `primary`, or `danger` when the press destroys something' },
    { name: 'error', meaning: 'Why the action failed, in the body above the buttons' },
    { name: 'onSubmit', meaning: 'Enter in a field, with an action of type `submit`' },
    { name: 'align', values: ['center', 'top'], meaning: '`top` for a dialog that grows while it is filled in' },
    { name: 'DialogPanel', meaning: 'Its look alone, without the layer over the window' },
  ],
  rules: ['design-system.md §11', 'design-system.md §10'],
  do: [
    {
      draw: () => (
        <DialogPanel title="Delete the report?" onClose={close} action={<Button variant="danger">Delete</Button>}>
          <p>The report leaves this computer.</p>
        </DialogPanel>
      ),
      why: 'The press that destroys is the red fill, and repeats the verb of the title (design-system.md §10, ux-writing.md §1.11)',
    },
  ],
  dont: [
    {
      draw: () => (
        <div className="w-[440px] rounded-lg border border-line bg-surface-side">
          <h2 className="border-b border-line px-4 py-3 text-md text-ink">Delete the report?</h2>
          <p className="px-4 py-3 text-xs text-ink-muted">The report leaves this computer.</p>
        </div>
      ),
      why: 'Lines between the title, the body and the buttons: space sets them apart (design-system.md §11)',
    },
  ],
  guard: 'guard/hand-made-looks (dialog)',
})
