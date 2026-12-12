import type { HostScenario } from '../frames/host-scenario.test-helpers.js'

/**
 * Claude Code calling Centralu's own tools through a real host (`scripts/frames-record-host.mts claude`, #1498), replayed by
 * `claude/centralu.test.ts`. The fakes of `replay.test.ts` stand in for `mail`, `recall` and `compact_self`; these are the calls whose
 * answer only a host can give: another agent's, another project's, a failure's.
 */
export const CLAUDE_CENTRALU_SCENARIOS: readonly HostScenario[] = [
  {
    name: 'centralu-agent',
    helpers: [],
    turns: ['Use start_agent to have a new agent do this job: Reply with exactly: pong . Give it tool claude and model haiku. Then tell me what it answered.'],
  },
  {
    // Recorded before #2633: the agent is started to stay, then given more work by a mail send to its id (#1948), then agent_session waits for its answer
    name: 'centralu-session',
    helpers: [],
    turns: ['Use start_agent to start a new agent with the job: Reply with exactly: one . Give it tool claude and model haiku. Then use the mail tool to send that agent the message "Reply with exactly: two", and agent_session to wait for its answer. Tell me what it said.'],
  },
  {
    // A refused Centralu call, whose result the agent reads, and the turn goes on: a session's create, with no Assistant to ask on the recording's host (#2829)
    name: 'centralu-start-elsewhere',
    helpers: [],
    otherProject: true,
    trusted: true,
    turns: ['Call the Centralu sessions tool once, with action create, to start an agent in the project {other} with the task: Reply with exactly: pong . Call no other tool. Then tell me in one sentence what the call answered.'],
  },
  {
    // A Centralu tool that fails: a session that does not exist
    name: 'centralu-failed',
    helpers: [],
    turns: ['Use the read_session tool of Centralu to read the session with the id "no-such-session-xyz". Then tell me what it answered, in one sentence.'],
  },
]
