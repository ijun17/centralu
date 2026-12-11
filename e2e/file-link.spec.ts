import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './fixtures/control.js'
import { openSessionDialog } from './fixtures/new-session.js'
import { openFolds } from './fixtures/folds.js'

/**
 * Clicking a file an agent named (#39).
 *
 * The subject here is the join between two halves that already worked separately: the
 * conversation renders the agent's words, and the overlay shows a file. What is new is
 * that a word can *be* a file — which makes the interesting questions "which words" and
 * "what happens when the guess is wrong", and those are what this file asks.
 */

async function seedFiles(page: Page, files: Record<string, string>) {
  await page.evaluate((f: Record<string, string>) => {
    const m = (window as any).__mock
    m.fsState.files = { ...m.fsState.files, ...f }
  }, files)
}

/** Put words in the agent's mouth. Without an id, the session that is on screen */
async function agentSays(page: Page, text: string, sessionId?: string) {
  await page.evaluate(
    ({ t, sid }: { t: string; sid?: string }) => {
      const m = (window as any).__mock
      const id = sid ?? (window as any).__store.getState().focusedSessionId
      m.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: t })
    },
    { t: text, sid: sessionId },
  )
}

/**
 * The narrow rule, from both sides at once. A backticked path opens; a backticked word
 * that merely contains a slash, or a package name, or a directory, stays text — otherwise
 * a paragraph of ordinary technical prose turns into a wall of links that lead nowhere.
 */
test('a backticked path opens the file; prose with a slash in it does not', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/a.ts': 'first line\nsecond line' })
  await newSession(page, 'alpha', 'work')
  await agentSays(
    page,
    'I read `src/a.ts`. The `and/or` case lives under `packages/ui/src` and comes from `@tanstack/react-virtual` at `v1.2.0`.',
  )

  const links = page.getByTestId('file-link')
  await expect(links).toHaveCount(1)
  await expect(links).toHaveText('src/a.ts')

  await links.click()
  await expect(page.getByTestId('overlay')).toBeVisible()
  await expect(page.getByTestId('viewer-path')).toContainText('src/a.ts')
  await expect(page.getByTestId('code-viewer')).toContainText('second line')
})

test('viewer Open in IDE uses a host-resolved absolute path and reports resolve failures', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/a.ts': 'first line\nsecond line' })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'See `src/a.ts`.')

  await page.getByTestId('file-link').click()
  await expect(page.getByTestId('code-viewer')).toContainText('second line')
  await page.getByTestId('viewer-open-ide').click()
  await expect
    .poll(() => page.evaluate(() => (window as any).__mock.opened))
    .toEqual([{ path: '/mock-project/src/a.ts' }])

  await page.evaluate(() => {
    const mock = (window as any).__mock
    mock.fs.resolve = async () => {
      throw new Error('resolve blocked')
    }
  })
  await page.getByTestId('viewer-open-ide').click()
  await expect(page.getByTestId('toast')).toContainText('Could not open in IDE: resolve blocked')
})

/**
 * A path is a link only when the session's host says it is a file of the project. A bare name that is no file of it, an
 * image the agent saved outside it, or a file it only means to write stay as written, rather than links that open
 * "not found". Every path of a reply is asked in one call, and the words show as code until the answer.
 */
test('only a path the host finds in the project links, all of a reply asked in one call', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/a.ts': 'first line', 'docs/guide/setup.md': '# Setup' })
  await newSession(page, 'alpha', 'work')
  const sid = await page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
  await agentSays(page, 'Changed `src/a.ts` and `guide/setup.md`, saved `shots/logo.png`, see `index.md` and [the plan](docs/plan.md).')

  const links = page.getByTestId('file-link')
  await expect(links).toHaveText(['src/a.ts', 'guide/setup.md'])
  const md = page.getByTestId('markdown').last()
  await expect(md.locator('code')).toHaveText(['src/a.ts', 'guide/setup.md', 'shots/logo.png', 'index.md'])
  await expect(md).toContainText('the plan')
  const asked = await page.evaluate(() => (window as any).__mock.existsAsked)
  expect(asked).toEqual([
    { projectId: expect.any(String), sessionId: sid, paths: ['src/a.ts', 'guide/setup.md', 'shots/logo.png', 'index.md', 'docs/plan.md'] },
  ])
})

/**
 * An agent names a file before it writes it ("I'll add `docs/x.md`") and again once it has. The first mention is code,
 * and the second, a moment later, is a link: a "not there" is asked again, not kept.
 */
test('a file named before it is written links once a later reply names it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, "I'll add `docs/x.md`.")
  await expect.poll(() => page.evaluate(() => (window as any).__mock.existsAsked.length)).toBe(1)
  await expect(page.getByTestId('file-link')).toHaveCount(0)

  await seedFiles(page, { 'docs/x.md': '# X' })
  const sid = await page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
  await page.evaluate((id: string) => (window as any).__mock.emit({ type: 'turn_complete', sessionId: id }), sid)
  await agentSays(page, 'Added `docs/x.md`.')
  await expect(page.getByTestId('file-link').first()).toHaveText('docs/x.md')
})

/**
 * Agents print absolute paths as often as relative ones, and the viewer speaks
 * project-relative. A path outside the project is not a link at all: `fs.readFile` refuses
 * anything above the root, so it could only ever open an error.
 */
test('an absolute path inside the project opens; one outside it stays text', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/a.ts': 'first line' })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'Changed `/tmp/alpha/src/a.ts`, left `/etc/hosts.conf` alone.')

  const links = page.getByTestId('file-link')
  await expect(links).toHaveCount(1)
  await expect(links).toHaveText('/tmp/alpha/src/a.ts')

  await links.click()
  // It arrives as the project-relative path the rest of the app uses, not as typed
  await expect(page.getByTestId('viewer-path')).toHaveText('src/a.ts')
})

/**
 * `file:123` is how every tool prints a location, and the viewer is virtualized, so
 * landing on the line costs the same as landing at the top.
 */
test('`path:line` lands on that line, and says which one it landed on', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, {
    'big.ts': Array.from({ length: 400 }, (_, i) => `line ${i + 1} of the file`).join('\n'),
  })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'The bug is at `big.ts:300`.')

  await page.getByTestId('file-link').click()
  await expect(page.getByTestId('viewer-path')).toHaveText('big.ts')

  // Line 300 is row index 299 — on screen, and marked as the row that was asked for
  await expect(page.locator('[data-line="299"]')).toBeVisible()
  await expect(page.locator('[data-landed]')).toContainText('line 300 of the file')
})

/**
 * A path is checked when the reply is drawn, not when it is clicked, so the file can go in between (and a host from
 * before the check links every path). This is the test that the app admits it then, instead of sitting on "Loading…"
 * about a file that will never load.
 */
test('a path that is not there says so, in the viewer and on top of it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/ghost.ts': 'gone by the click' })
  await newSession(page, 'alpha', 'work')
  await page.evaluate(() => {
    ;(window as any).__mock.fs.readFile = async () => {
      throw new Error('ENOENT: no such file or directory')
    }
  })
  await agentSays(page, 'It is handled in `src/ghost.ts`.')

  await page.getByTestId('file-link').click()
  await expect(page.getByTestId('overlay')).toBeVisible()
  await expect(page.getByTestId('viewer-error')).toContainText('ENOENT')

  /*
   * And the toast is not merely in the document — it is the thing you would actually see.
   * The overlay is opaque and covers the lane the toast sits in, so "present in the DOM"
   * and "readable by a person" were two different facts here until the toast was lifted
   * above it. `elementFromPoint` is the only assertion that can tell them apart.
   */
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="toast"]')
      if (!el) return false
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      return !!hit && el.contains(hit)
    },
    undefined,
    { timeout: 4000 },
  )
})

/**
 * The path an agent writes is often relative to wherever it happened to be looking (user
 * finding, 2026-09-07). Rather than leaving a dead link because it is not at the root, the
 * project is searched for a file with that tail and that file is opened instead.
 */
test('a path written from a subdirectory still opens (#39)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  // The host finds it by its tail too, so it is a link
  await seedFiles(page, { 'Cli/Media/ImageSearch.cs': 'found me' })
  await newSession(page, 'alpha', 'work')
  await page.evaluate(() => {
    const m = (window as any).__mock
    // A file that does not exist relative to the root — the real one is one level down
    m.fs.readFile = async (_p: string, path: string) => {
      if (path !== 'Cli/Media/ImageSearch.cs') throw new Error('ENOENT: no such file or directory')
      return { text: 'found me', truncated: false, binary: false, bytes: 8 }
    }
    m.fs.search = async () => [{ path: 'Cli/Media/ImageSearch.cs', name: 'ImageSearch.cs' }]
  })
  await agentSays(page, 'Look at `Media/ImageSearch.cs:2`.')

  await page.getByTestId('file-link').click()
  // The path the viewer reports is **where the file actually lives** — opening in the IDE
  // uses this same path
  await expect(page.getByTestId('viewer-path')).toHaveText('Cli/Media/ImageSearch.cs')
  await expect(page.getByTestId('viewer-error')).toBeHidden()
})

/**
 * When several files share the same tail, none is picked automatically — that would be a
 * guess dressed up as a fact.
 */
test('when several files share the tail the viewer asks which one', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'app/Media/ImageSearch.cs': 'the app one', 'cli/Media/ImageSearch.cs': 'the cli one' })
  await newSession(page, 'alpha', 'work')
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.fs.readFile = async (_p: string, path: string) => {
      if (path !== 'app/Media/ImageSearch.cs') throw new Error('ENOENT: no such file or directory')
      return { text: 'the app one', truncated: false, binary: false, bytes: 11 }
    }
    m.fs.search = async () => [
      { path: 'app/Media/ImageSearch.cs', name: 'ImageSearch.cs' },
      { path: 'cli/Media/ImageSearch.cs', name: 'ImageSearch.cs' },
    ]
  })
  await agentSays(page, 'Look at `Media/ImageSearch.cs`.')

  await page.getByTestId('file-link').click()
  await expect(page.getByTestId('viewer-error')).toBeVisible()
  const candidates = page.getByTestId('viewer-candidates')
  await expect(candidates.locator('button')).toHaveCount(2)

  await page.getByTestId('viewer-candidate-app/Media/ImageSearch.cs').click()
  await expect(page.getByTestId('viewer-path')).toHaveText('app/Media/ImageSearch.cs')
})

/**
 * Agents also write links, not just backticks — `[manager.ts](src/a.ts)` — and those used
 * to render as anchors whose relative href led nowhere. A link whose target is a project
 * file is the same thing as a backticked path, so it gets the same button.
 */
test('a markdown link to a project file opens the viewer', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/a.ts': 'first line' })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'I changed [the manager](src/a.ts) and left [the docs](https://example.com) alone.')

  // A real web link that is not a file stays a plain anchor
  await expect(page.getByTestId('markdown').locator('a')).toHaveText('the docs')
  const link = page.getByTestId('file-link')
  await expect(link).toHaveText('the manager')
  await link.click()
  await expect(page.getByTestId('viewer-path')).toHaveText('src/a.ts')
})

/** Right-click means Finder — the door for when the actual file is needed, not the viewer */
test('right-clicking a file link reveals it in Finder', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/a.ts': 'first line' })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'See `src/a.ts`.')

  await page.getByTestId('file-link').click({ button: 'right' })
  // The viewer does not open (right-click is not opening it), and the path goes to the reveal port
  await expect(page.getByTestId('overlay')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__mock.revealed)).toEqual(['src/a.ts'])
})

/**
 * A model-written href the browser would *interpret* never reaches the DOM: not a file,
 * not http(s)/mailto → the words stay words. The alternative is an attribute a scheme can
 * be smuggled into.
 */
test('a link that is neither a file nor a web URL renders as plain text', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'Do not click [here](foo://bar) or [there](packages/ui).')

  const md = page.getByTestId('markdown').last()
  await expect(md).toContainText('Do not click here or there.')
  await expect(md.locator('a')).toHaveCount(0)
  await expect(page.getByTestId('file-link')).toHaveCount(0)
})

/**
 * The Assistant has no project, so it has no root for a relative path to be relative
 * *to* — and guessing one from whatever project happens to be selected would open a file
 * of the same name from some other repository. The same sentence therefore links in a
 * project session and stays text here.
 */
test('the same path links in a project session and stays text in the Assistant', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/a.ts': 'first line' })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'Look at `src/a.ts`.')
  // In a project session the code span is wrapped in the button that opens it
  await expect(page.getByTestId('file-link')).toHaveText('src/a.ts')

  await page.getByTestId('assistant-button').click()
  // A session is born on its first message (#63)
  await page.getByTestId('assistant-input').fill('hello')
  await page.getByTestId('assistant-input').press('Enter')
  await expect(page.getByTestId('session-view')).toBeVisible()
  // The Assistant belongs to no project, so it is not the *focused* session — it is
  // reached by its own id, which is the same fact that makes its paths unresolvable
  const orcId: string = await page.evaluate(() => (window as any).__store.getState().assistantId)
  await agentSays(page, 'Look at `src/a.ts`.', orcId)

  const code = page.getByTestId('markdown').locator('code')
  await expect(code).toHaveText('src/a.ts')
  // Same words, no button around them — the span sits straight in the paragraph
  expect(await code.evaluate((el) => el.parentElement?.tagName)).toBe('P')
})

/** Put a tool call (and optionally its result) on the session that is on screen */
async function agentCalls(page: Page, tool: string, title: string, paths: string[], callId: string) {
  await page.evaluate(
    ({ tool, title, paths, callId }) => {
      const m = (window as any).__mock
      const id = (window as any).__store.getState().focusedSessionId
      m.emit({ type: 'tool_call', sessionId: id, callId, summary: { tool, title, paths } })
      m.emit({ type: 'tool_result', sessionId: id, callId, ok: true, summary: 'done' })
    },
    { tool, title, paths, callId },
  )
}

/**
 * The path in a tool card ("Read: /repo/src/a.ts") opens the file like a reply's link does (audit 2026-10,
 * item 6, #543). Only a file the same rule would link becomes one; the rest of the title stays text, and the
 * card still opens and closes from its header, with the mouse or the keyboard.
 */
test('the path in a tool card opens the file; a path outside the project stays text', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/a.ts': 'first line\nsecond line' })
  await newSession(page, 'alpha', 'work')
  await agentCalls(page, 'Read', 'Read: /tmp/alpha/src/a.ts', ['/tmp/alpha/src/a.ts'], 'c1')
  await agentCalls(page, 'Read', 'Read: /etc/hosts.conf', ['/etc/hosts.conf'], 'c2')

  await openFolds(page)
  await expect(page.getByTestId('tool-card')).toHaveCount(2)
  // Only the file inside the project is a link, and it reads as the title did
  const link = page.getByTestId('tool-card').first().getByTestId('file-link')
  await expect(link).toHaveText('/tmp/alpha/src/a.ts')
  await expect(page.getByTestId('tool-card').first().getByTestId('tool-card-title')).toHaveText('Read: /tmp/alpha/src/a.ts')
  await expect(page.getByTestId('tool-card').nth(1).getByTestId('file-link')).toHaveCount(0)
  await expect(page.getByTestId('tool-card').nth(1)).toContainText('Read: /etc/hosts.conf')

  // The keyboard reaches the link and the toggle separately; Enter on the link opens the viewer, not the card
  /*
   * This is the first time the viewer opens in the run, and its code is a lazy chunk: on a cold runner (the first test
   * of a WebKit worker, #681's CI: 12 s for the test, the viewer not there after 5 s) it can be late. So the whole step
   * is retried as a unit (focus, check the focus, Enter, wait for the viewer) inside a generous bound, instead of
   * trusting one Enter and a 5 s wait. A second Enter after the first opened only opens the same file again.
   */
  await expect(async () => {
    await link.focus()
    await expect(link).toBeFocused({ timeout: 1000 })
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('viewer-path')).toHaveText('src/a.ts', { timeout: 4000 })
  }).toPass({ timeout: 25_000 })
  await expect(page.getByTestId('code-viewer')).toContainText('second line')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('overlay')).toHaveCount(0)
  // And the pointer opens it the same way
  await link.click()
  await expect(page.getByTestId('viewer-path')).toHaveText('src/a.ts')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('overlay')).toHaveCount(0)
  await expect(page.getByTestId('tool-card-toggle').first()).toHaveAttribute('aria-expanded', 'false')

  // The header still toggles the card: its button, and the empty rest of the row
  await page.getByTestId('tool-card-toggle').first().click()
  await expect(page.getByTestId('tool-card-toggle').first()).toHaveAttribute('aria-expanded', 'true')
  await page.getByTestId('tool-card-toggle').first().press('Enter')
  await expect(page.getByTestId('tool-card-toggle').first()).toHaveAttribute('aria-expanded', 'false')
})

/**
 * A worktree session's links open its worktree's file (#1209). The agent changed the file there, so the main checkout's
 * copy is the old version, and a file only on its branch is not in the main checkout at all. The conversation resolved
 * its paths against the project's folder and the viewer read through the project, so the person reviewing the change
 * saw the old version or "not found". A path in the main checkout is outside the session's folder and stays text.
 */
test("a worktree session's link opens the worktree's file, not the main checkout's", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })
  await seedFiles(page, { 'src/a.ts': 'main checkout copy' })
  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').locator('input').check()
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()
  const sid = await page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
  const wt = `/mock/worktrees/${sid}`
  await page.evaluate(
    ({ id }: { id: string }) => {
      ;(window as any).__mock.sessionFiles.set(id, { 'src/a.ts': 'worktree copy', 'src/new.ts': 'only on the branch' })
    },
    { id: sid },
  )
  await agentSays(page, `Changed \`src/a.ts\`, added \`${wt}/src/new.ts\`, did not touch \`/tmp/alpha/src/a.ts\`.`)

  const links = page.getByTestId('file-link')
  await expect(links).toHaveText(['src/a.ts', `${wt}/src/new.ts`])

  await links.nth(0).click()
  await expect(page.getByTestId('viewer-path')).toHaveText('src/a.ts')
  await expect(page.getByTestId('code-viewer')).toContainText('worktree copy')
  await page.keyboard.press('Escape')

  await links.nth(1).click()
  await expect(page.getByTestId('viewer-path')).toHaveText('src/new.ts')
  await expect(page.getByTestId('code-viewer')).toContainText('only on the branch')
  await page.keyboard.press('Escape')

  // Revealing it in the file manager names the session too, so the host resolves it in the worktree
  await links.nth(0).dispatchEvent('contextmenu')
  await expect
    .poll(() => page.evaluate(() => (window as any).__mock.fileOps.filter((o: any) => o.op === 'reveal').at(-1)))
    .toMatchObject({ op: 'reveal', path: 'src/a.ts', sessionId: sid })
})
