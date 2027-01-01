import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './fixtures/control.js'
import { openSessionDialog } from './fixtures/new-session.js'
import { openFolds } from './fixtures/folds.js'

async function seedFiles(page: Page, files: Record<string, string>) {
  await page.evaluate((f: Record<string, string>) => {
    const m = (window as any).__mock
    m.fsState.files = { ...m.fsState.files, ...f }
  }, files)
}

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

test('a file that is not there is asked once while the paragraph that names it is written', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'I looked for `src/gone.ts`')
  const answer = page.getByTestId('msg-assistant')
  const code = await answer.locator('code').elementHandle()
  for (const word of [' in', ' every', ' folder', ' and', ' found', ' nothing']) {
    await agentSays(page, word)
    await expect(answer).toContainText(word)
  }
  expect(await page.evaluate(() => (window as any).__mock.existsAsked.flatMap((ask: { paths: string[] }) => ask.paths))).toEqual(['src/gone.ts'])
  expect(await code.evaluate((el) => el.isConnected)).toBe(true)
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

test('an absolute path inside the project opens; one outside it stays text', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/a.ts': 'first line' })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'Changed `/tmp/alpha/src/a.ts`, left `/etc/hosts.conf` alone.')

  const links = page.getByTestId('file-link')
  await expect(links).toHaveCount(1)
  await expect(links).toHaveText('/tmp/alpha/src/a.ts')

  await links.click()
  await expect(page.getByTestId('viewer-path')).toHaveText('src/a.ts')
})

test('`path:line` lands on that line, and says which one it landed on', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, {
    'big.ts': Array.from({ length: 400 }, (_, i) => `line ${i + 1} of the file`).join('\n'),
  })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'The bug is at `big.ts:300`.')

  await page.getByTestId('file-link').click()
  await expect(page.getByTestId('viewer-path')).toHaveText('big.ts')

  await expect(page.locator('[data-line="299"]')).toBeVisible()
  await expect(page.locator('[data-landed]')).toContainText('line 300 of the file')
})

test('`path:line` into a Markdown file shows its source, scrolled to that line', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, {
    'guide.md': Array.from({ length: 400 }, (_, i) => `line ${i + 1} of the guide`).join('\n'),
  })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'The step is at `guide.md:300`.')

  await page.getByTestId('file-link').click()
  await expect(page.getByTestId('viewer-path')).toHaveText('guide.md')
  await expect(page.getByTestId('viewer-markdown')).toHaveCount(0)
  await expect(page.locator('[data-landed]')).toContainText('line 300 of the guide')
  await expect(page.locator('[data-landed]')).toBeInViewport()
})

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

test('a path written from a subdirectory still opens (#39)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'Cli/Media/ImageSearch.cs': 'found me' })
  await newSession(page, 'alpha', 'work')
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.fs.readFile = async ({ path }: { path: string }) => {
      if (path !== 'Cli/Media/ImageSearch.cs') throw new Error('ENOENT: no such file or directory')
      return { text: 'found me', truncated: false, binary: false, bytes: 8 }
    }
    m.files.search = async () => [{ path: 'Cli/Media/ImageSearch.cs', name: 'ImageSearch.cs' }]
  })
  await agentSays(page, 'Look at `Media/ImageSearch.cs:2`.')

  await page.getByTestId('file-link').click()
  await expect(page.getByTestId('viewer-path')).toHaveText('Cli/Media/ImageSearch.cs')
  await expect(page.getByTestId('viewer-error')).toBeHidden()
})

test('when several files share the tail the viewer asks which one', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'app/Media/ImageSearch.cs': 'the app one', 'cli/Media/ImageSearch.cs': 'the cli one' })
  await newSession(page, 'alpha', 'work')
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.fs.readFile = async ({ path }: { path: string }) => {
      if (path !== 'app/Media/ImageSearch.cs') throw new Error('ENOENT: no such file or directory')
      return { text: 'the app one', truncated: false, binary: false, bytes: 11 }
    }
    m.files.search = async () => [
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

test('a markdown link to a project file opens the viewer', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/a.ts': 'first line' })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'I changed [the manager](src/a.ts) and left [the docs](https://example.com) alone.')

  await expect(page.getByTestId('markdown').locator('a')).toHaveText('the docs')
  const link = page.getByTestId('file-link')
  await expect(link).toHaveText('the manager')
  await link.click()
  await expect(page.getByTestId('viewer-path')).toHaveText('src/a.ts')
})

test('right-clicking a file link reveals it in Finder', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/a.ts': 'first line' })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'See `src/a.ts`.')

  await page.getByTestId('file-link').click({ button: 'right' })
  await expect(page.getByTestId('overlay')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => (window as any).__mock.revealed)).toEqual(['src/a.ts'])
})

test('the menu key on a file link reveals it once and does not open it (#3236)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/a.ts': 'first line' })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'See `src/a.ts`.')

  await page.getByTestId('file-link').focus()
  const revealed = () => page.evaluate(() => (window as any).__mock.revealed)
  await page.keyboard.down('Control')
  await page.keyboard.down('Enter')
  await expect.poll(revealed).toEqual(['src/a.ts'])
  await page.evaluate(() => document.activeElement!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
  await page.keyboard.up('Enter')
  await page.keyboard.up('Control')
  expect(await revealed()).toEqual(['src/a.ts'])
  await expect(page.getByTestId('overlay')).toHaveCount(0)
})

test('a link that is neither a file nor a web URL renders as plain text', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'Do not click [here](foo://bar) or [there](packages/ui).')

  const md = page.getByTestId('markdown').last()
  await expect(md).toContainText('Do not click here or there.')
  await expect(md.locator('a')).toHaveCount(0)
  await expect(page.getByTestId('file-link')).toHaveCount(0)
})

test('the same path links in a project session and stays text in the Assistant', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/a.ts': 'first line' })
  await newSession(page, 'alpha', 'work')
  await agentSays(page, 'Look at `src/a.ts`.')
  await expect(page.getByTestId('file-link')).toHaveText('src/a.ts')

  await page.getByTestId('assistant-button').click()
  await page.getByTestId('assistant-input').fill('hello')
  await page.getByTestId('assistant-input').press('Enter')
  await expect(page.getByTestId('session-view')).toBeVisible()
  const orcId: string = await page.evaluate(() => (window as any).__store.getState().assistantId)
  await agentSays(page, 'Look at `src/a.ts`.', orcId)

  const code = page.getByTestId('markdown').locator('code')
  await expect(code).toHaveText('src/a.ts')
  expect(await code.evaluate((el) => el.parentElement?.tagName)).toBe('P')
})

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

test('the path in a tool card opens the file; a path outside the project stays text', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedFiles(page, { 'src/a.ts': 'first line\nsecond line' })
  await newSession(page, 'alpha', 'work')
  await agentCalls(page, 'Read', 'Read: /tmp/alpha/src/a.ts', ['/tmp/alpha/src/a.ts'], 'c1')
  await agentCalls(page, 'Read', 'Read: /etc/hosts.conf', ['/etc/hosts.conf'], 'c2')

  await openFolds(page)
  await expect(page.getByTestId('tool-card')).toHaveCount(2)
  const link = page.getByTestId('tool-card').first().getByTestId('file-link')
  await expect(link).toHaveText('/tmp/alpha/src/a.ts')
  await expect(page.getByTestId('tool-card').first().getByTestId('tool-card-title')).toHaveText('Read: /tmp/alpha/src/a.ts')
  await expect(page.getByTestId('tool-card').nth(1).getByTestId('file-link')).toHaveCount(0)
  await expect(page.getByTestId('tool-card').nth(1)).toContainText('Read: /etc/hosts.conf')

  await expect(async () => {
    await link.focus()
    await expect(link).toBeFocused({ timeout: 1000 })
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('viewer-path')).toHaveText('src/a.ts', { timeout: 4000 })
  }).toPass({ timeout: 25_000 })
  await expect(page.getByTestId('code-viewer')).toContainText('second line')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('overlay')).toHaveCount(0)
  await link.click()
  await expect(page.getByTestId('viewer-path')).toHaveText('src/a.ts')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('overlay')).toHaveCount(0)
  await expect(page.getByTestId('tool-card-toggle').first()).toHaveAttribute('aria-expanded', 'false')

  await page.getByTestId('tool-card-toggle').first().click()
  await expect(page.getByTestId('tool-card-toggle').first()).toHaveAttribute('aria-expanded', 'true')
  await page.getByTestId('tool-card-toggle').first().press('Enter')
  await expect(page.getByTestId('tool-card-toggle').first()).toHaveAttribute('aria-expanded', 'false')
})

test('a tool card links a Windows path with a space in it; one outside the project stays text (#3501)', async ({ page }) => {
  await setup(page, { projects: ['C:/work/alpha'] })
  await seedFiles(page, { 'docs/my notes.txt': 'first line\nsecond line' })
  await newSession(page, 'alpha', 'work')
  await agentCalls(page, 'Read', 'Read: C:\\work\\alpha\\docs\\my notes.txt', ['C:\\work\\alpha\\docs\\my notes.txt'], 'c1')
  await agentCalls(page, 'Read', 'Read: C:\\other\\my notes.txt', ['C:\\other\\my notes.txt'], 'c2')

  await openFolds(page)
  await expect(page.getByTestId('tool-card')).toHaveCount(2)
  const link = page.getByTestId('tool-card').getByTestId('file-link')
  await expect(link).toHaveText(['C:\\work\\alpha\\docs\\my notes.txt'])
  await link.click()
  await expect(page.getByTestId('viewer-path')).toHaveText('docs/my notes.txt')
  await expect(page.getByTestId('code-viewer')).toContainText('second line')
})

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
      ;(window as any).__mock.sessionFiles.set(id, { 'src/a.ts': 'worktree copy', 'src/new.ts': 'only on the branch', 'packages/ui/src/short.ts': 'cited by its end' })
    },
    { id: sid },
  )
  await agentSays(page, `Changed \`src/a.ts\`, added \`${wt}/src/new.ts\`, did not touch \`/tmp/alpha/src/a.ts\`. See \`src/short.ts\`.`)

  const links = page.getByTestId('file-link')
  await expect(links).toHaveText(['src/a.ts', `${wt}/src/new.ts`, 'src/short.ts'])

  await links.nth(0).click()
  await expect(page.getByTestId('viewer-path')).toHaveText('src/a.ts')
  await expect(page.getByTestId('code-viewer')).toContainText('worktree copy')
  await page.keyboard.press('Escape')

  await links.nth(1).click()
  await expect(page.getByTestId('viewer-path')).toHaveText('src/new.ts')
  await expect(page.getByTestId('code-viewer')).toContainText('only on the branch')
  await page.keyboard.press('Escape')

  await page.evaluate((id) => {
    const m = (window as any).__mock
    const { readFile } = m.fs
    m.fs.readFile = async (asked: { path: string }) => {
      if (asked.path === 'src/short.ts') throw new Error('ENOENT: no such file or directory')
      return readFile(asked)
    }
    m.files.search = async ({ sessionId }: { sessionId?: string }) => (sessionId === id ? [{ path: 'packages/ui/src/short.ts', name: 'short.ts' }] : [])
  }, sid)
  await links.nth(2).click()
  await expect(page.getByTestId('viewer-path')).toHaveText('packages/ui/src/short.ts')
  await expect(page.getByTestId('code-viewer')).toContainText('cited by its end')
  await page.keyboard.press('Escape')

  await links.nth(0).dispatchEvent('contextmenu')
  await expect
    .poll(() => page.evaluate(() => (window as any).__mock.fileOps.filter((o: any) => o.op === 'reveal').at(-1)))
    .toMatchObject({ op: 'reveal', path: 'src/a.ts', sessionId: sid })
})
