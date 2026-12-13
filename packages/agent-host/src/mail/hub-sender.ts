export const HUB_SENDER = '_hub-assistant'

const HUB_SENDER_OLD = '_hub-orchestrator'

export function isHubSender(id: unknown): boolean {
  return id === HUB_SENDER || id === HUB_SENDER_OLD
}
