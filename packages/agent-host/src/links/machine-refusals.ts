import { z } from 'zod'
import { failureFactOf, refusedWith, type OtherFailure } from '../rpc-error.js'

/*
 * Why a linked machine's install, update, rollback, uninstall, start at boot, Disconnect or connect was not done, as a fact (design §10):
 * links/ throws the window's sentence with it (`refusedWith`), and the machine commands word it (`MACHINE_TEXTS.refused`), a call that
 * found the machine away its last connect (`AcrossFact` away `attempt`, tools/remote-texts.ts).
 */
const Known = z.discriminatedUnion('reason', [
  z.object({ reason: z.literal('busy'), with: z.string() }),
  z.object({ reason: z.literal('downgrade'), running: z.string(), would: z.string() }),
  /** What runs there cannot be read, and an update nobody approved stops nothing unseen */
  z.object({ reason: z.literal('activity_unknown') }),
  z.object({ reason: z.literal('no_previous') }),
  /** Rolling back from `from` to `to` crosses the mail switch, which would strand the mail waiting there */
  z.object({ reason: z.literal('crosses_mail_switch'), from: z.string(), to: z.string() }),
  z.object({ reason: z.literal('nothing_installed') }),
  /** This computer has no shell there (a link made by a command of its own) */
  z.object({ reason: z.literal('no_shell') }),
  z.object({ reason: z.literal('cannot_install') }),
  /** A development build is not published; `install` is the command that installs the latest release there */
  z.object({ reason: z.literal('dev_build'), install: z.string() }),
  z.object({ reason: z.literal('own_command') }),
  /** The update's wait for the sessions there ended: the person cancelled it, or the machine was removed or the hub stopped */
  z.object({ reason: z.literal('update_cancelled') }),
  z.object({ reason: z.literal('update_ended') }),
  /** An update of the machine started from `by` (a computer's name; null: not said) at `startedAt` is still under way there */
  z.object({ reason: z.literal('switch_running'), by: z.string().nullable(), startedAt: z.number().nullable() }),
  /** Neither version there has the switch a machine runs itself, so an update from this computer cannot hand it over */
  z.object({ reason: z.literal('no_switch') }),
  /** The machine did not answer within `within` milliseconds */
  z.object({ reason: z.literal('no_answer'), within: z.number() }),
  /** Stopping Centralu there gave no answer: the last line it wrote, else its exit code */
  z.object({ reason: z.literal('stop_no_answer'), cause: z.string().nullable(), exit: z.number().nullable() }),
  z.object({ reason: z.literal('not_stopped'), cause: z.string().nullable() }),
  z.object({ reason: z.literal('update_not_taken'), cause: z.string().nullable() }),
  /** Handing the update over gave no answer and the machine shows no switch of it: nothing was switched */
  z.object({ reason: z.literal('handover_no_answer'), cause: z.string().nullable(), exit: z.number().nullable() }),
  /** The install answered without the version it placed: the Centralu there may predate updates from the app */
  z.object({ reason: z.literal('placed_unknown') }),
  /** The switch was not followed to its end in time; how it ended is said once the machine is reached again */
  z.object({ reason: z.literal('update_unfollowed') }),
  /** A switch to `to` that did not go through, as update.ts switchResult reads it there (`back`: the version gone back to; `log`: host.log's end) */
  z.object({
    reason: z.literal('switch_failed'),
    how: z.enum(['interrupted', 'interrupted_before', 'kept', 'did_not_start', 'put_back_failed', 'store_not_copied']),
    to: z.string(),
    back: z.string().nullable(),
    kept: z.string().nullable(),
    cause: z.string().nullable(),
    backRuns: z.boolean(),
    storeRestored: z.boolean(),
    putBackCause: z.string().nullable(),
    stopFailed: z.string().nullable(),
    log: z.string().nullable(),
  }),
  z.object({ reason: z.literal('autostart_no_answer'), cause: z.string().nullable(), exit: z.number().nullable() }),
  z.object({ reason: z.literal('autostart_failed'), action: z.enum(['on', 'off', 'remove', 'status']), cause: z.string().nullable() }),
  z.object({ reason: z.literal('install_no_check') }),
  z.object({ reason: z.literal('install_stopped'), cause: z.string().nullable(), exit: z.number().nullable() }),
  z.object({ reason: z.literal('install_unexpected'), answer: z.string() }),
  z.object({ reason: z.literal('registry_unreachable'), origin: z.string(), cause: z.string() }),
  z.object({ reason: z.literal('registry_status'), status: z.number(), url: z.string() }),
  z.object({ reason: z.literal('registry_signature'), package: z.string() }),
  z.object({ reason: z.literal('bad_distro'), distro: z.string() }),
  /*
   * What links/tunnel.ts reads there to connect: `cause` is the last line Centralu there wrote on stderr, `exit` its exit code
   * (null: not read with the answer). `serve` and `install` are the commands the person runs there, in that shell's terms
   */
  z.object({ reason: z.literal('connection_format'), format: z.number(), cause: z.string().nullable(), exit: z.number().nullable() }),
  z.object({ reason: z.literal('connection_incomplete'), cause: z.string().nullable(), exit: z.number().nullable() }),
  z.object({ reason: z.literal('no_connection_line'), serve: z.string(), install: z.string(), cause: z.string().nullable(), exit: z.number().nullable() }),
  z.object({ reason: z.literal('start_unsaid'), cause: z.string().nullable(), exit: z.number().nullable() }),
  z.object({ reason: z.literal('not_installed'), serve: z.string(), install: z.string() }),
  /** PowerShell there did not read a step's input, sent twice */
  z.object({ reason: z.literal('input_not_reaching') }),
  /** The ssh session that runs a link-bound Centralu there ended before it served */
  z.object({ reason: z.literal('ended_before_serving') }),
  z.object({ reason: z.literal('not_serving'), within: z.number() }),
  /** The link was closed on this computer while the call was under way */
  z.object({ reason: z.literal('link_closed') }),
  z.object({ reason: z.literal('unlinked'), machine: z.string() }),
])

export type MachineRefusal = z.infer<typeof Known>
export type MachineFailure = MachineRefusal | OtherFailure

/** How the attempt to connect a machine that a call waited on stands: still under way, or failed with its fact */
export type ConnectAttempt = { underWay: true } | { failed: MachineFailure }

export const machineRefusal = (sentence: string, fact: MachineRefusal) => refusedWith(sentence, fact)

/** What a machine operation that threw says, as its fact */
export const machineFailureOf = (e: unknown): MachineFailure => failureFactOf(Known, e)
