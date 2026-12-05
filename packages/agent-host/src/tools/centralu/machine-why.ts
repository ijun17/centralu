import type { MachineInfo } from '@cc/protocol'
import type { MachineFailure } from '../../links/machine-refusals.js'
import { call, FILL } from '../../call-shape.js'
import { plainQuoted, withoutStop } from '../../tool-answers.js'
import { clock, durationText } from '../../timing.js'

/* Why a machine command failed, worded from the links' facts (`MachineFailure`): one sentence per reason */

/** A machine's name as one quoted line: it is the person's text */
export const nm = (m: { name: string }) => plainQuoted(m.name)
/** A version a machine reported, as one quoted line: it is the machine's own text */
export const shownVersion = (version: string): string => plainQuoted(version, 80)

/** A machine's own why, as one quoted line: it is that machine's text */
const quotedWhy = (cause: string) => plainQuoted(cause, Infinity)
/** What a command there said when it gave no answer: its last line, else its exit code */
const theirs = (cause: string | null, exit: number | null) => (cause ? `: ${quotedWhy(cause)}` : exit ? ` (exit ${exit})` : '')

const AUTOSTART_FAILED = {
  on: 'could not be set to start at boot',
  off: 'could not stop starting at boot',
  remove: 'could not remove its start at boot',
  status: 'could not say whether it starts at boot',
} as const

/** How an update's switch there that did not go through ended */
function switchWhy(it: string, f: Extract<MachineFailure, { reason: 'switch_failed' }>): string {
  const to = `Centralu ${shownVersion(f.to)}`
  const back = f.back ? `Centralu ${shownVersion(f.back)}` : 'the Centralu that was there'
  const log = f.log ? ` The end of its host.log: ${quotedWhy(f.log)}.` : ''
  switch (f.how) {
    case 'interrupted':
      return `The update of ${it} to ${to} was interrupted; it runs ${back} again.`
    case 'interrupted_before':
      return `The update of ${it} to ${to} was interrupted before the switch; nothing was switched.`
    case 'kept':
      return `The update of ${it} to ${to} was interrupted; ${f.kept ? `Centralu ${shownVersion(f.kept)}` : 'another version'} was started there meanwhile and runs.`
    case 'did_not_start':
      return `${to} did not start on ${it}${f.cause ? ` (${quotedWhy(f.cause)})` : ''}; ${f.backRuns ? `it runs ${back} again` : `${back} is back in place`}.${f.storeRestored ? ' Its store is as it was before the dev build first opened it.' : ''}${log}`
    case 'put_back_failed':
      return `${to} did not start on ${it}${f.cause ? ` (${quotedWhy(f.cause)})` : ''}, and putting back ${back} failed too${f.putBackCause ? `: ${quotedWhy(f.putBackCause)}` : ''}${f.stopFailed ? ` (after Centralu there could not be stopped: ${quotedWhy(f.stopFailed)})` : ''}.${log}`
    case 'store_not_copied':
      return `The store on ${it} could not be copied before the dev build first opened it${f.cause ? ` (${quotedWhy(f.cause)})` : ''}; the release runs again and nothing was switched.`
  }
}

/** Why a machine command was not done or did not finish, from its fact (links/machine-refusals.ts) */
export function machineWhy(m: MachineInfo | null, why: MachineFailure): string {
  const it = m ? nm(m) : 'the machine'
  switch (why.reason) {
    case 'busy':
      return `${it} is busy with ${why.with}; try again once that is done.`
    case 'downgrade':
      return `${it} runs Centralu ${shownVersion(why.running)}, newer than ${shownVersion(why.would)}, the version this computer would install, so it was not updated: that would be a downgrade.`
    case 'activity_unknown':
      return `This computer cannot tell what runs on ${it}, so it updated nothing there by itself and stopped no session. The person can update it from Settings, Machines.`
    case 'no_previous':
      return `There is no earlier version installed on ${it} to go back to; an update puts the one it replaces there.`
    case 'crosses_mail_switch':
      return `${it} cannot go back to Centralu ${shownVersion(why.to)}: since ${shownVersion(why.from)} its mail is kept in a form ${shownVersion(why.to)} cannot read, so mail waiting there would never arrive. Update it instead.`
    case 'nothing_installed':
      return `Nothing this computer installed is on ${it}, so there is nothing to uninstall.`
    case 'no_shell':
      return `This computer has no shell on ${it} (it is linked by a command of its own), so nothing was changed there.`
    case 'cannot_install':
      return `This computer cannot install on ${it}.`
    case 'dev_build':
      return `This computer runs a development build, which is not published, so it installs nothing on ${it}. The person can install the latest release there: ${why.install}.`
    case 'own_command':
      return `${it} runs a command of its own in place of centralu, so this computer does not install, update or remove Centralu there. The person can clear that command in Settings, Machines.`
    case 'update_cancelled':
      return `The person cancelled the update of ${it} while it waited for the sessions there to finish; nothing was switched.`
    case 'update_ended':
      return `The update of ${it} ended while it waited for the sessions there to finish (the machine was removed, or Centralu here stopped); nothing was switched.`
    case 'switch_running':
      return `An update of ${it} started from ${why.by ?? 'another computer'} at ${clock(why.startedAt)} is still running there, so this one did not start; try again once it ends.`
    case 'no_switch':
      return `Neither Centralu version this would switch between on ${it} can switch itself over, so nothing was switched. Instead: ${call('centralu', 'install_machine', { machine: m?.name ?? FILL, action: 'update' })} to a newer version first.`
    case 'no_answer':
      return `${it} did not answer within ${durationText(why.within)}; nothing was changed.`
    case 'stop_no_answer':
      return `Stopping Centralu on ${it} gave no answer${theirs(why.cause, why.exit)}.`
    case 'not_stopped':
      return `Centralu on ${it} could not be stopped${why.cause ? `: ${quotedWhy(why.cause)}` : ''}.`
    case 'update_not_taken':
      return `${it} did not take the update${why.cause ? `: ${quotedWhy(why.cause)}` : ''}; nothing was switched.`
    case 'handover_no_answer':
      return `Handing the update to ${it} gave no answer${theirs(why.cause, why.exit)}; nothing was switched.`
    case 'placed_unknown':
      return `The install on ${it} did not say which version it placed; the Centralu there may predate updates from this computer, so nothing was switched.`
    case 'update_unfollowed':
      return `This computer could not follow the update of ${it} to its end; list_machines says how it ended once ${it} is reached again.`
    case 'switch_failed':
      return switchWhy(it, why)
    case 'autostart_no_answer':
      return `Centralu on ${it} gave no answer about starting at boot${theirs(why.cause, why.exit)}.`
    case 'autostart_failed':
      return `Centralu on ${it} ${AUTOSTART_FAILED[why.action]}${why.cause ? `: ${quotedWhy(why.cause)}` : ''}.`
    case 'install_no_check':
      return `${it} did not answer the install check, so nothing was installed.`
    case 'install_stopped':
      return `Installing on ${it} stopped without saying why${theirs(why.cause, why.exit)}.`
    case 'install_unexpected':
      return `Installing on ${it} answered something unexpected: ${quotedWhy(why.answer)}.`
    case 'registry_unreachable':
      return `This computer could not reach the npm registry (${why.origin}): ${quotedWhy(why.cause)}. Nothing was installed; try again once its network is back.`
    case 'registry_status':
      return `The npm registry answered ${why.status} for ${plainQuoted(why.url, Infinity)}, so nothing was installed.`
    case 'registry_signature':
      return `The npm registry's signature on ${plainQuoted(why.package)} does not check out, so nothing was installed.`
    case 'connection_format':
      return `${it} answered in connection format ${why.format}, which this computer does not read${theirs(why.cause, why.exit)}; update Centralu on this computer.`
    case 'connection_incomplete':
      return `${it} answered with an incomplete connection line${theirs(why.cause, why.exit)}.`
    case 'no_connection_line':
      return `${it} printed no connection line${theirs(why.cause, why.exit)}; its Centralu may predate ${plainQuoted(why.serve, Infinity)} (the person updates it there: ${plainQuoted(why.install, Infinity)}).`
    case 'start_unsaid':
      return `${it} did not say whether Centralu started there${theirs(why.cause, why.exit)}.`
    case 'not_installed':
      return `Centralu is not installed on ${it}: install_machine installs it, or the person runs ${plainQuoted(why.install, Infinity)} there, then ${plainQuoted(why.serve, Infinity)} once.`
    case 'input_not_reaching':
      return `PowerShell on ${it} did not read a step's input, sent twice, so the step did not run.`
    case 'ended_before_serving':
      return `The ssh session that runs Centralu on ${it} ended before Centralu answered.`
    case 'not_serving':
      return `Centralu on ${it} did not start answering within ${durationText(why.within)}.`
    case 'link_closed':
      return `The link to ${it} was closed on this computer while it was under way.`
    case 'bad_distro':
      return `${plainQuoted(why.distro)} is not a WSL distro name Centralu can use (letters, digits, '.', '_' and '-'), so nothing was linked.`
    case 'unlinked':
      return `No linked machine has the id ${why.machine} any more; list_machines shows them. Nothing was done.`
    case 'not_found':
      return `${it} has no such session or project any more. Nothing was done.`
    case 'other':
      return `${it} refused it (${why.word}).`
    case 'failed':
      return `${m ? `${it} could not do it` : 'It could not be done'}: ${withoutStop(why.cause)}.`
  }
}
