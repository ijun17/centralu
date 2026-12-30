import { entry } from '../../../../apps/web/src/design/entry.js'
import { WebLink } from './WebLink.js'

const LOOK = 'text-xs text-ink-faint underline underline-offset-2 hover:text-ink'

export default entry({
  name: 'WebLink',
  file: 'packages/ui/src/components/WebLink.tsx',
  rows: { prop: 'children', values: ['See limit resets on example.com', 'example.com'] },
  render: ({ row }) => (
    <WebLink href="https://example.com/" className={LOOK}>
      {row}
    </WebLink>
  ),
  props: [
    { name: 'href', meaning: 'The page. It opens in the browser, and a toast says why when it cannot' },
    { name: 'className', meaning: 'The look of the text around it; a reply’s links take theirs from the reply' },
  ],
  rules: ['design-system.md §11'],
  do: [
    {
      draw: () => (
        <WebLink href="https://example.com/" className={LOOK}>
          See limit resets on example.com
        </WebLink>
      ),
      why: 'The words name the site the person leaves for (design-system.md §11)',
    },
  ],
  dont: [
    {
      draw: () => (
        <a href="https://example.com/" target="_blank" rel="noreferrer" className={LOOK}>
          More
        </a>
      ),
      why: 'A plain link with a word that names no site: when the page cannot open, nothing says so (design-system.md §11)',
    },
  ],
})
