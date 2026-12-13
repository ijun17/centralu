export type AcrossFact =
  | { fact: 'away'; computer: string; waitsForPerson?: true; attempt?: string }
  | { fact: 'unlinked' | 'connecting' | 'parent_gone' | 'unreadable' | 'no_tool'; computer: string }
  | { fact: 'no_project' }
  | { fact: 'unsure'; computer: string; error: string | null }
  | { fact: 'no_answer'; computer: string; within: number | null }
  | { fact: 'dropped'; computer: string }
  | { fact: 'refused'; computer: string; why: string }
  | { fact: 'failed'; computer: string; cause: string }
  | { fact: 'parent_unknown' | 'empty' | 'no_session' }
  | { fact: 'not_kept'; error: string }
