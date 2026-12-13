import type { HostScenario } from '../frames/host-scenario.test-helpers.js'

export const CLAUDE_CENTRALU_SCENARIOS: readonly HostScenario[] = [
  {
    name: 'centralu-agent',
    helpers: [],
    turns: ['Use start_agent to have a new agent do this job: Reply with exactly: pong . Give it tool claude and model haiku. Then tell me what it answered.'],
  },
  {
    name: 'centralu-session',
    helpers: [],
    turns: ['Use start_agent to start a new agent with the job: Reply with exactly: one . Give it tool claude and model haiku. Then use the mail tool to send that agent the message "Reply with exactly: two", and agent_session to wait for its answer. Tell me what it said.'],
  },
  {
    name: 'centralu-start-elsewhere',
    helpers: [],
    otherProject: true,
    trusted: true,
    turns: ['Call the Centralu sessions tool once, with action create, to start an agent in the project {other} with the task: Reply with exactly: pong . Call no other tool. Then tell me in one sentence what the call answered.'],
  },
  {
    name: 'centralu-failed',
    helpers: [],
    turns: ['Use the read_session tool of Centralu to read the session with the id "no-such-session-xyz". Then tell me what it answered, in one sentence.'],
  },
]
