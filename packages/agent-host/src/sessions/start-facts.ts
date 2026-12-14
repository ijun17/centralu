import { errorMessage } from '@cc/protocol'
import { z } from 'zod'
import type { PermissionPreset } from '@cc/protocol'
import type { AcrossFact } from '../kernel/across-fact.js'

export type CannotCopy = 'not_git' | 'no_origin' | 'local_origin'

export type Started = { session: { id: string; name: string }; taskMail: string; project: string | null; machine: string | null; worktree: boolean; note?: string; top?: boolean }

export type LevelHeld = { level: number | null; allowed: number }

export type StartTexts = {
  levelHeld(fact: LevelHeld): string
  askerGone: string
  notGitRepo: string
  badBranch(asked: string): string
  noModel(tool: string, asked: string, models: readonly string[]): string
  noEffort(model: string, asked: string, efforts: readonly string[]): string
  startWithoutIt: string
  choiceUnchecked(fact: { tool: string; model?: string; effort?: string; why: 'late' | 'empty' | 'stale' }, remedy: string): string
  startProjectGone(elsewhere: boolean): string
  startNoWorktree: string
  startNoTool(tool: string, installed: readonly string[]): string
  startCannotOutside(label: string, tool: string, can: readonly string[]): string
  startOtherTool(error: string, others: readonly string[], assistant: boolean): string
  startSettingRemedy(difficulty: string): string
  startSettingRefused(error: string, difficulty: string): string
  startCannotTake(label: string, detail: string): string
  noSessionCreated: string
  couldNotStart(fact: StartFailed): string
  worktreeSetup(problems: readonly string[]): string
}

export function taskMailOf(r: { taskMail?: string }): string {
  if (!r.taskMail) throw new Error('a start that worked has no task mail')
  return r.taskMail
}

const LeftBehind = z.object({ what: z.enum(['worktree', 'branch']), name: z.string(), cause: z.string() })
export type LeftBehind = z.infer<typeof LeftBehind>

const StartFailed = z.object({ step: z.enum(['worktree', 'worktree_setup', 'start', 'quitting']), cause: z.string(), left: z.array(LeftBehind) })
export type StartFailed = z.infer<typeof StartFailed>

export function startFailedOf(e: unknown): StartFailed {
  const data = StartFailed.safeParse(Reflect.get(Object(e), 'data'))
  return data.success ? data.data : { step: 'start', cause: errorMessage(e), left: [] }
}

export const leftText = (left: readonly LeftBehind[]): string => left.map((l) => `${l.what} ${l.name} was left: ${l.cause}`).join('; ')

export type AutoThere = { auto: true } | { auto: false; withheld: 'machine_off' }

export type RemoteStartTexts = {
  legacy(lost: readonly { name: string; machine: string; sessionId: string; owed: boolean; held: number }[]): string
  machineNeedsProject(assistant: boolean): string
  noLinks: string
  noMachineNamed(machine: string): string
  noMail(machine: string): string
  notMade(tool: string, machine: string, said: AcrossFact): string
  notStarted(machine: string, said: AcrossFact): string
  madeAbove(o: { machine: string; name: string; now: PermissionPreset; preset: PermissionPreset; kept?: AcrossFact }): string
  modelUnchecked(machine: string, model?: string, effort?: string): string
  lspNotPassed(machine: string): string
  autoNote(machine: string, there: AutoThere): string
  machinePicks(machine: string): string
  cannotCopy(machine: string, why: CannotCopy): string
  older(machine: string): string
  cloneFailed(machine: string, key: string, cause: string): string
  placeNote(key: string, branch: string, base: string): string
  away(machine: string, said: AcrossFact): string
  taskRefused(said: AcrossFact): string
}
