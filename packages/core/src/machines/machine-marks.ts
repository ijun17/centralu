import type { MachineInfo } from '@cc/protocol/client'

export type Why = { title: string; more: string | null }

export type NamedMark = Why & { label: string; quiet: boolean }

export function hostStartNote(m: Pick<MachineInfo, 'hostStarted'>): NamedMark | null {
  const s = m.hostStarted
  if (!s) return null
  return s.how === 'detached'
    ? { label: 'Started from here', quiet: true, title: 'This computer started Centralu there. It keeps running when this computer disconnects.', more: s.note }
    : { label: 'Stops with the link', quiet: false, title: 'Centralu runs there only while this computer is linked.', more: s.note }
}

export function elevatedNote(m: Pick<MachineInfo, 'elevated' | 'name' | 'shell'>): NamedMark | null {
  if (m.elevated !== true) return null
  const windows = m.shell === 'powershell' || m.shell === 'wsl'
  return {
    label: windows ? 'Administrator' : 'Root',
    quiet: false,
    title: `Agents there run with administrator rights: ${windows ? 'Windows gives them to an administrator who signs in over ssh' : 'Centralu runs as root'}.`,
    more: `To run them as an ordinary user, link ${m.name} through a standard account with its own ssh key.`,
  }
}

const handoverNote = (m: Pick<MachineInfo, 'name'> & Partial<Pick<MachineInfo, 'handover'>>): string => {
  if (m.handover?.state === 'waiting') return 'It moves into your sign-in once its agents, terminals and commands there are idle.'
  if (m.handover?.state === 'gave_up') return 'It tries again to move into your sign-in at your next one there: its agents, terminals or commands stayed busy for 30 minutes.'
  return `Sign in on ${m.name}: Centralu moves into your sign-in once its agents are idle.`
}

export function logonNote(m: Pick<MachineInfo, 'logon' | 'name'> & Partial<Pick<MachineInfo, 'handover'>>): NamedMark | null {
  if (m.logon !== 'network') return null
  return {
    label: 'No Windows sign-in',
    quiet: false,
    title: 'Centralu runs there without your Windows sign-in, so Git cannot use the credentials saved in Windows. SSH remotes work.',
    more: handoverNote(m),
  }
}

type FullAccess = NonNullable<MachineInfo['otherCredentials']>[number]

export function accessNote(c: Pick<FullAccess, 'hubsName' | 'replaced' | 'gone'>): NamedMark | null {
  const notOurs = c.hubsName ? "It has this computer's name, but this computer did not make it." : null
  const replaced = c.replaced ? 'It replaced an earlier one of that name.' : null
  if (c.gone) return { label: 'Withdrawn', quiet: true, title: 'It was used, then withdrawn.', more: notOurs ?? replaced }
  if (notOurs) return { label: 'Not made here', quiet: false, title: notOurs, more: 'If you do not know it, press Revoke.' }
  return replaced ? { label: 'Replacement', quiet: false, title: replaced, more: null } : null
}
