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

/** Whether an archive was refused by the person's star: here, or on a linked machine (its answer's `data.reason`) */
export const isStarred = (err: unknown): boolean => err instanceof Starred || asObj(asObj(err).data).reason === 'starred'
