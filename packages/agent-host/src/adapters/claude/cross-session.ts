import type { Options, Settings } from '@anthropic-ai/claude-agent-sdk'

export function withoutCrossSessionMessaging<T extends Omit<Options, 'settings'> & { settings?: Settings }>(options: T) {
  const env: NonNullable<Options['env']> = {
    ...process.env,
    ...options.env,
    CLAUDE_CODE_HARBOR_KITE: '0',
  }
  return {
    ...options,
    settings: { ...options.settings, crossSessionInbound: 'refuse' as const },
    settingsDelivery: 'argv' as const,
    disallowedTools: [...new Set([...(options.disallowedTools ?? []), 'ListAgents', 'ListPeers'])],
    env,
  }
}
