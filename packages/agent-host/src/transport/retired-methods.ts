/**
 * The Assistant's methods under the role's old name, retired by #2532 (docs/plans/assistant-rename.md §3.4), by their new
 * name. What still sends one is of a build older than beta.57, which a hub no longer links to (`MIN_SUPPORTED_VERSION`):
 * a window of such a build, or a Codex session it started, whose bridge survives the swap to this host
 * (lifecycle/launch-env.ts) and so loses its Centralu tools until the session restarts. Every caller, whatever its
 * credential, gets the same answer, so that session's tool calls say what to do rather than "cannot call".
 */
const RENAMED_METHODS: ReadonlyMap<string, string> = new Map([
  ['orchestrator.get', 'assistant.get'],
  ['orchestrator.peek', 'assistant.peek'],
  ['orchestrator.configure', 'assistant.configure'],
  ['orchestrator.tools', 'assistant.tools'],
  ['orchestrator.tool', 'assistant.tool'],
  ['agents.orchestratorSkills', 'agents.assistantSkills'],
  ['agents.deleteOrchestratorSkill', 'agents.deleteAssistantSkill'],
])

/**
 * The answer to a retired name, or null for any other method. A Codex bridge (`bridge`) is on this computer, which is
 * already updated: its session started under the older build, and a restart gives it this build's bridge
 */
export function retiredMethodAnswer(method: string, bridge = false): string | null {
  const now = RENAMED_METHODS.get(method)
  if (now === undefined) return null
  return bridge
    ? `${method} is now ${now}: this Codex session started under an older Centralu; restart the session to use its Centralu tools`
    : `${method} is now ${now}: update Centralu on the computer that sent this`
}
