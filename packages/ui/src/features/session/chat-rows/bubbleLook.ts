import { messageBubble } from '../../../components/bubble.js'

export function isRelayed(item: { from?: unknown; fromApp?: unknown; fromScript?: unknown }): boolean {
  return Boolean(item.from || item.fromApp || item.fromScript)
}

export const mineBubbleLook = (relayed: boolean): string => messageBubble(relayed ? 'theirs' : 'mine')

export function mineBubbleAttrs(relayed: boolean): { 'data-mine-bubble': ''; 'data-relayed'?: '' } {
  return relayed ? { 'data-mine-bubble': '', 'data-relayed': '' } : { 'data-mine-bubble': '' }
}
