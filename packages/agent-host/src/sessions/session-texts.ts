import type { MovedChild } from './handoff-children.js'

// The sessions module's notes and notices that are no tool's answer, as facts the MCP module words (design §10, `SESSION_TEXTS`)

/** A read stopped at its budget with `count` lines of one side not shown; `seq`: where the read that goes on starts */
export type ReadStopped = { budget: number; count: number; side: 'older' | 'newer'; seq: number; viaHub: boolean }

/** A session whose turn ended while background work it runs goes on, by the work's names */
export type WorkRunning = { name: string; sessionId: string; all: string; stoppable: string | null; other: string | null }

export type SessionTexts = {
  /** A line a read cut: the read that goes on from character `offset` of the line at `seq` */
  lineReadOn(seq: number, offset: number): string
  lineShown(start: number, end: number, total: number): string
  readStopped(fact: ReadStopped): string
  /** The same note for a linked machine from before the budget, whose lines carry no seq */
  machineReadStopped(fact: Omit<ReadStopped, 'seq' | 'viaHub'>): string
  /** A handoff note's lineage line, nearest first; '' for none */
  lineage(ids: readonly string[]): string
  /** The section a handoff note opens with for the work that moved */
  movedWork(moved: readonly MovedChild[]): string
  movedLabel(c: MovedChild): string
  /** What the Assistant reads in place of another session's message */
  sessionMessage(from: { sessionId: string; name: string }): string
  /** The line an Assistant that had root apps attached reads once */
  rootApps: string
  /** Why a worktree child is not cleaned up while its background work runs */
  workRunning(fact: WorkRunning): string
}
