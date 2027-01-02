import { entry } from '../../../../apps/web/src/design/entry.js'
import { Button } from './Button.js'
import { ListRow, RowLines } from './ListRow.js'

const press = () => {}

const words = (
  <span className="flex min-w-0 items-center gap-2.5">
    <span className="truncate text-md text-ink">Fix the login redirect</span>
    <span className="truncate text-xs text-ink-faint">web</span>
    <span className="ml-auto shrink-0 text-xs text-ink-faint">Finished</span>
  </span>
)

export default entry({
  name: 'ListRow',
  also: ['RowLines'],
  file: 'packages/ui/src/components/ListRow.tsx',
  rows: { prop: 'active', values: [false, true], default: false },
  render: ({ row }) => (
    <ul className="w-96">
      <ListRow as="mail-row" facts={{ selected: row }} active={row} onClick={press} testId="gallery-list-row">
        {words}
      </ListRow>
    </ul>
  ),
  props: [
    { name: 'as, facts', meaning: 'The row’s published name and what it says of itself as attributes, for a page that styles it' },
    { name: 'onClick, testId', meaning: 'The row’s one button: what a press or Enter on the row does' },
    { name: 'current', meaning: 'The page the person is on, as a Settings category: selected, and its words in full ink' },
    { name: 'compact', meaning: 'Less space above and below, for a long list of two-line rows: All mail' },
    { name: 'expanded', meaning: 'The row folds what stands under it in `below`, and says whether it is open' },
    { name: 'trailing', meaning: 'The row’s own actions, beside its button: Continue, Done' },
    { name: 'below', meaning: 'What stands under the row and is not part of its button: an approval’s question with Allow and Deny' },
    { name: 'children', meaning: 'What the row says; `@max-[32rem]:` classes wrap it in a narrow list' },
    { name: 'title, end, children (RowLines)', meaning: 'A row of two lines: what it is about with a time at the end, then a smaller, fainter line; `strong` while it is unread' },
  ],
  rules: ['design-system.md §11', 'design-system.md §6'],
  do: [
    {
      draw: () => (
        <ul className="w-96">
          <ListRow as="schedule-row" facts={{ text: 'Look at the new issues' }} compact onClick={press} testId="gallery-list-row-lines">
            <RowLines title="Look at the new issues" end="09:00">
              Weekdays at 09:00
            </RowLines>
          </ListRow>
        </ul>
      ),
      why: 'Two lines of a row: All mail and the schedules draw the same ones (design-system.md §11)',
    },
    {
      draw: () => (
        <ul className="w-96">
          <ListRow
            as="mail-row"
            facts={{}}
            onClick={press}
            testId="gallery-list-row-do"
            trailing={
              <Button shape="pill" className="mr-2" onClick={press}>
                Done
              </Button>
            }
          >
            {words}
          </ListRow>
        </ul>
      ),
      why: 'The row’s own action beside its button, not inside it (design-system.md §11)',
    },
  ],
  dont: [
    {
      draw: () => (
        <ul className="w-96">
          <li className="rounded-md px-3 py-2 hover:bg-surface-selected">{words}</li>
        </ul>
      ),
      why: 'A row drawn by hand: its fill and corner drift from the Inbox’s, and it takes no press or key (design-system.md §11)',
    },
  ],
})
