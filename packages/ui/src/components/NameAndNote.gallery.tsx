import { entry } from '../../../../apps/web/src/design/entry.js'
import { NameAndNote, NOTE_PLACES } from './NameAndNote.js'

const NAMES = ['Ask', 'Fix the login redirect', 'Fix the login redirect that loses the page the person came from'] as const

export default entry({
  name: 'NameAndNote',
  file: 'packages/ui/src/components/NameAndNote.tsx',
  rows: { prop: 'name', values: NAMES },
  columns: { prop: 'note', values: NOTE_PLACES, default: 'beside' },
  render: ({ row, column }) => (
    <div className="flex w-52 items-baseline gap-2">
      <NameAndNote note={column}>
        <span className="text-sm text-ink">{row}</span>
        <span className="text-2xs text-ink-faint">A description longer than the row</span>
      </NameAndNote>
    </div>
  ),
  props: [
    { name: 'note', values: NOTE_PLACES, meaning: 'Where the fainter text stands: after the name, or at the end of the row' },
    { name: 'anyLength', meaning: 'For a name a person or a mini app wrote, which the note tells apart from another: the name is cut first, and the note keeps 9rem' },
    { name: 'children', meaning: 'Two: the name, then its note, each with its own ink and size. Either may be left out' },
  ],
  rules: ['design-system.md §11'],
  do: [
    {
      draw: () => (
        <div className="flex w-40 items-baseline gap-2">
          <NameAndNote>
            <span className="text-sm text-ink">Ask</span>
            <span className="text-2xs text-ink-faint">Agent&apos;s own settings</span>
          </NameAndNote>
        </div>
      ),
      why: 'The note gives way to nothing before the name loses a letter (design-system.md §11)',
    },
  ],
  dont: [
    {
      draw: () => (
        <div className="flex w-24 items-baseline gap-2">
          <span className="truncate text-sm text-ink">Automatic</span>
          <span className="truncate text-2xs text-ink-faint">Agent&apos;s own settings</span>
        </div>
      ),
      why: 'Both texts share the missing room, so a short name of ours is cut (design-system.md §11)',
    },
  ],
  guard: 'guard/name-and-note',
})
