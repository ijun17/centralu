import { mockSessionParty, type MockPlatform } from '@cc/platform/mock'

export async function seedConversation(mock: MockPlatform): Promise<void> {
  const project = await mock.projects.add({ path: '/Users/you/code/landing-site' })
  await mock.projects.setTrusted({ projectId: project.id, trusted: true })
  const session = await mock.agents.createSession({ projectId: project.id, cwd: '', tool: mock.assistantTool, permissionPreset: 'ask' })
  const name = 'Pick the hero copy'
  await mock.sessions.rename({ sessionId: session.id, name })
  mock.emit({ type: 'user_message', sessionId: session.id, seq: 0, text: 'Draft two headlines for the landing page hero.' })
  mock.emit({
    type: 'message_delta',
    sessionId: session.id,
    role: 'assistant',
    text: 'Two drafts:\n\n1. **Every agent, one window.**\n2. **Run your agents like a team.**\n\nI mailed you to pick one.',
  })
  mock.emit({ type: 'turn_complete', sessionId: session.id })
  mock.seedMail({ from: mockSessionParty(session.id, name), body: 'Which headline goes on the hero?', choices: ['Every agent, one window.', 'Run your agents like a team.'] })
}
