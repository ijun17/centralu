import type { MachineInfo } from '@cc/protocol/client'

export const isTrying = (status: MachineInfo['status'] | undefined): boolean => status === 'connecting' || status === 'starting' || status === 'updating'

export function connectAction(status: MachineInfo['status']): { label: string; title?: string } {
  if (status === 'disconnected') return { label: 'Connect', title: 'Stays connected until you disconnect it' }
  if (status === 'stopped') return { label: 'Start', title: 'Starts Centralu there, which this computer does not do by itself' }
  return { label: 'Reconnect' }
}
