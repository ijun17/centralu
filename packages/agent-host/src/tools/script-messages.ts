import { quoted } from '../kernel/quoting.js'
import { notThePersonsTask } from './app-messages.js'
import { scriptLabel } from '../transport/script-label.js'
import { notice } from '../kernel/notice.js'

export function scriptMessageFrame(credential: string, text: string): string {
  return `${notice(`The script "${scriptLabel(credential)}" the person set up sent this message; the person did not type it.`)} ${notThePersonsTask("the script's")}\n${quoted(text)}`
}
