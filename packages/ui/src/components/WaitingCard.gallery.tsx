import { entry } from '../../../../apps/web/src/design/entry.js'
import { Button } from './Button.js'
import { Kbd } from './primitives.js'
import { WaitingCard, WaitingFooter } from './WaitingCard.js'

const press = () => {}

const Approval = ({ command }: { command: string }) => (
  <WaitingCard subtitle="Agent is blocked, waiting">
    <pre className="mt-2 whitespace-pre-wrap break-words px-3 font-mono text-sm leading-body text-ink">{command}</pre>
    <WaitingFooter>
      <Button shape="answer" keyHint={<Kbd live>y</Kbd>} onClick={press}>
        Allow
      </Button>
      <Button shape="answer" keyHint={<Kbd live>n</Kbd>} onClick={press}>
        Deny
      </Button>
    </WaitingFooter>
  </WaitingCard>
)

export default entry({
  name: 'WaitingCard',
  also: ['WaitingFooter'],
  file: 'packages/ui/src/components/WaitingCard.tsx',
  rows: { prop: 'WaitingFooter question', values: [false, true], default: false },
  render: ({ row }) => (
    <div className="w-96">
      {row ? (
        <WaitingCard pill="Agent is asking" subtitle="Pick an option">
          <p className="mt-2 px-3 text-md leading-body text-ink">Which branch should the fix go on?</p>
          <WaitingFooter question>
            <Button shape="pill" variant="choice" onClick={press}>
              Answer
            </Button>
            <span className="text-xs text-ink-faint">Choose an option</span>
          </WaitingFooter>
        </WaitingCard>
      ) : (
        <Approval command="git push origin main" />
      )}
    </div>
  ),
  props: [
    { name: 'pill', meaning: 'The kind, in the capsule at the top left: "Awaiting approval" unless it asks; null draws none, where every such card is one kind (a waiting mail)' },
    { name: 'subtitle', meaning: 'The quiet line beside the capsule: what is blocked' },
    { name: 'keys', values: ['composer', 'bare'], meaning: 'Which keys answer it, the composer’s or bare ones, as data for the tests' },
    { name: 'as', values: ['approval-card', 'question-card', 'request-card'], meaning: 'The name a page styles it by' },
    { name: 'facts', meaning: 'What it asks for, as a page reads it: kind, action, text and who asks' },
  ],
  rules: ['design-system.md §8', 'design-system.md §11'],
  do: [
    {
      draw: () => (
        <div className="w-96">
          <Approval command="rm -rf build" />
        </div>
      ),
      why: 'The answers at its foot below a hairline, each with its key (design-system.md §8)',
    },
  ],
  dont: [],
})
