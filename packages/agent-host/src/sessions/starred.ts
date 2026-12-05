import { asObj } from '../json-value.js'

/**
 * The person's star keeps a session out of the archive until it is taken off (design §6 "별"): what every archive that meets one throws. A refusal
 * with the word `starred` (`data.reason`), so a hub reads the fact from a machine's answer and words it itself (W24), never the machine's text
 */
export class Starred extends Error {
  readonly code = 'refused' as const
  readonly data = { reason: 'starred' }
  constructor() {
    super('This session is starred. Unstar it to archive it.')
  }
}

/** The word a refusal names its reason by (`data.reason`, protocol.md §5): here, or in a linked machine's answer; null for any other error */
export const refusedReason = (err: unknown): string | null => {
  const reason = asObj(asObj(err).data).reason
  return typeof reason === 'string' && /^[a-z_]{1,40}$/.test(reason) ? reason : null
}

/** Whether an archive was refused by the person's star: here, or on a linked machine (its answer's `data.reason`) */
export const isStarred = (err: unknown): boolean => err instanceof Starred || refusedReason(err) === 'starred'
