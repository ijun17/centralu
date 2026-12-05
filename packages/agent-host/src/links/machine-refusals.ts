import { z } from 'zod'
import { failureOf, refusedWith, type OtherFailure } from '../rpc-error.js'

/*
 * Why a linked machine's install, update, rollback, uninstall, start at boot or Disconnect was not done, as a fact (design §10):
 * links/ throws the window's sentence with it (`refusedWith`), and the machine commands word it (`MACHINE_TEXTS.refused`).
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
  z.object({ reason: z.literal('bad_distro'), distro: z.string() }),
  z.object({ reason: z.literal('unlinked'), machine: z.string() }),
])

export type MachineRefusal = z.infer<typeof Known>
export type MachineFailure = MachineRefusal | OtherFailure

export const machineRefusal = (sentence: string, fact: MachineRefusal) => refusedWith(sentence, fact)

/** What a machine operation that threw says, as its fact */
export const machineFailureOf = (e: unknown): MachineFailure => failureOf(Known, e)
