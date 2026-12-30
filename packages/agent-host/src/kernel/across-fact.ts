import type { MachineVersions } from '@cc/protocol'

export type DownReason = { waitsForPerson?: true; attempt?: string; versions?: MachineVersions }

export type AcrossFact =
  | ({ fact: 'away'; computer: string } & DownReason)
  | { fact: 'unlinked' | 'connecting' | 'parent_gone' | 'unreadable' | 'no_tool'; computer: string }
  | { fact: 'no_project' }
  | { fact: 'unsure'; computer: string; error: string | null }
  | { fact: 'no_answer'; computer: string; within: number | null }
  | { fact: 'dropped'; computer: string }
  | { fact: 'refused'; computer: string; why: string }
  | { fact: 'failed'; computer: string; cause: string }
  | { fact: 'parent_unknown' | 'empty' | 'no_session' }
  | { fact: 'not_kept'; error: string }
