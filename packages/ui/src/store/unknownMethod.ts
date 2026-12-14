import { errorMessage } from '@cc/protocol/client'

export const unknownMethod = (e: unknown): boolean => /^Unknown method\b/.test(errorMessage(e))
