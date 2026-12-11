import { expect, type Page } from '@playwright/test'
import type { Recorder } from './recorder.js'
import { uxTask } from './task.js'
import { unstar } from '../fixtures/control.js'

/**
 * Frequent flows beyond the core tasks (#518, the 2026-10 audit in docs/ux-metrics.md): opening a
 * diff or a file, attaching a file, renaming, stopping, deleting and restoring a session, a worktree
 * session, the grid, a remote project, updating the app, usage, the theme, the terminal, reordering
 * projects, a question card, handing a session to another tool, a saved command, a commit and the
 * model. Each is measured on its **discoverable** path, the one the screen shows, in the `?demo`
 * scene (packages/platform/src/mock/demo.ts).
 *
 * Their budgets are looser than the core tasks': the operator count with two to spare, the M's
 * exactly, and the KLM time plus 10%, rounded up to a tenth. They were written to find what costs
 * too much, not to hold a gain yet; the margin keeps a pixel from failing CI, while a change that
 * adds a decision (an M) or a step (four operators) still fails. A pull request that makes one of
 * these cheaper tightens its budget to the new numbers.
 */

const OPEN = 'Finish the collapsed composer'
const QUESTION = 'Pick the hero copy'
const DONE = 'Optimize images'

async function demo(page: Page): Promise<void> {
  await page.goto('/?demo')
  await expect(page.getByTestId('project-centralu')).toBeVisible()
  await expect(page.getByTestId('session-name')).toHaveText(OPEN)
}

/**
 * The demo with the done session's star off: the scene's sessions are made as the person makes one, starred, and Archive waits for the
 * star to be off (#2633). Not part of a task: a person archives a session they starred only after deciding to drop it
 */
async function demoUnstarred(page: Page): Promise<string> {
  await demo(page)
  const id = await sessionId(page, DONE)
  await unstar(page, id)
  return id
}

async function sessionId(page: Page, name: string): Promise<string> {
  const id = await page.evaluate(
    (n) => (Object.values((window as any).__store.getState().sessions) as { id: string; name: string }[]).find((s) => s.name === n)?.id,
    name,
  )
  if (!id) throw new Error(`no session named ${name}`)
  return id
}

/**
 * A session's ⋯ menu, as a person reaches it: the ⋯ shows only while the pointer is over the row,
 * so the pointer goes to the row first, then to the ⋯, then to the item.
 */
async function sessionMenu(u: Recorder, page: Page, name: string, item: 'rename' | 'handoff' | 'delete'): Promise<string> {
  const id = await sessionId(page, name)
  await u.point(page.getByTestId(`session-row-${id}`), { label: `session row "${name}" (hover reveals ⋯)` })
  await u.click(page.getByTestId(`session-menu-${id}`), { label: `⋯ of "${name}"` })
  await u.until('the menu', () => expect(page.getByTestId(`session-menu-open-${id}`)).toBeVisible())
  await u.click(page.getByTestId(`${item}-session-${id}`), { among: page.getByTestId(`session-menu-open-${id}`).getByRole('button') })
  return id
}

// ---------------------------------------------------------------------------------------------
// Files and changes

uxTask({
  id: 'open-diff.mouse',
  task: 'See what the agent changed in a file',
  path: 'mouse',
  access: 'discoverable',
  notes: ["The changed file's row in the evidence panel's Git tab, open by default"],
  start: demo,
  run: async (u, page) => {
    await u.click(page.getByTestId('evidence-file-packages/ui/src/features/session/SessionView.tsx'))
  },
  goal: async (page) => expect(page.getByTestId('diff-view')).toBeVisible(),
  budget: { operators: 7, M: 1, seconds: 3.5 },
})

const STYLES = 'packages/ui/src/styles/index.css'

/** A project tree shaped like a small monorepo, folder by folder down to the file */
const TREE: Record<string, { name: string; isDir?: boolean }[]> = {
  '': [{ name: 'docs', isDir: true }, { name: 'e2e', isDir: true }, { name: 'packages', isDir: true }, { name: 'package.json' }, { name: 'README.md' }],
  packages: ['agent-host', 'core', 'platform', 'protocol', 'ui'].map((name) => ({ name, isDir: true })),
  'packages/ui': [{ name: 'src', isDir: true }, { name: 'package.json' }],
  'packages/ui/src': ['app', 'components', 'features', 'store', 'styles'].map((name) => ({ name, isDir: true })),
  'packages/ui/src/styles': [{ name: 'index.css' }],
}

async function withFile(page: Page): Promise<void> {
  await demo(page)
  await page.evaluate(
    ({ path, sid, tree }) => {
      const m = (window as any).__mock
      for (const [dir, items] of Object.entries(tree)) {
        m.fsState.entries[dir] = items.map((i) => ({ name: i.name, path: dir ? `${dir}/${i.name}` : i.name, isDir: !!i.isDir, ignored: false }))
      }
      m.fsState.files = { ...m.fsState.files, [path]: ':root {\n  --ring: 1;\n}\n' }
      m.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: `\n\nThe ring's layer is set in \`${path}\`.` })
    },
    { path: STYLES, sid: await sessionId(page, OPEN), tree: TREE },
  )
  await expect(page.getByTestId('file-link')).toBeVisible()
}

const viewing = async (page: Page) => {
  await expect(page.getByTestId('viewer-path')).toContainText(STYLES)
  await expect(page.getByTestId('code-viewer')).toContainText('--ring')
}

uxTask({
  id: 'open-file.mouse-link',
  task: 'Open a file the agent named',
  path: 'mouse',
  access: 'discoverable',
  notes: ['A backticked path in the reply is a link (#39); the path in a tool card is one too (open-file.mouse-tool-card)'],
  start: withFile,
  run: async (u, page) => {
    await u.click(page.getByTestId('file-link'))
  },
  goal: viewing,
  budget: { operators: 7, M: 1, seconds: 3.5 },
})

uxTask({
  id: 'open-file.mouse-tool-card',
  task: 'Open a file the agent named',
  path: 'mouse',
  access: 'discoverable',
  notes: ['The path in a tool card ("Read: /repo/packages/…") is a link (#543 item 6); it cost the tree walk below before; the card stands in a folded run, so it is one press more (#2007)'],
  start: async (page) => {
    await demo(page)
    await page.evaluate(
      ({ path, sid }) => {
        const m = (window as any).__mock
        const s = (window as any).__store.getState()
        const root: string = s.projects[s.sessions[sid].projectId].path
        m.fsState.files = { ...m.fsState.files, [path]: ':root {\n  --ring: 1;\n}\n' }
        const callId = 'ux-read'
        m.emit({ type: 'tool_call', sessionId: sid, callId, summary: { tool: 'Read', title: `Read: ${root}/${path}`, paths: [`${root}/${path}`] } })
        m.emit({ type: 'tool_result', sessionId: sid, callId, ok: true, summary: ':root {' })
      },
      { path: STYLES, sid: await sessionId(page, OPEN) },
    )
    await expect(page.getByTestId('fold-line').last()).toBeVisible()
  },
  run: async (u, page) => {
    // The call stands in a run folded into one line (#2007): one press opens it, then the path is a link
    await u.click(page.getByTestId('fold-line').last())
    await u.click(page.getByTestId('tool-card').getByTestId('file-link'))
  },
  goal: viewing,
  // One press more than before: the folded run opens first (#2007, owner's decision). `H M P B B M P B B`, 5.55 s
  budget: { operators: 9, M: 2, seconds: 5.6 },
})

uxTask({
  id: 'open-file.mouse-tree',
  task: 'Open a file the agent named',
  path: 'mouse',
  access: 'discoverable',
  notes: ['Through the Files tab, folder by folder: what a person does when no link names the file (before #543 item 6, also when only a tool card did)'],
  start: withFile,
  run: async (u, page) => {
    await u.click(page.getByTestId('evidence-tab-files'))
    for (const dir of ['packages', 'packages/ui', 'packages/ui/src', 'packages/ui/src/styles']) {
      await u.until(`the folder ${dir}`, () => expect(page.getByTestId(`dir-${dir}`)).toBeVisible())
      const parent = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : ''
      await u.click(page.getByTestId(`dir-${dir}`), { among: TREE[parent]!.length })
    }
    await u.until('the file', () => expect(page.getByTestId(`file-${STYLES}`)).toBeVisible())
    await u.click(page.getByTestId(`file-${STYLES}`))
  },
  goal: viewing,
  budget: { operators: 27, M: 6, seconds: 17.5 },
})

uxTask({
  id: 'attach-file.mouse',
  task: 'Attach a file to a message',
  path: 'mouse',
  access: 'discoverable',
  notes: ["The composer's +; the file picker is the system's, and what the person does in it is not counted"],
  start: async (page) => {
    await demo(page)
    page.on('filechooser', (chooser) => void chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') }))
  },
  run: async (u, page) => {
    await u.click(page.getByTestId('attach-open'))
  },
  goal: async (page) => expect(page.getByTestId('attachment-chip')).toBeVisible(),
  budget: { operators: 7, M: 1, seconds: 3.5 },
})

uxTask({
  id: 'commit.mouse',
  task: "Commit the session's changes with a message",
  path: 'mouse',
  access: 'discoverable',
  notes: ['The commit box under the changes in the evidence panel; Commit stays disabled until something is staged'],
  start: demo,
  run: async (u, page) => {
    await u.click(page.getByTestId('evidence-stage-all'))
    await u.until('staged', () => expect(page.getByTestId('evidence-group-staged')).toBeVisible())
    await u.fill(page.getByTestId('evidence-commit-message'), 'Raise the ring above the card')
    await u.click(page.getByTestId('evidence-commit'))
  },
  goal: async (page) => expect(page.getByTestId('evidence-commit-message')).toHaveValue(''),
  budget: { operators: 46, M: 2, seconds: 18.0 },
})

// ---------------------------------------------------------------------------------------------
// A session's life

uxTask({
  id: 'stop-session.mouse',
  task: 'Stop a session that is working',
  path: 'mouse',
  access: 'discoverable',
  notes: ['The Stop beside "Waiting for response" at the end of the conversation'],
  start: demo,
  run: async (u, page) => {
    await u.click(page.getByTestId('activity-interrupt'))
  },
  goal: async (page) => expect(page.getByTestId('activity-interrupt')).toBeHidden(),
  budget: { operators: 7, M: 1, seconds: 3.5 },
})

uxTask({
  id: 'rename-session.mouse',
  task: 'Rename a session',
  path: 'mouse',
  access: 'discoverable',
  notes: ["The row's ⋯ menu, Rename; double-clicking the name also renames, but nothing on screen says so"],
  start: demo,
  run: async (u, page) => {
    const id = await sessionMenu(u, page, DONE, 'rename')
    const field = page.getByTestId(`session-name-input-${id}`)
    // The field opens with the old name selected, so typing replaces it
    await u.until('the name field', () => expect(field).toBeFocused())
    await u.type('Compress the images')
    await u.press('Enter')
  },
  goal: async (page) => expect(page.getByTestId(`session-row-${await sessionId(page, 'Compress the images')}`)).toBeVisible(),
  budget: { operators: 35, M: 3, seconds: 15.5 },
})

uxTask({
  id: 'delete-session.mouse',
  task: 'Archive a session',
  path: 'mouse',
  access: 'discoverable',
  start: async (page) => void (await demoUnstarred(page)),
  run: async (u, page) => {
    await sessionMenu(u, page, DONE, 'delete')
    await u.until('the confirmation', () => expect(page.getByTestId('confirm-delete')).toBeVisible())
    await u.click(page.getByTestId('confirm-delete-yes'))
  },
  goal: async (page) => expect(page.getByTestId('toast')).toContainText('Archived'),
  budget: { operators: 16, M: 3, seconds: 10.1 },
})

uxTask({
  id: 'trash-subagent-steps.mouse',
  task: "Free the space a session's subagent steps take, keeping the session",
  path: 'mouse',
  access: 'discoverable',
  notes: ["Settings, then Archive: what each session's subagent steps take, its Archive button, which moves them at once with Undo on the toast (#418, #1512)"],
  start: async (page) => {
    await demo(page)
    const id = await sessionId(page, DONE)
    // The demo keeps no subagent steps: one launch card with a step of its own
    await page.evaluate((sid: string) => {
      const m = (window as any).__mock
      m.emit({ type: 'tool_call', sessionId: sid, callId: 'toolu_ux', summary: { tool: 'Agent', title: 'Research', paths: [] } })
      m.emit({ type: 'subagent_event', sessionId: sid, parentCallId: 'toolu_ux', step: { type: 'message_delta', sessionId: sid, role: 'assistant', text: 'Found it.' } })
    }, id)
  },
  run: async (u, page) => {
    await u.click(page.getByTestId('open-settings'))
    await u.until('settings', () => expect(page.getByTestId('settings')).toBeVisible())
    await u.click(page.getByTestId('settings-tab-archive'))
    await u.until('the archive', () => expect(page.locator('[data-testid^="subagent-steps-move-"]').first()).toBeVisible())
    await u.click(page.locator('[data-testid^="subagent-steps-move-"]').first(), { label: 'subagent-steps-move' })
  },
  goal: async (page) => expect(page.getByTestId('subagent-steps-held-empty')).toBeVisible(),
  budget: { operators: 13, M: 3, seconds: 8.8 },
})

uxTask({
  id: 'worktree-session.mouse',
  task: 'Start a session in its own git worktree',
  path: 'mouse',
  access: 'discoverable',
  notes: [
    "The Search button, the palette's New session, then the dialog's worktree box; the branch left blank takes the default name. The project menu's New session starts a session at once (owner, 2026-10-18), so the dialog that offers a worktree is the palette's",
  ],
  start: demo,
  run: async (u, page) => {
    await u.click(page.getByTestId('search-button'))
    await u.until('the palette', () => expect(page.getByTestId('palette-input')).toBeFocused())
    await u.click(page.getByTestId('palette-item-action').filter({ hasText: 'New session' }))
    await u.until('the new-session dialog', () => expect(page.getByTestId('new-session-dialog')).toBeVisible())
    await u.click(page.getByTestId('worktree-toggle'))
    await u.until('the worktree options', () => expect(page.getByTestId('worktree-options')).toBeVisible())
    await u.click(page.getByTestId('create-session-confirm'))
  },
  goal: async (page) => {
    await expect(page.getByTestId('new-session-dialog')).toBeHidden()
    await expect(page.getByTestId('worktree-badge').first()).toBeVisible()
  },
  /*
   * The chevron beside the + went first (2026-10-17), then the + and the menu's dialog (2026-10-18): the project menu's
   * New session starts at once, and the dialog that offers a worktree opens from the palette. A worktree session is
   * the rarer start; the common one is the menu's single New session.
   */
  budget: { operators: 17, M: 4, seconds: 11.3 },
})

uxTask({
  id: 'answer-question.mouse',
  task: 'Answer a question an agent asked in another session',
  path: 'mouse',
  access: 'discoverable',
  start: demo,
  run: async (u, page) => {
    await u.click(page.getByTestId(`session-row-${await sessionId(page, QUESTION)}`), { label: `session row "${QUESTION}"` })
    await u.until('the question', () => expect(page.getByTestId('question-card')).toBeVisible())
    await u.click(page.getByTestId('question-option').first(), { among: page.getByTestId('question-option') })
  },
  goal: async (page) => expect(page.getByTestId('question-card')).toBeHidden(),
  budget: { operators: 11, M: 2, seconds: 6.0 },
})

uxTask({
  id: 'answer-mailed-question.mouse',
  task: 'Answer a question an agent mailed, by picking one of its choices',
  path: 'mouse',
  access: 'discoverable',
  notes: ['The Inbox count in the top bar opens the list with the mail beside it, where a numbered row answers it (#2229, B17: the pane beside the list follows the cursor); before, a card in the list took the press. The seeded mail stands for a session asking by mail'],
  start: async (page) => {
    await demo(page)
    await page.evaluate(() => {
      const from = { address: 'session:mock/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }
      ;(window as any).__mock.seedMail({ from, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now', 'Ask me again'] })
    })
  },
  run: async (u, page) => {
    await u.click(page.getByTestId('counter'))
    const choices = page.locator('[data-testid^="mail-ask-choices-"][data-testid$="-2"]')
    await u.until('the choices', () => expect(choices).toBeVisible())
    await u.click(choices, { among: page.locator('[data-testid^="mail-ask-choices-"] button') })
  },
  // Answered: no mail waits on the person
  goal: async (page) => expect(page.locator('[data-testid^="mail-waiting-"]')).toHaveCount(0),
  budget: { operators: 9, M: 2, seconds: 6.0 },
})

uxTask({
  id: 'answer-mailed-question-in-words.mouse',
  task: 'Answer a question an agent mailed, in your own words',
  path: 'mouse',
  access: 'discoverable',
  notes: ['The Inbox count in the top bar opens the list with the mail beside it, and the reply box under it takes the words (#2327, B17); before, a field on the card in the list took them. The seeded mail stands for a session asking by mail'],
  start: async (page) => {
    await demo(page)
    await page.evaluate(() => {
      const from = { address: 'session:mock/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }
      ;(window as any).__mock.seedMail({ from, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
    })
  },
  run: async (u, page) => {
    await u.click(page.getByTestId('counter'))
    await u.fill(page.getByTestId('mail-reply'), 'Neither: ask the owner')
    await u.click(page.getByTestId('mail-send'))
  },
  // Answered: no mail waits on the person
  goal: async (page) => expect(page.locator('[data-testid^="mail-waiting-"]')).toHaveCount(0),
  budget: { operators: 38, M: 2, seconds: 15.0 },
})

/** Three sessions of the demo's first project whose turn just finished, unread, as the Inbox lists them (FR-15); their ids */
async function finishedTurns(page: Page): Promise<string[]> {
  await demo(page)
  return page.evaluate(async () => {
    const w = window as any
    const projectId = Object.keys(w.__store.getState().projects)[0]
    const ids: string[] = []
    for (const [name, said] of [
      ['Move the dialogs', 'Moved the three dialogs to the shared Modal; all tests pass.'],
      ['Probe start-up', 'Start-up is 180 ms faster; the numbers are in docs/perf.md.'],
      ['Tidy the tests', 'Removed four tests that checked nothing.'],
    ]) {
      const s = await w.__mock.agents.createSession({ projectId, cwd: '', tool: w.__mock.assistantTool, permissionPreset: 'ask' })
      await w.__mock.agents.rename(s.id, name)
      w.__mock.emit({ type: 'state_change', sessionId: s.id, state: 'working' })
      w.__mock.emit({ type: 'message_delta', sessionId: s.id, role: 'assistant', text: said })
      w.__mock.emit({ type: 'turn_complete', sessionId: s.id })
      ids.push(s.id)
    }
    return ids
  })
}

const finishedIds = (page: Page) =>
  page.evaluate(() => Object.values((window as any).__store.getState().sessions as Record<string, { id: string; name: string }>).filter((s) => ['Move the dialogs', 'Probe start-up', 'Tidy the tests'].includes(s.name)).map((s) => s.id))

// T2 of the Inbox proposal (B17): what needs nothing more than a look is cleared one Done at a time
uxTask({
  id: 'clear-finished.mouse',
  task: 'Clear three finished turns from the Inbox',
  path: 'mouse',
  access: 'discoverable',
  notes: ['Done on each row of the Inbox list (#669); the pane beside the list shows the cursor\'s row and marks nothing read (B17)'],
  start: async (page) => void (await finishedTurns(page)),
  run: async (u, page) => {
    await u.click(page.getByTestId('counter'))
    for (const id of await finishedIds(page)) {
      await u.until('the row', () => expect(page.getByTestId(`inbox-done-${id}`)).toBeVisible())
      await u.click(page.getByTestId(`inbox-done-${id}`), { among: page.locator('[data-testid^="inbox-item-"]') })
    }
  },
  goal: async (page) => {
    for (const id of await finishedIds(page)) await expect(page.getByTestId(`inbox-item-${id}`)).toHaveCount(0)
  },
  budget: { operators: 19, M: 4, seconds: 12.1 },
})

// T3 of the Inbox proposal (B17): what a finished turn said, read beside the list, without leaving the Inbox
uxTask({
  id: 'read-finished.mouse',
  task: 'Read what a finished turn said, from the Inbox',
  path: 'mouse',
  access: 'discoverable',
  notes: ['A press on the row shows its conversation beside the list (B17); before, the row took the person to the session and closed the Inbox'],
  start: async (page) => void (await finishedTurns(page)),
  run: async (u, page) => {
    await u.click(page.getByTestId('counter'))
    const [id] = await finishedIds(page)
    await u.click(page.getByTestId(`inbox-item-${id}`), { among: page.locator('[data-testid^="inbox-item-"]') })
  },
  goal: async (page) => expect(page.getByTestId('inbox-right')).toContainText('Moved the three dialogs to the shared Modal'),
  budget: { operators: 11, M: 2, seconds: 6.3 },
})

uxTask({
  id: 'handoff.mouse',
  task: 'Continue a session in the other tool (hand off from Codex to Claude Code)',
  path: 'mouse',
  access: 'discoverable',
  start: demo,
  run: async (u, page) => {
    await sessionMenu(u, page, DONE, 'handoff')
    await u.until('the hand-off dialog', () => expect(page.getByTestId('confirm-handoff')).toBeVisible())
    await u.click(page.getByTestId('handoff-tool-claude'), { among: page.locator('[data-testid^="handoff-tool-"]') })
    await u.click(page.getByTestId('confirm-handoff-yes'))
  },
  goal: async (page) => {
    await expect(page.getByTestId('confirm-handoff')).toBeHidden()
    // The note comes from the record by default (#694): the successor opens with it
    await expect(page.getByTestId('chat-stream')).toContainText('Handoff Record')
  },
  budget: { operators: 20, M: 4, seconds: 12.9 },
})

uxTask({
  id: 'change-model.mouse',
  task: "Change a session's model",
  path: 'mouse',
  access: 'discoverable',
  notes: ["The model and permission chip under the composer (\"Default · Normal\")"],
  start: demo,
  run: async (u, page) => {
    await u.click(page.getByTestId('settings-open'))
    await u.until('the menu', () => expect(page.getByTestId('settings-menu')).toBeVisible())
    await u.click(page.getByTestId('settings-model-opus'), { among: page.locator('[data-testid^="settings-model-"]') })
  },
  goal: async (page) => expect(page.getByTestId('settings-open')).toContainText(/opus/i),
  budget: { operators: 11, M: 2, seconds: 6.5 },
})

uxTask({
  id: 'run-command.mouse',
  task: "Run one of the project's saved commands",
  path: 'mouse',
  access: 'discoverable',
  notes: ['The ▶ in the session header lists the saved commands; each row has its own Run at its start (2026-10-19)'],
  start: demo,
  run: async (u, page) => {
    await u.click(page.getByTestId('run-open'))
    await u.until('the commands', () => expect(page.getByTestId('run-menu')).toBeVisible())
    await u.click(page.getByTestId('run-exec-0'), { among: page.locator('[data-testid^="run-exec-"]') })
  },
  goal: async (page) => expect(page.getByTestId('run-running-0')).toBeVisible(),
  budget: { operators: 15, M: 3, seconds: 9.1 },
})

uxTask({
  id: 'open-terminal.mouse',
  task: "Open a terminal in the session's project",
  path: 'mouse',
  access: 'discoverable',
  start: demo,
  run: async (u, page) => {
    await u.click(page.getByTestId('evidence-tab-terminal'))
  },
  goal: async (page) => expect(page.locator('[data-testid^="terminal-surface-"]').first()).toBeVisible(),
  budget: { operators: 7, M: 1, seconds: 3.5 },
})

// ---------------------------------------------------------------------------------------------
// The grid

const SLIDER = '_user/slider'

async function withApp(page: Page): Promise<void> {
  await demo(page)
  await page.evaluate(() =>
    (window as any).__mock.setExternalApps([
      {
        appId: 'slider',
        projectId: null,
        dir: '/Users/you/.centralu/apps/slider',
        name: 'Slider',
        version: '0.1.0',
        description: null,
        home: 'home',
        trusted: true,
        status: 'stopped',
        error: null,
        warnings: [],
      },
    ]),
  )
  await expect(page.getByTestId(`app-row-${SLIDER}`)).toBeVisible()
}

uxTask({
  id: 'grid-app.mouse',
  task: 'Put an app on the grid',
  path: 'mouse',
  access: 'discoverable',
  notes: ['Open the grid, then drag the app\'s sidebar row onto it, as the empty grid says ("Drag sessions and apps here from the sidebar")'],
  start: withApp,
  run: async (u, page) => {
    await u.click(page.getByTestId('grid-button'))
    await u.until('the grid', () => expect(page.getByTestId('grid')).toBeVisible())
    await u.drag(page.getByTestId(`app-row-${SLIDER}`), page.getByTestId('grid'))
  },
  goal: async (page) => expect(page.getByTestId(`grid-panel-app:${SLIDER}`)).toBeVisible(),
  budget: { operators: 12, M: 2, seconds: 7.3 },
})

uxTask({
  id: 'grid-session.mouse',
  task: 'Put a session on the grid beside the others',
  path: 'mouse',
  access: 'discoverable',
  start: demo,
  run: async (u, page) => {
    await u.click(page.getByTestId('grid-button'))
    await u.until('the grid', () => expect(page.getByTestId('grid')).toBeVisible())
    await u.drag(page.getByTestId(`session-row-${await sessionId(page, DONE)}`), page.getByTestId('grid'), { label: `session row "${DONE}" → grid` })
  },
  goal: async (page) => expect(page.getByTestId(`grid-panel-${await sessionId(page, DONE)}`)).toBeVisible(),
  budget: { operators: 12, M: 2, seconds: 7.3 },
})

// ---------------------------------------------------------------------------------------------
// Projects and machines

uxTask({
  id: 'reorder-projects.mouse',
  task: 'Move a project to the top of the sidebar',
  path: 'mouse',
  access: 'discoverable',
  notes: ['Dragging the project by its name; nothing on screen says the list can be reordered'],
  start: demo,
  run: async (u, page) => {
    await u.drag(page.getByTestId('project-header-landing-site'), page.getByTestId('project-centralu'), { at: { x: 10, y: 2 } })
  },
  goal: async (page) =>
    expect
      .poll(() => page.evaluate(() => Object.values((window as any).__store.getState().projects).map((p: any) => p.name)))
      .toEqual(['landing-site', 'centralu']),
  budget: { operators: 8, M: 1, seconds: 4.4 },
})

uxTask({
  id: 'add-remote-project.mouse',
  task: 'Add a folder on a linked machine as a project',
  path: 'mouse',
  access: 'discoverable',
  notes: [
    'Add project, then the machine in its menu (#734; it was the machine header\'s +, which went with the headers)',
    'Hick–Hyman: a choice among this computer and each linked machine (two here)',
    'The path is typed, there is no picker for the other machine',
  ],
  start: async (page) => {
    await demo(page)
    await page.evaluate(() => (window as any).__mock.machines.add({ name: 'Box', sshTarget: 'me@box', shell: 'posix' }))
    await expect(page.getByTestId('add-project')).toHaveAttribute('aria-haspopup', 'menu')
  },
  run: async (u, page) => {
    await u.click(page.getByTestId('add-project'))
    await u.until('the machine menu', () => expect(page.getByTestId('add-project-machines')).toBeVisible())
    await u.click(page.getByTestId('add-project-on-box'))
    await u.until('the dialog', () => expect(page.getByTestId('add-remote-project-dialog')).toBeVisible())
    await u.fill(page.getByTestId('add-remote-project-path'), '/home/me/api')
    await u.click(page.getByTestId('add-remote-project-confirm'))
  },
  goal: async (page) => expect(page.getByTestId('project-machine-api')).toHaveText('Box'),
  budget: { operators: 27, M: 3, seconds: 12.7 },
})

// ---------------------------------------------------------------------------------------------
// The app itself

uxTask({
  id: 'update-app.mouse',
  task: 'Update the app when a new version is out',
  path: 'mouse',
  access: 'discoverable',
  notes: ['The "Update" capsule in the top bar installs, its version in the tooltip (owner, 2026-10-18); pressed again it relaunches into it (#352)'],
  start: async (page) => {
    await demo(page)
    await page.evaluate(() => {
      const m = (window as any).__mock
      m.relaunchCheck = { ready: true }
      m.offerUpdate('9.9.9')
    })
    await expect(page.getByTestId('update-line')).toHaveText('Update')
  },
  run: async (u, page) => {
    await u.click(page.getByTestId('update-line'))
    await u.until('installed', () => expect(page.getByTestId('update-apply-now')).toBeVisible())
    await u.click(page.getByTestId('update-apply-now'))
  },
  goal: async (page) => expect.poll(() => page.evaluate(() => (window as any).__mock.relaunches)).toBe(1),
  budget: { operators: 10, M: 2, seconds: 5.3 },
})

uxTask({
  id: 'view-usage.mouse',
  task: 'See how much of the weekly limit is used',
  path: 'mouse',
  access: 'discoverable',
  notes: ['The ring shows the percentage at a glance; the click opens the windows and the daily use'],
  start: demo,
  run: async (u, page) => {
    await u.click(page.getByTestId('usage-donut-claude'))
  },
  goal: async (page) => expect(page.getByTestId('usage-panel')).toBeVisible(),
  budget: { operators: 7, M: 1, seconds: 3.5 },
})

uxTask({
  id: 'view-cache.mouse',
  task: 'See how much of the input came from the prompt cache, and which session rebuilt it',
  path: 'mouse',
  access: 'discoverable',
  notes: [
    "The donut's tooltip says the hit rate on hover (no click, not counted); the click opens the breakdown and the sessions that wrote most",
  ],
  start: demo,
  run: async (u, page) => {
    await u.click(page.getByTestId('usage-donut-claude'))
  },
  goal: async (page) => {
    await expect(page.getByTestId('usage-cache-rate')).toBeVisible()
    await expect(page.getByTestId('usage-cache-sessions')).toBeVisible()
  },
  budget: { operators: 5, M: 1, seconds: 3.3 },
})

uxTask({
  id: 'change-theme.mouse',
  task: 'Switch to the light theme',
  path: 'mouse',
  access: 'discoverable',
  notes: [
    'Settings, Appearance, the theme picker, Light; closing settings afterwards is not counted',
    'the picker is a native list, which the browser cannot click through: opening it is the one recorded click, and choosing Light in it is not counted',
  ],
  start: demo,
  run: async (u, page) => {
    await u.click(page.getByTestId('open-settings'))
    await u.until('settings', () => expect(page.getByTestId('settings')).toBeVisible())
    await u.click(page.getByTestId('settings-tab-appearance'), { among: page.locator('[data-testid^="settings-tab-"]') })
    await u.until('appearance', () => expect(page.getByTestId('settings-theme')).toBeVisible())
    const pick = page.getByTestId('settings-theme-pick')
    await u.click(pick)
    await pick.selectOption('light')
  },
  goal: async (page) => expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light'),
  budget: { operators: 15, M: 3, seconds: 9.3 },
})
