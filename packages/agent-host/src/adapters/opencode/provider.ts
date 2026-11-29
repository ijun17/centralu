import type { UsageProvider } from '@cc/protocol'

/** What a provider's reader answers: its row on the answer, less what `provider-limits.ts` adds */
export type ProviderLimits = Omit<UsageProvider, 'id' | 'label' | 'reason'>
