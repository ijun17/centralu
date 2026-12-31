import { entry } from '../../../../apps/web/src/design/entry.js'
import { BoundedText } from './BoundedText.js'
import { WaitingCard } from './WaitingCard.js'

const TEXTS = {
  short: 'pnpm install',
  long: Array.from({ length: 12 }, (_, i) => `Step ${i + 1}: read the file and write down what changed`).join('\n'),
}
const look = 'max-h-24 px-2.5 py-2 font-sans text-sm text-ink-muted'

export default entry({
  name: 'BoundedText',
  file: 'packages/ui/src/components/BoundedText.tsx',
  rows: { prop: 'text', values: ['short', 'long'] as const },
  render: ({ row = 'long' }) => (
    <div className="w-72">
      <BoundedText text={TEXTS[row]} className={look} />
    </div>
  ),
  props: [{ name: 'className', meaning: 'Its largest height, its padding and its text: `font-mono` for an address' }],
  rules: ['design-system.md §11'],
  do: [
    {
      draw: () => (
        <div className="w-72">
          <WaitingCard subtitle="A mini app asks">
            <BoundedText text={TEXTS.long} className={look} />
          </WaitingCard>
        </div>
      ),
      why: 'On another surface than the page’s, that surface names itself in `--edge-fade`, so the text fades into what is behind it',
    },
  ],
  dont: [
    {
      draw: () => <pre className={`w-72 overflow-y-auto whitespace-pre-wrap ${look}`}>{TEXTS.long}</pre>,
      why: 'A box that ends in the middle of the text with nothing to show that more follows: the person agrees to words they did not see',
    },
  ],
})
