import { expect, test, type Page } from '@playwright/test'
import { LAYOUTS } from '@cc/protocol/sidebar-layout'
import { newSession, projectIdOf, setup } from './fixtures/control.js'
import { openGrid } from './fixtures/grid-apps.js'
import { screenshots } from './fixtures/screenshots.js'
import { addOn, link } from './fixtures/sidebar-machines.js'

type MockWindow = { __mock: any; __store: any }

const lose = async (page: Page, name: string) =>
  page.evaluate(async (id) => {
    const { __mock, __store } = window as unknown as MockWindow
    for (const s of __mock.heldSessions.values()) if (s.projectId === id) Object.assign(s, { live: false })
    const st = __store.getState()
    __store.setState({ sessions: Object.fromEntries(Object.entries(st.sessions).map(([k, s]) => [k, (s as any).projectId === id ? { ...(s as any), live: false } : s])) })
    __mock.projectsList.find((p: any) => p.id === id).folderMissing = true
    await st.refreshProjects()
  }, await projectIdOf(page, name))

const cannotOpen = (page: Page, id: string, why: 'folder' | 'conversation') =>
  page.evaluate(([sid, w]) => {
    const { __mock, __store } = window as unknown as MockWindow
    __mock.heldSessions.get(sid).live = false
    __mock.cannotOpen.set(sid, w)
    const st = __store.getState()
    __store.setState({ sessions: { ...st.sessions, [sid]: { ...st.sessions[sid], live: false } } })
  }, [id, why] as const)

const pickNext = (page: Page, path: string) => page.evaluate((p) => void ((window as unknown as MockWindow).__mock.nextPickedDirectory = p), path)

const note = (page: Page) => page.getByTestId('dormant-note')

test('A project whose folder is gone says so in the sidebar and in its open sessions, and takes the folder chosen from either (#3331)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const [one, two] = [await newSession(page, 'alpha', 'one'), await newSession(page, 'alpha', 'two')]
  await openGrid(page, [one, two])
  await lose(page, 'alpha')
  await cannotOpen(page, one, 'folder')
  await cannotOpen(page, two, 'folder')

  const box = page.getByTestId('folder-missing-alpha')
  await expect(box).toContainText('Folder not found')
  await expect(box).toContainText('/tmp/alpha was moved, renamed or deleted.')
  await expect(note(page)).toHaveText([/^This project's folder was not found\. Choose where it is now to go on\./, /^This project's folder was not found\./])

  await screenshots(page, 'folder-gone')

  await pickNext(page, '/tmp/gamma')
  await note(page).first().getByTestId('choose-folder').click()

  await expect(page.getByTestId('project-gamma')).toBeVisible()
  await expect(page.getByTestId(/^folder-missing-/)).toHaveCount(0)
  await expect(note(page)).toHaveText([/^This session ran in the project's old folder\. A new session can go on in the new one\./, /^This session ran in the project's old folder\./])
  await screenshots(page, 'folder-chosen')
})

test('A button of the note that goes away leaves the keyboard in its session, and the next note is announced (#3456)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'one')
  const press = async (button: string) => {
    await note(page).getByTestId(button).focus()
    await page.keyboard.press('Enter')
    await expect(note(page).getByTestId(button)).toHaveCount(0)
  }
  await lose(page, 'alpha')
  await cannotOpen(page, id, 'folder')
  await pickNext(page, '/tmp/gamma')
  await press('choose-folder')
  await expect(page.getByTestId('chat-stream')).toBeFocused()
  await expect(page.getByRole('status').filter({ hasText: "This session ran in the project's old folder." })).toBeVisible()

  await press('dormant-handoff')
  const heir = await page.evaluate(() => (window as unknown as MockWindow).__store.getState().focusedSessionId)
  expect(heir).not.toBe(id)
  await expect(page.getByTestId('prompt-input')).toHaveAttribute('data-composer-session', heir)
  await expect(page.getByTestId('prompt-input')).toBeFocused()

  await page.evaluate((sid) => {
    const { __mock, __store } = window as unknown as MockWindow
    __mock.heldSessions.get(sid).live = false
    const st = __store.getState()
    __store.setState({ sessions: { ...st.sessions, [sid]: { ...st.sessions[sid], live: false } }, wakeError: { [sid]: { reason: 'it cannot be resumed' } } })
  }, heir)
  await press('dormant-retry')
  await expect(page.getByTestId('chat-stream')).toBeFocused()
})

test('A refused folder is told, and the project keeps asking (#3331)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta'] })
  await lose(page, 'alpha')
  await pickNext(page, '/tmp/beta')
  await page.getByTestId('folder-missing-alpha').getByTestId('choose-folder').click()
  await expect(page.getByTestId('toast')).toContainText('/tmp/beta is already the project beta')
  await expect(page.getByTestId('folder-missing-alpha').getByTestId('choose-folder')).toBeEnabled()
})

test('A second press while the folder is being chosen opens no second chooser (#3460)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await lose(page, 'alpha')
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { choosers: number }
    w.choosers = 0
    w.__mock.system.pickDirectory = () => {
      w.choosers += 1
      return new Promise(() => {})
    }
  })
  const choose = page.getByTestId('folder-missing-alpha').getByTestId('choose-folder')
  await choose.focus()
  await page.keyboard.press('Enter')
  await expect(choose).toBeDisabled()
  await page.keyboard.press('Enter')
  await expect(choose).toBeFocused()
  expect(await page.evaluate(() => (window as unknown as { choosers: number }).choosers)).toBe(1)
})

test('On a linked computer the folder is one of that computer (#3331)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const machine = await link(page, 'Studio')
  await addOn(page, machine, '/home/me/shop')
  await lose(page, 'shop')
  await page.getByTestId('folder-missing-shop').getByTestId('choose-folder').click()
  await expect(page.getByTestId('add-remote-project-dialog')).toContainText("Choose the project's folder · Studio")
  await page.getByTestId('add-remote-project-path').fill('/home/me/store')
  await page.getByTestId('add-remote-project-confirm').click()
  await expect(page.getByTestId('add-remote-project-dialog')).toHaveCount(0)
  await expect(page.getByTestId('project-store')).toHaveAttribute('data-machine', machine)
  await expect(page.getByTestId(/^folder-missing-/)).toHaveCount(0)

  await lose(page, 'store')
  await expect(page.getByTestId('folder-missing-store')).toBeVisible()
  await page.evaluate((id) => (window as unknown as MockWindow).__mock.machineRow(id, { status: 'away' }), machine)
  await expect(page.getByTestId('folder-missing-store')).toHaveCount(0)
})

test('A folder chosen for a linked computer by key leaves the keyboard in the message box (#3460)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await addOn(page, await link(page, 'Studio'), '/home/me/shop')
  await newSession(page, 'shop', 'one')
  await lose(page, 'shop')
  await note(page).getByTestId('choose-folder').focus()
  await page.keyboard.press('Enter')
  await page.getByTestId('add-remote-project-path').fill('/home/me/store')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('add-remote-project-dialog')).toHaveCount(0)
  await expect(note(page)).toHaveCount(0)
  await expect(page.getByTestId('prompt-input')).toBeFocused()
})

test('A conversation that can never be opened again hands off with one press (#3363)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'fix the login')
  await cannotOpen(page, id, 'conversation')
  await expect(note(page)).toHaveCount(0)

  await page.getByTestId('prompt-input').blur()
  await page.getByTestId('prompt-input').click()
  await expect(note(page)).toHaveText(/^Claude Code can no longer open this conversation\. A new session can go on from what is kept here\.Hand off$/)
  await expect(page.getByTestId('dormant-retry')).toHaveCount(0)
  await screenshots(page, 'conversation-gone')

  await page.getByTestId('dormant-handoff').click()
  await expect(page.getByTestId('confirm-handoff')).toHaveCount(0)
  await expect(page.getByTestId(`session-row-${id}`)).toHaveCount(0)
  await expect(note(page)).toHaveCount(0)
  const made = await page.evaluate(() => (window as unknown as MockWindow).__mock.lastCreateParams)
  expect(made).toMatchObject({ tool: 'claude', handoff: { fromSessionId: id, removesOriginal: true } })
})

test("Handing off a session whose own agent cannot go on asks which one, marked with the project's pick when that can start (#3388)", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'fix the login')
  await cannotOpen(page, id, 'conversation')
  await page.getByTestId('prompt-input').blur()
  await page.getByTestId('prompt-input').click()
  await expect(note(page)).toHaveCount(1)
  const picked = (tool: string) =>
    page.evaluate(
      ({ sid, tool }) => {
        const { __mock: mock, __store: store } = window as any
        const more = ['opencode', 'grok'].map((name) => ({ ...mock.detected[1], name, label: name, loggedIn: name === 'opencode' }))
        mock.detected = [...mock.detected.slice(0, 2), ...more]
        store.setState((s: any) => ({
          tools: mock.detected,
          sessions: { ...s.sessions, [sid]: { ...s.sessions[sid], interruption: { reason: 'limit', at: 1 } } },
          projects: Object.fromEntries(Object.entries(s.projects).map(([k, p]: any) => [k, { ...p, defaultTool: tool }])),
        }))
      },
      { sid: id, tool },
    )
  const dialog = page.getByTestId('confirm-handoff')
  const marked = dialog.getByRole('radio', { checked: true })
  const handOff = page.getByTestId('confirm-handoff-yes')

  for (const cannotGoOn of ['claude', 'grok']) {
    await picked(cannotGoOn)
    await page.getByTestId('dormant-handoff').click()
    await expect(dialog).toBeVisible()
    await expect(marked).toHaveCount(0)
    await expect(handOff).toBeDisabled()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
  }

  await picked('opencode')
  await page.getByTestId('dormant-handoff').click()
  await expect(marked).toHaveText('opencode')
  await page.getByTestId('handoff-tool-codex').click()
  await handOff.click()
  await expect(page.getByTestId(`session-row-${id}`)).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as MockWindow).__mock.lastCreateParams)).toMatchObject({ tool: 'codex', handoff: { fromSessionId: id } })
})

test('The note of a session stays with it when another is opened (#3363)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const [one, two] = [await newSession(page, 'alpha', 'one'), await newSession(page, 'alpha', 'two')]
  await page.getByTestId(`session-row-${one}`).click()
  await cannotOpen(page, one, 'conversation')
  await page.getByTestId('prompt-input').blur()
  await page.getByTestId('prompt-input').click()
  await expect(note(page)).toHaveCount(1)
  await page.getByTestId(`session-row-${two}`).click()
  await expect(note(page)).toHaveCount(0)
  await page.getByTestId(`session-row-${one}`).click()
  await expect(note(page)).toHaveCount(1)
})

test('A folder chosen in another window reaches the notes of this one (#3331)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'one')
  await lose(page, 'alpha')
  await cannotOpen(page, id, 'folder')
  await expect(note(page)).toContainText("This project's folder was not found.")
  await page.evaluate((projectId) => (window as unknown as MockWindow).__mock.projects.setFolder({ projectId, path: '/tmp/gamma' }), await projectIdOf(page, 'alpha'))
  await expect(note(page)).toContainText("This session ran in the project's old folder.")
})

const inWorktree = (page: Page, id: string, path: string) =>
  page.evaluate(([sid, at]) => {
    const { __store } = window as unknown as MockWindow
    const st = __store.getState()
    __store.setState({ sessions: { ...st.sessions, [sid]: { ...st.sessions[sid], worktree: { path: at, branch: 'login' } } } })
  }, [id, path] as const)

test('A session whose worktree is gone can go on in a new one (#3363)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'fix the login')
  await inWorktree(page, id, '/tmp/wt')
  await cannotOpen(page, id, 'folder')
  await page.getByTestId('prompt-input').blur()
  await page.getByTestId('prompt-input').click()
  await expect(note(page)).toContainText("This session's worktree was not found. A new session can go on in the project's folder.")
  await expect(note(page).getByTestId('dormant-handoff')).toBeVisible()
  await screenshots(page, 'worktree-gone')
})

test("A session whose worktree is the project's own clone asks for the project's folder when it is gone", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'fix the login')
  await inWorktree(page, id, '/tmp/alpha')
  await lose(page, 'alpha')
  await expect(note(page)).toContainText("This project's folder was not found. Choose where it is now to go on.")
})

test('A session of the project that still wakes does so from its message box while the note stands (#3331)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'one')
  await lose(page, 'alpha')
  await expect(note(page)).toContainText("This project's folder was not found.")
  await page.getByTestId('prompt-input').blur()
  await page.getByTestId('prompt-input').click()
  await expect(note(page)).toHaveCount(0)
  expect(await page.evaluate((sid) => (window as unknown as MockWindow).__store.getState().sessions[sid].live, id)).toBe(true)
})

test('A sidebar drawn by a layout has the box above it (#3331)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate((text) => (window as unknown as MockWindow).__store.getState().setPrefs({ sidebarLayout: { now: text, before: null } }), Object.values(LAYOUTS)[0]!.text)
  await expect(page.getByTestId('drawn-sidebar')).toBeVisible()
  await lose(page, 'alpha')
  await expect(page.getByTestId('folder-missing-alpha')).toContainText('Folder not found')
})

const changeFolder = async (page: Page, name: string) => {
  await page.getByTestId(`project-${name}`).hover()
  await page.getByTestId(`project-menu-${name}`).click()
  await page.getByTestId(`change-folder-${name}`).click()
}

test('A project gets another folder from its menu while its own is there, and its session goes on (#3383)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta'] })
  const id = await newSession(page, 'alpha', 'one')
  await page.getByTestId('project-alpha').hover()
  await page.getByTestId('project-menu-alpha').click()
  await screenshots(page, 'project-menu')
  await pickNext(page, '/tmp/gamma')
  await page.getByTestId('change-folder-alpha').click()
  await expect(page.getByTestId('project-gamma').getByTestId(`session-row-${id}`)).toBeVisible()
  await expect(note(page)).toHaveCount(0)
  expect(await page.evaluate((sid) => (window as unknown as MockWindow).__store.getState().sessions[sid].live, id)).toBe(true)

  await pickNext(page, '/tmp/beta')
  await changeFolder(page, 'gamma')
  await expect(page.getByTestId('toast')).toContainText('/tmp/beta is already the project beta')
  await expect(page.getByTestId('project-gamma')).toBeVisible()
})

test('On a linked computer Change folder asks for its path, and the question goes with the project (#3383)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const machine = await link(page, 'Studio')
  await addOn(page, machine, '/home/me/shop')
  const dialog = page.getByTestId('add-remote-project-dialog')
  await changeFolder(page, 'shop')
  await expect(dialog).toContainText("Choose the project's folder · Studio")
  await page.getByTestId('add-remote-project-path').fill('/home/me/store')
  await page.getByTestId('add-remote-project-confirm').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByTestId('project-store')).toHaveAttribute('data-machine', machine)

  await changeFolder(page, 'store')
  await expect(dialog).toBeVisible()
  await page.evaluate((id) => {
    const { __store } = window as unknown as MockWindow
    const { [id]: _gone, ...projects } = __store.getState().projects
    __store.setState({ projects })
  }, await projectIdOf(page, 'store'))
  await expect(dialog).toHaveCount(0)
  await pickNext(page, '/tmp/gamma')
  await changeFolder(page, 'alpha')
  await expect(page.getByTestId('project-gamma')).toBeVisible()
})

test('Nothing seen of the old folder can be committed, or checked out, in the new one (#3383)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const { gitState } = (window as unknown as MockWindow).__mock
    gitState.files = [{ path: 'src/a.ts', staged: true, status: 'M' }]
    gitState.branches = [{ name: 'main', current: true }, { name: 'old-work', current: false }]
  })
  await newSession(page, 'alpha', 'task')
  const [message, commit] = [page.getByTestId('evidence-commit-message'), page.getByTestId('evidence-commit')]
  await message.fill('for the old folder')
  await expect(commit).toBeEnabled()
  await page.evaluate(() => (window as unknown as MockWindow).__store.getState().openBranches())
  await expect(page.getByTestId('git-panel')).toContainText('old-work')

  await page.evaluate(() => {
    const { git } = (window as unknown as MockWindow).__mock
    const waiting: (() => void)[] = []
    Object.assign(window, { answerGit: () => waiting.splice(0).forEach((go) => go()) })
    for (const read of ['status', 'branches']) git[read] = () => new Promise((resolve) => waiting.push(() => resolve([])))
  })
  await page.evaluate((projectId) => (window as unknown as MockWindow).__mock.projects.setFolder({ projectId, path: '/tmp/gamma' }), await projectIdOf(page, 'alpha'))
  await expect(page.getByTestId('project-gamma')).toBeVisible()
  await expect(commit).toHaveCount(0)
  await expect(page.getByTestId('git-panel')).not.toContainText('old-work')
  await page.evaluate(() => (window as unknown as { answerGit: () => void }).answerGit())
  await expect(message).toHaveValue('')
  await expect(commit).toBeDisabled()
})

test('The history of the old folder leaves the panel with it (#3383)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const { gitState } = (window as unknown as MockWindow).__mock
    gitState.commits = [{ sha: 'aaaa1111', shortSha: 'aaaa111', subject: 'made in the old folder', author: 'me', when: 1, parents: [] }]
  })
  await newSession(page, 'alpha', 'task')
  await page.getByTestId('evidence-tab-history').click()
  await expect(page.getByText('made in the old folder')).toBeVisible()
  await page.evaluate((projectId) => {
    const { __mock } = window as unknown as MockWindow
    __mock.git.log = () => new Promise(() => {})
    return __mock.projects.setFolder({ projectId, path: '/tmp/gamma' })
  }, await projectIdOf(page, 'alpha'))
  await expect(page.getByTestId('project-gamma')).toBeVisible()
  await expect(page.getByText('made in the old folder')).toHaveCount(0)
})

test('An open file is read again in the new folder (#3383)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const { fsState } = (window as unknown as MockWindow).__mock
    fsState.entries[''] = [{ name: 'a.ts', path: 'a.ts', isDir: false, ignored: false }]
    fsState.files['a.ts'] = 'text of the old folder'
  })
  await newSession(page, 'alpha', 'task')
  await page.getByTestId('evidence-tab-files').click()
  await page.getByTestId('file-a.ts').click()
  const viewer = page.getByTestId('code-viewer')
  await expect(viewer).toContainText('text of the old folder')
  await page.evaluate((projectId) => {
    const { __mock } = window as unknown as MockWindow
    __mock.fsState.files['a.ts'] = 'text of the new folder'
    return __mock.projects.setFolder({ projectId, path: '/tmp/gamma' })
  }, await projectIdOf(page, 'alpha'))
  await expect(viewer).toContainText('text of the new folder')
})

test('Change folder works from a sidebar drawn by a layout, where the menu is gone after the press (#3383)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const machine = await link(page, 'Studio')
  await addOn(page, machine, '/home/me/shop')
  await page.evaluate((text) => (window as unknown as MockWindow).__store.getState().setPrefs({ sidebarLayout: { now: text, before: null } }), Object.values(LAYOUTS)[0]!.text)
  const menu = page.getByTestId(`drawn-menu-project-${await projectIdOf(page, 'shop')}`)
  await menu.click({ force: true })
  await page.getByTestId('change-folder-shop').click()
  await page.getByTestId('add-remote-project-path').fill('/home/me/store')
  await page.getByTestId('add-remote-project-confirm').click()
  await expect(page.getByTestId('add-remote-project-dialog')).toHaveCount(0)
  await expect(page.getByTestId('drawn-sidebar')).toContainText('store')
})
