export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message
  if (typeof e === 'object' && e !== null && 'message' in e && typeof e.message === 'string') return e.message
  try {
    return String(e)
  } catch {
    return `(a thrown ${typeof e} that cannot be written out)`
  }
}
