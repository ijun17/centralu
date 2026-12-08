import { quoted } from '../kernel/quoting.js'
import { notThePersonsTask } from './app-messages.js'
import { scriptLabel } from '../transport/script-label.js'
import { notice } from '../kernel/notice.js'

/**
 * The first message a script wrote (docs/plans/mailbox.md §8.1, slice 3.8b). A process holding the limited credential (#1405) starts a
 * session with a message; it acts for the person, but the person did not type it, and its text can carry outside words (a CI log, an
 * issue title). So it is not stored, shown or handed to the session as theirs.
 */

/**
 * The message as the session reads it: a header of Centralu's that says who sent it, and the text with every line behind `> `
 * (the `appMessageFrame` rule, `quoted`), so none of it can pose as a line of Centralu's or the person's. Not stamped as the person's
 * (`origin: human`) by the caller
 */
export function scriptMessageFrame(credential: string, text: string): string {
  return `${notice(`The script "${scriptLabel(credential)}" the person set up sent this message; the person did not type it.`)} ${notThePersonsTask("the script's")}\n${quoted(text)}`
}
