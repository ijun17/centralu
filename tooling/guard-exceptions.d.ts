export const EXCEPTIONS: Readonly<Record<string, Readonly<Record<string, number | { reason: string | Readonly<Record<string, string>>; count?: number; counts?: Readonly<Record<string, number>> }>>>>
export const ARCHIVE_ALLOWED: readonly { own?: boolean; file: string; text: string; why: string }[]
