import { mockSessionParty, type MockPlatform } from '@cc/platform/mock'

/**
 * The gallery's one conversation: a session that talked and mailed the person a question, on the mock, so the panes the
 * SessionPane entry draws read a real store as a screen does. Seeded before the store attaches, as `?demo` seeds its scene.
 */
export async function seedConversation(mock: MockPlatform): Promise<void> {
  const project = await mock.projects.add('/Users/you/code/landing-site')
  await mock.projects.setTrusted(project.id, true)
  // The mock's own tool: which one is not what the gallery shows
  const session = await mock.agents.createSession({ projectId: project.id, cwd: '', tool: mock.assistantTool, permissionPreset: 'ask' })
  const name = 'Pick the hero copy'
  await mock.agents.rename(session.id, name)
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
