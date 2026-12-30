import { test, expect, type Page } from '@playwright/test'
import { newSession, setup, unstar } from './fixtures/control.js'
import { screenshots } from './fixtures/screenshots.js'

async function answeredSession(page: Page, projectName: string, prompt: string): Promise<string> {
  const id = await newSession(page, projectName, prompt)
  await unstar(page, id)
  await page.evaluate((sid: string) => {
    const m = (window as any).__mock
    m.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: 'noted — the answer is forty-two' })
    m.emit({ type: 'turn_complete', sessionId: sid })
  }, id)
  await expect(page.getByTestId('chat-stream')).toContainText('forty-two')
  return id
}

async function deleteSession(page: Page, id: string) {
  await page.getByTestId(`session-menu-${id}`).click()
  await expect(page.getByTestId(`delete-session-${id}`)).toHaveText('Archive session…')
  await page.getByTestId(`delete-session-${id}`).click()
  await expect(page.getByTestId('confirm-delete').getByRole('dialog', { name: 'Archive this session?' })).toBeVisible()
  await expect(page.getByTestId(`session-row-${id}`)).toBeVisible()
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId(`session-row-${id}`)).toHaveCount(0)
}

async function openArchive(page: Page) {
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId('settings-tab-archive').click()
  await expect(page.getByTestId('settings-trash')).toBeVisible()
}

test('a deleted session waits in the session archive, reads there, and is deleted for good only from there', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await answeredSession(page, 'alpha', 'what is the answer')

  await page.getByTestId(`session-menu-${id}`).click()
  await page.getByTestId(`delete-session-${id}`).click()
  await expect(page.getByTestId('confirm-delete')).toContainText('Archive this session?')
  await expect(page.getByTestId('delete-trash-note')).toContainText('Settings → Archive reads it or deletes it for good')
  await expect(page.getByTestId('confirm-delete-yes')).toHaveText('Archive')
  await expect(page.getByTestId('delete-external-toggle').locator('input')).toBeChecked()
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId(`session-row-${id}`)).toHaveCount(0)
  await expect(page.getByTestId('toast')).toContainText('Archived')
  await expect(page.getByTestId('toast-action')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__mock.externallyDeleted)).toEqual([])
  expect(await page.evaluate((sid: string) => (window as any).__mock.trashBin.get(sid)?.removeExternal, id)).toBe(true)

  await openArchive(page)
  await expect(page.getByTestId('trash-total')).toContainText('1 session ·')
  const row = page.getByTestId(`trash-row-${id}`)
  await expect(row).toContainText('what is the answer')
  await expect(page.getByTestId(`trash-project-${id}`)).toHaveText('alpha')
  await expect(page.getByTestId(`trash-holds-${id}`)).toContainText('2 messages')
  await expect(page.getByTestId(`trash-holds-${id}`)).toContainText('conversation file goes too')

  await page.getByTestId(`trash-read-${id}`).click()
  await expect(page.getByTestId('trash-reader-messages')).toContainText('what is the answer')
  await expect(page.getByTestId('trash-reader-messages')).toContainText('the answer is forty-two')
  await page.getByTestId('trash-reader-back').click()
  await expect(row.getByRole('button', { name: 'Restore' })).toHaveCount(0)

  await page.getByTestId(`trash-purge-${id}`).click()
  await expect(page.getByTestId('trash-confirm')).toContainText('This cannot be undone')
  await expect(page.getByTestId('trash-confirm')).toContainText('the tool’s conversation file')
  await page.getByTestId('trash-confirm-yes').click()
  await expect(page.getByTestId('trash-list-empty')).toBeVisible()
  await expect(page.getByTestId('trash-total')).toContainText('0 sessions')
  expect(await page.evaluate(() => (window as any).__mock.externallyDeleted)).toEqual([id])
})

test('an idle session asks first, Cancel archives nothing, and Archive moves it with no action on its toast; a busy one asks too', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await answeredSession(page, 'alpha', 'what is the answer')
  const busy = await answeredSession(page, 'alpha', 'a second question')
  await page.getByTestId(`session-menu-${id}`).click()
  await page.getByTestId(`delete-session-${id}`).click()
  await expect(page.getByTestId('confirm-delete')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByTestId('confirm-delete')).toHaveCount(0)
  await expect(page.getByTestId(`session-row-${id}`)).toBeVisible()
  expect(await page.evaluate(() => (window as any).__mock.trashBin.size)).toBe(0)
  await expect(page.getByTestId('toast')).toHaveCount(0)

  await deleteSession(page, id)
  await expect(page.getByTestId('toast')).toContainText('Archived')
  await expect(page.getByTestId('toast-action')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__mock.trashBin.size)).toBe(1)

  await page.evaluate((sid: string) => (window as any).__mock.emit({ type: 'state_change', sessionId: sid, state: 'working' }), busy)
  await page.getByTestId(`session-menu-${busy}`).click()
  await expect(page.getByTestId(`delete-session-${busy}`)).toHaveText('Archive session…')
  await page.getByTestId(`delete-session-${busy}`).click()
  await expect(page.getByTestId('confirm-delete')).toContainText('Archive this session?')
  await expect(page.getByTestId(`session-row-${busy}`)).toBeVisible()
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId(`session-row-${busy}`)).toHaveCount(0)
  await expect(page.getByTestId('confirm-delete')).toHaveCount(0)
  await expect(page.getByTestId('delete-losses')).toHaveCount(0)
})

test('a session the host says would lose something shows it as the dialog opens, and one Archive moves it; Cancel archives nothing', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await answeredSession(page, 'alpha', 'what is the answer')
  await page.evaluate((sid: string) => ((window as any).__mock.store.sessions.get(sid).askedBy = 'an-agent'), id)
  await page.getByTestId(`session-menu-${id}`).click()
  await page.getByTestId(`delete-session-${id}`).click()
  await expect(page.getByTestId('confirm-delete')).toBeVisible()
  await expect(page.getByTestId('delete-losses')).toContainText('owes it a report')
  await expect(page.getByTestId('delete-losses')).toContainText('Archiving it drops these:')
  expect(await page.evaluate(() => (window as any).__mock.trashBin.size)).toBe(0)
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByTestId('confirm-delete')).toHaveCount(0)
  await expect(page.getByTestId(`session-row-${id}`)).toBeVisible()
  expect(await page.evaluate(() => (window as any).__mock.trashBin.size)).toBe(0)

  await page.getByTestId(`session-menu-${id}`).click()
  await page.getByTestId(`delete-session-${id}`).click()
  await expect(page.getByTestId('delete-losses')).toBeVisible()
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId(`session-row-${id}`)).toHaveCount(0)
  await expect(page.getByTestId('toast-action')).toHaveCount(0)
  expect(await page.evaluate((sid: string) => (window as any).__mock.trashBin.get(sid)?.removeExternal, id)).toBe(true)
})

test('with the worktree box ticked the losses show all the same, and one Archive moves the session with its worktree; the unticked file stays at purge', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await answeredSession(page, 'alpha', 'what is the answer')
  await page.evaluate((sid: string) => ((window as any).__mock.store.sessions.get(sid).askedBy = 'an-agent'), id)
  await page.evaluate((sid: string) => {
    const m = (window as any).__mock
    m.store.sessions.get(sid).worktree = { path: '/tmp/alpha-wt', branch: 'feat/x' }
    ;(window as any).__store.setState((st: any) => ({ sessions: { ...st.sessions, [sid]: { ...st.sessions[sid], worktree: { path: '/tmp/alpha-wt', branch: 'feat/x' } } } }))
  }, id)
  await page.getByTestId(`session-menu-${id}`).click()
  await page.getByTestId(`delete-session-${id}`).click()
  await expect(page.getByTestId('delete-losses')).toContainText('owes it a report')
  await expect(page.getByTestId('delete-worktree-toggle')).toBeChecked()
  await expect(page.getByTestId('delete-losses')).toContainText('owes it a report')
  await page.getByTestId('delete-external-toggle').locator('input').uncheck()
  expect(await page.evaluate(() => (window as any).__mock.trashBin.size)).toBe(0)
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId(`session-row-${id}`)).toHaveCount(0)
  await expect(page.getByTestId('toast')).toContainText('and deleted its worktree.')
  expect(await page.evaluate((sid: string) => (window as any).__mock.trashBin.get(sid), id)).toMatchObject({ session: { worktree: null }, removeExternal: false })
  await openArchive(page)
  await page.getByTestId(`trash-purge-${id}`).click()
  await page.getByTestId('trash-confirm-yes').click()
  await expect(page.getByTestId('trash-list-empty')).toBeVisible()
  expect(await page.evaluate(() => (window as any).__mock.externallyDeleted)).toEqual([])
})

test('a loss that appears after the dialog opened is shown at Archive, which moves nothing; the next Archive moves it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await answeredSession(page, 'alpha', 'what is the answer')
  await page.evaluate(() => {
    ;(window as any).__mock.agents.archiveLosses = async () => ({ asks: [] })
  })
  await page.evaluate((sid: string) => ((window as any).__mock.store.sessions.get(sid).askedBy = 'an-agent'), id)
  await page.getByTestId(`session-menu-${id}`).click()
  await page.getByTestId(`delete-session-${id}`).click()
  await expect(page.getByTestId('confirm-delete')).toBeVisible()
  await expect(page.getByTestId('delete-losses')).toHaveCount(0)
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId('delete-losses')).toContainText('owes it a report')
  await expect(page.getByTestId(`session-row-${id}`)).toBeVisible()
  expect(await page.evaluate(() => (window as any).__mock.trashBin.size)).toBe(0)
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId(`session-row-${id}`)).toHaveCount(0)
})

test('a dialog put away while the losses are being read moves nothing, also with the worktree box ticked', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await answeredSession(page, 'alpha', 'what is the answer')
  await page.evaluate((sid: string) => {
    const m = (window as any).__mock
    m.store.sessions.get(sid).worktree = { path: '/tmp/alpha-wt', branch: 'feat/x' }
    ;(window as any).__store.setState((st: any) => ({ sessions: { ...st.sessions, [sid]: { ...st.sessions[sid], worktree: { path: '/tmp/alpha-wt', branch: 'feat/x' } } } }))
    const release: (() => void)[] = []
    ;(window as any).__release = () => release.splice(0).forEach((r) => r())
    m.agents.archiveLosses = () => new Promise<{ asks: string[] }>((resolve) => release.push(() => resolve({ asks: [] })))
  }, id)
  await page.getByTestId(`session-menu-${id}`).click()
  await page.getByTestId(`delete-session-${id}`).click()
  await expect(page.getByTestId('delete-worktree-toggle')).toBeChecked()
  await page.getByTestId('confirm-delete-yes').click()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByTestId('confirm-delete')).toHaveCount(0)
  await page.evaluate(() => (window as any).__release())
  await page.waitForTimeout(300)
  await expect(page.getByTestId(`session-row-${id}`)).toBeVisible()
  expect(await page.evaluate(() => (window as any).__mock.trashBin.size)).toBe(0)
})

test('Archive is never held up by the read of the losses', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await answeredSession(page, 'alpha', 'what is the answer')
  await page.evaluate(() => {
    ;(window as any).__mock.agents.archiveLosses = () => new Promise(() => {})
  })
  await page.getByTestId(`session-menu-${id}`).click()
  await page.getByTestId(`delete-session-${id}`).click()
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId(`session-row-${id}`)).toHaveCount(0)
})

for (const reduced of [false, true]) {
  test(`the losses open downward in place (${reduced ? 'no animation under reduced motion' : 'cc-expand'})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
    await setup(page, { projects: ['/tmp/alpha'] })
    const id = await answeredSession(page, 'alpha', 'what is the answer')
    await page.evaluate((sid: string) => ((window as any).__mock.store.sessions.get(sid).askedBy = 'an-agent'), id)
    await page.getByTestId(`session-menu-${id}`).click()
    await page.getByTestId(`delete-session-${id}`).click()
    const box = page.getByTestId('delete-losses')
    await expect(box).toBeVisible()
    const name = () => box.evaluate((el) => getComputedStyle(el.parentElement!.parentElement!).animationName)
    expect(await name()).toBe(reduced ? 'none' : 'cc-expand')
  })
}

test('the file left unticked stays at the first Archive too, and the ticked one goes only at purge', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const keep = await answeredSession(page, 'alpha', 'keep my file')
  await page.getByTestId(`session-menu-${keep}`).click()
  await page.getByTestId(`delete-session-${keep}`).click()
  await page.getByTestId('delete-external-toggle').locator('input').uncheck()
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId(`session-row-${keep}`)).toHaveCount(0)
  expect(await page.evaluate((sid: string) => (window as any).__mock.trashBin.get(sid)?.removeExternal, keep)).toBe(false)
  await openArchive(page)
  await page.getByTestId(`trash-purge-${keep}`).click()
  await page.getByTestId('trash-confirm-yes').click()
  await expect(page.getByTestId('trash-list-empty')).toBeVisible()
  expect(await page.evaluate(() => (window as any).__mock.externallyDeleted)).toEqual([])
})

async function worktreeSession(page: Page, name: string, state: object = {}): Promise<string> {
  const id = await answeredSession(page, 'alpha', name)
  await page.evaluate(([sid, given]) => {
    const m = (window as any).__mock
    const worktree = { path: '/tmp/alpha-wt', branch: 'feat/x' }
    m.store.sessions.get(sid).worktree = worktree
    Object.assign(m, given)
    ;(window as any).__store.setState((st: any) => ({ sessions: { ...st.sessions, [sid]: { ...st.sessions[sid], worktree } } }))
  }, [id, state] as const)
  return id
}
const recordAsked = (page: Page) =>
  page.evaluate(() => {
    const { agents } = (window as any).__mock
    const asked: unknown[] = ((window as any).__asked = [])
    const deleteSession = agents.deleteSession
    agents.deleteSession = (p: unknown) => (asked.push(p), deleteSession(p))
  })
async function openArchiveDialog(page: Page, id: string) {
  await page.getByTestId(`session-menu-${id}`).click()
  await page.getByTestId(`delete-session-${id}`).click()
  await expect(page.getByTestId('confirm-delete')).toBeVisible()
}

test('the worktree box starts unticked when something would be lost, and the dialog names the files and the commits', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await worktreeSession(page, 'unsaved', { mockWorktreeDirty: true, mockWorktree: { commits: { count: 1, on: 'no_branch' } } })
  await openArchiveDialog(page, id)
  await expect(page.getByTestId('worktree-lost')).toHaveText(['Deleting it loses 2 uncommitted changes.', 'Deleting it loses 1 commit on no branch.'])
  await expect(page.getByTestId('delete-worktree-toggle')).not.toBeChecked()
  await screenshots(page, 'archive-worktree-unsaved')
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId(`session-row-${id}`)).toHaveCount(0)
  expect(await page.evaluate((sid: string) => (window as any).__mock.trashBin.get(sid).session.worktree, id)).toEqual({ path: '/tmp/alpha-wt', branch: 'feat/x' })
})

test('a file that appears after the dialog opened is named at Archive, which moves nothing and no longer deletes the worktree unasked', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await worktreeSession(page, 'changes late')
  await openArchiveDialog(page, id)
  await expect(page.getByTestId('delete-worktree-toggle')).toBeChecked()
  await screenshots(page, 'archive-worktree-clean')
  await page.evaluate(() => ((window as any).__mock.mockWorktreeDirty = true))
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId('worktree-lost')).toHaveText('Deleting it loses 2 uncommitted changes.')
  await expect(page.getByTestId('delete-worktree-toggle')).not.toBeChecked()
  expect(await page.evaluate(() => (window as any).__mock.trashBin.size)).toBe(0)
  await recordAsked(page)
  await page.getByTestId('delete-worktree-toggle').check()
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId('toast')).toContainText('and deleted its worktree.')
  expect(await page.evaluate(() => (window as any).__asked)).toEqual([{ sessionId: id, worktree: 'delete', deleteWorktree: true, deleteExternal: true }])
})

test('a ticked box whose dialog showed nothing to lose asks for no more than that: what comes later keeps the worktree', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await worktreeSession(page, 'clean')
  await openArchiveDialog(page, id)
  await expect(page.getByTestId('delete-worktree-toggle')).toBeChecked()
  await recordAsked(page)
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId('toast')).toContainText('and deleted its worktree.')
  expect(await page.evaluate(() => (window as any).__asked)).toEqual([{ sessionId: id, deleteWorktree: true, deleteExternal: true }])
})

test('a worktree somebody else works in has no box, only who', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await worktreeSession(page, 'shared', { mockWorktree: { stays: 'it is in use by “helper”' } })
  await openArchiveDialog(page, id)
  await expect(page.getByTestId('worktree-stays')).toHaveText('The worktree stays: it is in use by “helper”.')
  await expect(page.getByTestId('delete-worktree-toggle')).toHaveCount(0)
})

test('a worktree that stayed is deleted from its archive entry, after a question that counts what is in it, also what came since', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await worktreeSession(page, 'kept')
  await openArchiveDialog(page, id)
  await page.getByTestId('delete-worktree-toggle').uncheck()
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId(`session-row-${id}`)).toHaveCount(0)
  await openArchive(page)
  await expect(page.getByTestId(`trash-holds-${id}`)).toContainText('its worktree is at /tmp/alpha-wt')
  await screenshots(page, 'archive-entry')
  await page.getByTestId(`trash-worktree-${id}`).click()
  await expect(page.getByTestId('worktree-confirm')).toContainText('Delete the worktree at /tmp/alpha-wt? This cannot be undone.')
  await page.evaluate(() => ((window as any).__mock.mockWorktreeDirty = true))
  await page.getByTestId('worktree-confirm-yes').click()
  await expect(page.getByTestId('worktree-confirm')).toContainText('Delete the worktree at /tmp/alpha-wt? Deleting it loses 2 uncommitted changes. This cannot be undone.')
  await screenshots(page, 'archive-entry-question')
  await page.getByTestId('worktree-confirm-yes').click()
  await expect(page.getByTestId(`trash-worktree-${id}`)).toHaveCount(0)
  await expect(page.getByTestId(`trash-row-${id}`)).toBeVisible()
})

test('deleting all archived sessions leaves one that was archived after the list was read, and names one that cannot go', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const [listed, stays, late] = [await answeredSession(page, 'alpha', 'listed'), await answeredSession(page, 'alpha', 'has unsaved work'), await answeredSession(page, 'alpha', 'archived later')]
  await deleteSession(page, listed)
  await deleteSession(page, stays)
  await openArchive(page)
  await page.getByTestId('trash-empty').click()
  await expect(page.getByTestId('trash-confirm')).toContainText('Delete all 2 for good?')
  await page.evaluate(async ([sid, unsaved]) => {
    const m = (window as any).__mock
    await m.agents.deleteSession({ sessionId: sid })
    const purge = m.trash.purge
    m.trash.purge = async (p: { sessionId: string }) => {
      if (p.sessionId === unsaved) throw new Error('it holds 1 uncommitted file')
      return purge(p)
    }
  }, [late, stays] as const)
  await page.getByTestId('trash-confirm-yes').click()
  await expect(page.getByTestId('trash-empty-report')).toContainText('1 stayed in the session archive: ')
  await expect(page.getByTestId('trash-empty-report')).toContainText('it holds 1 uncommitted file')
  await expect(page.getByTestId(`trash-row-${late}`)).toBeVisible()
  await expect(page.getByTestId(`trash-row-${listed}`)).toHaveCount(0)
})

test('deleting all archived sessions asks once and deletes every session in it for good', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const a = await answeredSession(page, 'alpha', 'first to go')
  const b = await answeredSession(page, 'alpha', 'second to go')
  await deleteSession(page, a)
  await deleteSession(page, b)

  await openArchive(page)
  await expect(page.getByTestId('trash-total')).toContainText('2 sessions')
  await page.getByTestId('trash-empty').click()
  await expect(page.getByTestId('trash-confirm')).toContainText('Delete all 2 for good?')
  await page.getByTestId('trash-confirm-yes').click()
  await expect(page.getByTestId('trash-list-empty')).toBeVisible()
  await expect(page.getByTestId('trash-empty')).toBeDisabled()
  expect(await page.evaluate(() => (window as any).__mock.trashBin.size)).toBe(0)
})

test('a deleted project sends its sessions to the session archive', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await answeredSession(page, 'alpha', 'survives the project')

  await page.getByTestId('project-menu-alpha').click()
  await page.getByTestId('delete-project-alpha').click()
  await expect(page.getByTestId('delete-project-note')).toContainText('Its sessions go to Centralu’s session archive')
  await page.getByTestId('delete-project-name-input').fill('alpha')
  await page.getByTestId('delete-project-confirm').click()
  await expect(page.getByTestId('project-alpha')).toHaveCount(0)

  await openArchive(page)
  await expect(page.getByTestId(`trash-project-${id}`)).toHaveText('alpha (project deleted)')
  await expect(page.getByTestId(`trash-holds-${id}`)).toContainText('conversation file stays')
})

test('the records of finished app-agent runs are listed by app, read, and deleted for good from the session archive', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const mock = (window as any).__mock
    const project = mock.projectsList[0]
    const msg = (seq: number, role: string, kind: string, payload: unknown) => ({ sessionId: 's-gone', seq, role, kind, payload, ts: 1 })
    for (const [runId, ask, at] of [['run_a', 'Summarize the notes', 2], ['run_b', 'List the open tasks', 3]] as const) {
      mock.keepRun({
        run: { runId, app: { id: 'notes', name: 'Notes', projectId: project.id, projectName: 'alpha' }, sessionName: `Notes · agent 10:0${at}`,
          tool: 'claude', status: 'ok', startedAt: Date.now(), keptAt: at, durationMs: 4000, tokens: { input: 1200, output: 80 } },
        request: ask,
        answer: `Answer to: ${ask}`,
        messages: [msg(1, 'user', 'text', { text: ask }), msg(2, 'assistant', 'tool_call', { callId: 'c1', summary: { tool: 'Read', title: 'Read notes.md', readOnly: true, paths: [] } }),
          msg(3, 'assistant', 'text', { text: `Answer to: ${ask}` })],
      })
    }
  })
  await openArchive(page)
  await expect(page.getByTestId('trash-total')).toContainText('0 sessions · 2 mini app runs')
  const group = page.getByTestId(`trash-runs-app-${await page.evaluate(() => (window as any).__mock.projectsList[0].id)}/notes`)
  await expect(group).toContainText('Notes')
  await expect(group).toContainText('2 runs')
  await expect(page.getByTestId('trash-run-request-run_a')).toHaveText('Summarize the notes')

  await page.getByTestId('trash-run-read-run_a').click()
  await expect(page.getByTestId('trash-run-asked')).toHaveText('Summarize the notes')
  await expect(page.getByTestId('trash-run-answer')).toContainText('Answer to: Summarize the notes')
  await expect(page.getByTestId('trash-reader-messages')).toContainText('Read notes.md')
  await page.getByTestId('trash-reader-back').click()

  await page.getByTestId('trash-run-purge-run_a').click()
  await expect(page.getByTestId('trash-confirm')).toContainText('This cannot be undone')
  await page.getByTestId('trash-confirm-yes').click()
  await expect(page.getByTestId('trash-run-run_a')).toHaveCount(0)
  await expect(page.getByTestId('trash-total')).toContainText('1 mini app run')
  await page.getByTestId('trash-empty').click()
  await page.getByTestId('trash-confirm-yes').click()
  await expect(page.getByTestId('trash-list-empty')).toBeVisible()
  expect(await page.evaluate(() => (window as any).__mock.keptRuns.size)).toBe(0)
})

test('an archive that could not be read says so and offers a retry, instead of loading for good', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await answeredSession(page, 'alpha', 'what is the answer')
  await deleteSession(page, id)
  await page.evaluate(() => {
    const mock = (window as any).__mock
    mock.realTrashList = mock.trash.list
    mock.trash.list = async () => {
      throw new Error('the host went away')
    }
  })
  await openArchive(page)
  await expect(page.getByTestId('trash-load-error')).toContainText('Could not read the archive: the host went away')
  await expect(page.getByTestId('trash-total')).not.toContainText('Loading')

  await page.evaluate(() => {
    const mock = (window as any).__mock
    mock.trash.list = mock.realTrashList
  })
  await page.getByTestId('trash-load-error-retry').click()
  await expect(page.getByTestId('trash-total')).toContainText('1 session ·')
  await expect(page.getByTestId('trash-load-error')).toHaveCount(0)
  await expect(page.getByTestId(`trash-row-${id}`)).toBeVisible()
})

async function archivedLongSession(page: Page, count: number): Promise<string> {
  const id = await answeredSession(page, 'alpha', 'a long one')
  await deleteSession(page, id)
  await page.evaluate(
    ([sid, n]) => {
      const bin = (window as any).__mock.trashBin.get(sid)
      bin.messages = Array.from({ length: n as number }, (_, i) => ({
        sessionId: sid, seq: i + 1, role: 'user', kind: 'text', payload: { text: `said ${i + 1}.` }, ts: 1,
      }))
    },
    [id, count] as const,
  )
  return id
}

test('pressing "Load earlier messages" twice in a row reads one page and shows each message once', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await archivedLongSession(page, 450)
  await page.evaluate(() => {
    const mock = (window as any).__mock
    const read = mock.trash.read
    mock.readsBefore = []
    mock.trash.read = async ({ sessionId, limit, beforeSeq }: { sessionId: string; limit: number; beforeSeq?: number }) => {
      mock.readsBefore.push(beforeSeq ?? null)
      await new Promise((r) => setTimeout(r, 300))
      return read({ sessionId, limit, beforeSeq })
    }
  })
  await openArchive(page)
  await page.getByTestId(`trash-read-${id}`).click()
  const older = page.getByTestId('trash-reader-older')
  await expect(older).toBeVisible()
  const messages = page.getByTestId('trash-reader-messages')
  await expect(messages.getByText('said 450.', { exact: true })).toBeVisible()

  await older.dblclick()
  await expect(messages.getByText('said 51.', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => (window as any).__mock.readsBefore)).toEqual([null, 251])
  await expect(messages.getByText('said 100.', { exact: true })).toHaveCount(1)
  await expect(messages.getByText('said 251.', { exact: true })).toHaveCount(1)
  await expect(messages.locator('li')).toHaveCount(400)
})

test('an earlier page that overlaps what is shown does not draw a message twice', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await archivedLongSession(page, 450)
  await page.evaluate(() => {
    const mock = (window as any).__mock
    const read = mock.trash.read
    mock.trash.read = async ({ sessionId, limit, beforeSeq }: { sessionId: string; limit: number; beforeSeq?: number }) =>
      read({ sessionId, limit, beforeSeq: beforeSeq === undefined ? undefined : beforeSeq + 5 })
  })
  await openArchive(page)
  await page.getByTestId(`trash-read-${id}`).click()
  const messages = page.getByTestId('trash-reader-messages')
  await expect(messages.getByText('said 450.', { exact: true })).toBeVisible()
  await page.getByTestId('trash-reader-older').click()
  await expect(messages.getByText('said 56.', { exact: true })).toBeVisible()
  await expect(messages.getByText('said 253.', { exact: true })).toHaveCount(1)
  await expect(messages.locator('li')).toHaveCount(395)
})

test('"Delete all archived sessions" and a "Delete for good" of subagent steps or mini app runs are never open together', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sessionId = await newSession(page, 'alpha', 'look into the boundaries test')
  await page.evaluate((sid: string) => {
    const mock = (window as any).__mock
    mock.emit({ type: 'tool_call', sessionId: sid, callId: 'toolu_agent', summary: { tool: 'Agent', title: 'Research', paths: [] } })
    mock.emit({
      type: 'subagent_event', sessionId: sid, parentCallId: 'toolu_agent',
      step: { sessionId: sid, type: 'message_delta', role: 'assistant', text: 'The boundaries test holds.' },
    })
    mock.emit({ type: 'turn_complete', sessionId: sid })
    const project = mock.projectsList[0]
    mock.keepRun({
      run: { runId: 'run_a', app: { id: 'notes', name: 'Notes', projectId: project.id, projectName: 'alpha' }, sessionName: 'Notes · agent',
        tool: 'claude', status: 'ok', startedAt: Date.now(), keptAt: 2, durationMs: 4000, tokens: { input: 1, output: 1 } },
      request: 'Summarize the notes', answer: 'Done',
      messages: [{ sessionId: 's-gone', seq: 1, role: 'user', kind: 'text', payload: { text: 'Summarize the notes' }, ts: 1 }],
    })
  }, sessionId)
  await openArchive(page)
  await page.getByTestId(`subagent-steps-move-${sessionId}`).click()
  await expect(page.getByTestId(`trash-steps-row-${sessionId}`)).toBeVisible()

  const confirm = page.getByTestId('trash-confirm')
  await page.getByTestId(`trash-steps-purge-${sessionId}`).click()
  await expect(confirm).toContainText('subagent steps of')
  await page.getByTestId('trash-empty').click()
  await expect(confirm).toHaveCount(1)
  await expect(confirm).toContainText('Delete all 2 for good?')

  await page.getByTestId('trash-run-purge-run_a').click()
  await expect(confirm).toHaveCount(1)
  await expect(confirm).toContainText('Delete this run of Notes for good?')

  await page.getByTestId(`trash-steps-purge-${sessionId}`).click()
  await expect(confirm).toHaveCount(1)
  await expect(confirm).toContainText('subagent steps of')
})
