import { expect, test, type Page } from '@playwright/test'
import { analyse, budgetBreaches, type Access, type Budget, type Hand, type PendingTask, type Point, type TaskResult } from './klm.js'
import { Recorder } from './recorder.js'

export type UxTask = {
  id: string
  task: string
  path: TaskResult['path']
  hand?: Hand
  pointer?: Point
  start: (page: Page) => Promise<void>
  run: (u: Recorder, page: Page) => Promise<void>
  goal: (page: Page) => Promise<void>
  notes?: string[]
} & ({ access: Extract<Access, 'discoverable'>; budget: Budget } | { access: Extract<Access, 'shortcut'>; budget?: never })

export const UX_ATTACHMENT = 'ux-task'
export const UX_PENDING = 'ux-pending'

export function uxTask(t: UxTask): void {
  test(`${t.id}: ${t.task}`, async ({ page }, info) => {
    await t.start(page)
    const u = new Recorder(page)
    await u.begin(t.pointer)
    await t.run(u, page)
    await u.until('goal', () => t.goal(page))
    const base = analyse({ id: t.id, task: t.task, path: t.path, access: t.access, notes: t.notes }, u.steps(), t.hand ?? 'keyboard')
    const result: TaskResult = { ...base, notes: [...base.notes, ...u.warnings], breaches: budgetBreaches(base, t.budget) }
    await info.attach(UX_ATTACHMENT, { body: JSON.stringify(result), contentType: 'application/json' })
    expect(result.breaches, `${t.id} went over its budget; the operators were \`${result.operators}\``).toEqual([])
  })
}

export function uxPending(p: PendingTask): void {
  test(`${p.id}: ${p.task}`, { annotation: { type: UX_PENDING, description: JSON.stringify(p) } }, () => {
    test.skip(true, `waiting on ${p.waitingOn}: ${p.reason}`)
  })
}
