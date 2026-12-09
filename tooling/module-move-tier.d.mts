export const RULES_FILE: string
export function globMatches(glob: string, path: string): boolean
export function tierChanges(before: string, after: string, files: readonly string[], moved: (file: string) => string): { file: string; was: string; is: string }[]
