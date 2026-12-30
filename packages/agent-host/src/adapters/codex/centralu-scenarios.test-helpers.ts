import type { HostScenario } from '../frames/host-scenario.test-helpers.js'

export type CentraluScenario = HostScenario

export const CENTRALU_SCENARIOS: readonly CentraluScenario[] = [
  {
    name: 'centralu-compact-real',
    helpers: [],
    cutText: 2000,
    turns: ['Run this same shell command four times, one call each, and look at its whole output every time (the command follows the colon): head -c 160000 /dev/urandom | base64 | fold -w 100', 'Say done. Then call the compact_self tool.'],
    then: [
      { type: 'compaction', label: 'the compaction' },
      { type: 'turn_complete', label: 'the end of the compaction turn' },
    ],
    after: 'Reply with exactly: after',
  },
  {
    name: 'centralu-wake',
    helpers: ['Reply with exactly: ready'],
    turns: ['Use the mail tool to ask the other session in this project (find it with your Centralu session tools first) this question: what is 2+2? Send one mail to its session id and then end your turn: its answer will come to you by mail.'],
    then: [{ type: 'turn_complete', label: 'the turn the answer starts' }],
  },
  {
    name: 'centralu-agent-session',
    helpers: [],
    turns: ['Use start_agent with wait false to start an agent for this job: Reply with exactly: one . Give it tool codex, model gpt-5.6-luna and effort low. Then use agent_session to send it the message "Reply with exactly: two" and wait for its answer. Tell me both of its answers.'],
  },
  {
    name: 'centralu-agent-stop',
    helpers: [],
    turns: ['Use start_agent with wait false to start an agent for this job: Run the shell command sleep 120 and then reply with exactly: late . Give it tool codex, model gpt-5.6-luna and effort low. Once it has started, use agent_session to stop it, then use agent_session to delete it. Tell me what each call answered.'],
  },
  {
    name: 'centralu-start-elsewhere',
    helpers: [],
    otherProject: true,
    trusted: true,
    turns: ['Call the Centralu sessions tool once, with action create, to start an agent in the project {other} with the task: Reply with exactly: pong . Call no other tool. Then tell me in one sentence what the call answered.'],
    script: { calls: [{ tool: 'sessions', args: { action: 'create', args: { project: '{other}', task: 'Reply with exactly: pong' } } }], says: 'It was not started.' },
  },
  {
    name: 'centralu-read',
    helpers: ['Reply with exactly: marker'],
    turns: ['Use your Centralu tools: list the other sessions in this project, then read the conversation of the one that exists. Tell me its last word.'],
  },
  {
    name: 'centralu-mail',
    helpers: ['Reply with exactly: ready'],
    turns: ['Use the mail tool: send a short message with subject "hello" and text "ping" to the other session in this project (find it with your Centralu session tools first), then read your inbox. Then say done.'],
  },
  {
    name: 'centralu-compact',
    helpers: [],
    turns: ['Reply with exactly: one', 'Call the compact_self tool now, then say done.'],
  },
  {
    name: 'centralu-agent',
    helpers: [],
    turns: ['Use start_agent to have a new agent do this job: Reply with exactly: pong . Give it tool codex, model gpt-5.6-luna and effort low. Then tell me what it answered.'],
  },
]
