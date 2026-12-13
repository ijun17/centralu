import type { UsageProvider } from '@cc/protocol'

export type ProviderLimits = Omit<UsageProvider, 'id' | 'label' | 'reason'>
