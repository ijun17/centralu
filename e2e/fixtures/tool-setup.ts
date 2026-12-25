import { expect, test, type Page } from '@playwright/test'
import { setup } from './control.js'
import { openSessionDialog, startSession } from './new-session.js'
import { openMock } from './mock-page.js'
import { screenshots } from './screenshots.js'

type MockWindow = { __mock: any; __store: any }

type Setup = { state: string } & Record<string, unknown>
const centralu = (state: string, over: Record<string, unknown> = {}): Setup => ({ state, install: 'centralu', signIn: 'centralu', ...over })

async function antigravity(page: Page, setup: Setup, machine?: string): Promise<void> {
  await page.evaluate(
    ([s, box]: readonly [Setup, string | null]) => {
      const w = window as unknown as MockWindow
      const m = w.__mock
      const state = s.state
      const agy = {
        name: 'antigravity',
        label: 'Antigravity',
        mark: 'A',
        install: 'Installed from Centralu',
        login: 'Sign in with Google',
        installed: state !== 'not_installed' && state !== 'installing',
        loggedIn: state === 'ready',
        detail: 'agent 1.4.3',
        setup: s,
      }
      if (box) m.machineDetected = { ...m.machineDetected, [box]: [...m.detected.filter((t: any) => t.name !== 'antigravity'), agy] }
      else m.detected = [...m.detected.filter((t: any) => t.name !== 'antigravity'), agy]
      w.__store.setState({ tools: [...m.detected.filter((t: any) => t.name !== 'antigravity'), agy].map((t: any) => ({ name: t.name, label: t.label, mark: t.mark, install: t.install, login: t.login })) })
    },
    [setup, machine ?? null] as const,
  )
}

async function declareTools(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as MockWindow
    w.__store.setState({ tools: w.__mock.detected.map((t: any) => ({ name: t.name, label: t.label, mark: t.mark, install: t.install, login: t.login })) })
  })
}

async function signedOutDonuts(page: Page): Promise<void> {
  await page.evaluate(() => {
    const m = (window as unknown as MockWindow).__mock
    const claude = m.detected.find((t: any) => t.name === 'claude')
    m.detected = [
      { ...claude, loggedIn: false },
      { ...claude, name: 'antigravity', label: 'Antigravity', mark: 'A', loggedIn: false, setup: { state: 'signed_out', install: 'centralu', signIn: 'centralu' } },
    ]
    m.setConnectionState('disconnected')
  })
  await declareTools(page)
  await expect(page.getByTestId('connection')).toBeVisible()
  await page.evaluate(() => (window as unknown as MockWindow).__mock.setConnectionState('connected'))
  await expect(page.getByTestId('usage-donut-antigravity')).toBeVisible()
  await expect(page.getByTestId('usage-donut-codex')).toHaveCount(0)
}

async function told(page: Page, setup: Setup, tool = 'antigravity'): Promise<void> {
  await page.evaluate(([t, s]) => (window as unknown as MockWindow).__mock.emit({ type: 'tool_setup', tool: t, setup: s }), [tool, setup] as const)
}

const calls = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as MockWindow).__mock.setupCalls.map((c: { action: string; tool: string }) => `${c.action}:${c.tool}`))

const toolOf = (page: Page, id: string) => page.evaluate((x) => (window as unknown as MockWindow).__store.getState().sessions[x]?.tool as string, id)

async function pickAntigravity(page: Page): Promise<void> {
  await openSessionDialog(page, 'alpha')
  await page.getByTestId('tool-option-antigravity').click()
}

const WAYS = [
  { id: 'chatgpt', label: 'ChatGPT', needs: 'browser' },
  { id: 'chatgpt-code', label: 'ChatGPT with a code', needs: 'code' },
  { id: 'api-key', label: 'API key…', needs: 'key' },
]
const OPENCODE_WAYS = [
  { id: 'openai', label: 'ChatGPT', needs: 'code' },
  { id: 'github-copilot', label: 'GitHub Copilot', needs: 'code' },
  { id: 'xai', label: 'SuperGrok', needs: 'code' },
]
const ownSignIn = (state: string, over: Record<string, unknown> = {}): Setup => ({ state, install: 'terminal', signIn: 'terminal', ways: WAYS, ...over })

async function codex(page: Page, setup: Setup, machine?: string): Promise<void> {
  await page.evaluate(
    ([s, box]: readonly [Setup, string | null]) => {
      const m = (window as unknown as MockWindow).__mock
      const list = m.detected.map((t: any) => (t.name === 'codex' ? { ...t, loggedIn: s.state === 'ready', setup: s } : t))
      if (box) m.machineDetected = { ...m.machineDetected, [box]: list }
      else m.detected = list
    },
    [setup, machine ?? null] as const,
  )
}

async function pickCodex(page: Page): Promise<void> {
  await openSessionDialog(page, 'alpha')
  await page.getByTestId('tool-option-codex').click()
}

async function showsWhole(page: Page, line: string): Promise<void> {
  const cut = await page.getByTestId(line).evaluate((el) => {
    const shown = [...el.querySelectorAll('button, input, [data-testid$="-code"]')].filter((n) => {
      const r = n.getBoundingClientRect()
      return r.left < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1
    })
    return el.scrollWidth > el.clientWidth + 1 ? ['the line'] : shown.map((n) => n.textContent || n.tagName)
  })
  expect(cut).toEqual([])
}

async function everySignInState(page: Page, line: string, name: string): Promise<void> {
  const shot = async (state: string) => {
    await showsWhole(page, line)
    await screenshots(page, `${name}-${state}`)
  }
  const at = (s: string) => page.getByTestId(`${line}-${s}`)
  await expect(at('sign-in')).toBeVisible()
  await shot('1-signed-out')
  await at('sign-in').click()
  await expect(at('ways').getByRole('menuitem')).toHaveCount(3)
  await shot('2-ways')
  await at('way-chatgpt').click()
  await expect(page.getByTestId(line)).toContainText('Waiting for the browser…')
  await shot('3-browser')
  await at('stop-sign-in').click()
  await at('sign-in').click()
  await at('way-chatgpt-code').click()
  await expect(at('code')).toHaveText('ABCD-EFGHI')
  await shot('4-code')
  await at('stop-sign-in').click()
  await at('sign-in').click()
  await at('way-api-key').click()
  await expect(at('key')).toBeFocused()
  await shot('5-key')
  await at('drop-key').click()
  await told(page, ownSignIn('signed_out', { failure: { reason: 'failed', message: 'The code expired' } }), 'codex')
  await expect(at('retry-sign-in')).toBeVisible()
  await shot('6-failed')
}

async function openCodexUsage(page: Page): Promise<void> {
  await declareTools(page)
  await page.evaluate(() => (window as unknown as MockWindow).__mock.setConnectionState('disconnected'))
  await expect(page.getByTestId('connection')).toBeVisible()
  await page.evaluate(() => (window as unknown as MockWindow).__mock.setConnectionState('connected'))
  await expect(page.getByTestId('usage-donut-codex')).toHaveAttribute('data-signed-out', 'true')
  await page.getByTestId('usage-donut-codex').click()
}

export function signInWaysTests(): void {
  test.describe('signing in to a tool from its line (#3104)', () => {
    test.beforeEach(async ({ page }) => {
      await setup(page, { projects: ['/tmp/alpha'] })
    })

    test('Sign in opens the ways above the dialog; Escape closes them and not the dialog; the browser way waits with Stop, and a sign-in enables Start', async ({ page }) => {
      await codex(page, ownSignIn('signed_out'))
      await pickCodex(page)
      const line = page.getByTestId('tool-blocked')
      await expect(line).toContainText('Codex is not signed in.')
      const signIn = page.getByTestId('tool-blocked-sign-in')
      await signIn.click()
      const ways = page.getByTestId('tool-blocked-ways')
      await expect(ways.getByRole('menuitem')).toHaveText(['ChatGPT', 'ChatGPT with a code', 'API key…'])
      await page.keyboard.press('Escape')
      await expect(ways).toHaveCount(0)
      await expect(line).toBeVisible()

      await signIn.click()
      await page.getByTestId('tool-blocked-way-chatgpt').click()
      await expect(line).toContainText('Waiting for the browser…')
      await page.getByTestId('tool-blocked-stop-sign-in').click()
      await expect(line).toContainText('Codex is not signed in.')
      expect(await page.evaluate(() => (window as unknown as MockWindow).__mock.setupCalls.map((c: any) => [c.action, c.way ?? null]))).toEqual([['signIn', 'chatgpt'], ['cancelSignIn', null]])
      await told(page, ownSignIn('ready'), 'codex')
      await expect(page.getByTestId('create-session-confirm')).toBeEnabled()
      await expect(line).toHaveCount(0)
    })

    test('the ways are reached and picked with the keyboard, inside the dialog too', async ({ page }) => {
      await codex(page, ownSignIn('signed_out'))
      await page.evaluate(() => {
        const past = { externalId: 'ext-0', tool: 'codex', title: 'past conversation', updatedAt: Date.now(), createdAt: null, branch: null, imported: false, importedAs: null }
        ;(window as unknown as MockWindow).__mock.externalSessions = { supported: true, sessions: [past] }
      })
      await pickCodex(page)
      await expect(page.getByTestId('past-ext-0')).toBeVisible()
      await page.getByTestId('tool-blocked-sign-in').focus()
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('tool-blocked-ways')).toBeVisible()
      await page.keyboard.press('Tab')
      await expect(page.getByTestId('tool-blocked-way-chatgpt')).toBeFocused()
      await page.keyboard.press('ArrowDown')
      await expect(page.getByTestId('past-new')).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('tool-blocked-code')).toHaveText('ABCD-EFGHI')
    })

    test('the way with a code shows it and opens its page; a failure says why, and Retry opens the ways again', async ({ page }) => {
      await codex(page, ownSignIn('signed_out'))
      await pickCodex(page)
      const line = page.getByTestId('tool-blocked')
      await page.getByTestId('tool-blocked-sign-in').click()
      await page.getByTestId('tool-blocked-way-chatgpt-code').click()
      await expect(line).toContainText('Enter this code in the browser: ABCD-EFGHI')
      await page.getByTestId('tool-blocked-open-page').click()
      await expect.poll(() => page.evaluate(() => (window as unknown as MockWindow).__mock.openedUrls)).toEqual(['https://auth.example.com/device'])
      await expect(page.getByTestId('tool-blocked-copy-code')).toHaveText('Copy code')
      await told(page, ownSignIn('signed_out', { failure: { reason: 'failed', message: 'The code expired' } }), 'codex')
      await expect(line).toContainText('Sign-in did not finish: The code expired')
      await page.getByTestId('tool-blocked-retry-sign-in').click()
      await expect(page.getByTestId('tool-blocked-ways')).toBeVisible()
    })

    test('an API key is typed hidden and saved with Enter, without starting the session; a refused one stays for another try', async ({ page }) => {
      await codex(page, ownSignIn('signed_out'))
      await pickCodex(page)
      await page.evaluate(() => {
        const m = (window as unknown as MockWindow).__mock
        m.realSignInWithKey = m.agents.signInWithKey
        m.agents.signInWithKey = async (p: { key: string }) => {
          Reflect.set(window, 'sentKey', p.key)
          throw new Error('Codex is busy')
        }
      })
      await page.getByTestId('tool-blocked-sign-in').click()
      await page.getByTestId('tool-blocked-way-api-key').click()
      const field = page.getByTestId('tool-blocked-key')
      await expect(field).toBeFocused()
      await expect(field).toHaveAttribute('type', 'password')
      await expect(page.getByTestId('tool-blocked')).toContainText('Codex checks the key with your first message.')
      await expect(page.getByTestId('tool-blocked-save-key')).toBeDisabled()
      await field.fill(' sk-example ')
      await field.press('Enter')
      await expect(page.getByTestId('tool-blocked-error')).toHaveText('Codex is busy')
      await expect(field).toHaveValue(' sk-example ')
      expect(await page.evaluate(() => Reflect.get(window, 'sentKey') as string)).toBe('sk-example')
      expect(await page.evaluate(() => JSON.stringify((window as unknown as MockWindow).__store.getState()).includes('sk-example'))).toBe(false)
      await page.evaluate(() => {
        const m = (window as unknown as MockWindow).__mock
        m.agents.signInWithKey = m.realSignInWithKey
      })
      await page.getByTestId('tool-blocked-save-key').click()
      await expect(page.getByTestId('tool-blocked')).toHaveCount(0)
      await expect(page.getByTestId('create-session-confirm')).toBeEnabled()
    })

    test('on a linked machine a browser way stays listed and says why it is off, and the code way runs there', async ({ page }) => {
      await page.evaluate(() => (window as unknown as MockWindow).__mock.machines.add({ shell: 'posix', name: 'Box', sshTarget: 'me@box' }))
      await codex(page, ownSignIn('signed_out'), 'box')
      await page.getByTestId('add-project').click()
      await page.getByTestId('add-project-on-box').click()
      await page.getByTestId('add-remote-project-path').fill('/srv/beta')
      await page.getByTestId('add-remote-project-confirm').click()
      await expect(page.getByTestId('add-remote-project-dialog')).toHaveCount(0)
      await openSessionDialog(page, 'beta')
      await page.getByTestId('tool-option-codex').click()
      await page.getByTestId('tool-blocked-sign-in').click()
      const browser = page.getByTestId('tool-blocked-way-chatgpt')
      await expect(browser).toBeDisabled()
      await expect(browser).toHaveAttribute('title', 'Opens a browser on Box. Sign in there.')
      await page.getByTestId('tool-blocked-way-chatgpt-code').click()
      await expect(page.getByTestId('tool-blocked-code')).toHaveText('ABCD-EFGHI')
      await codex(page, ownSignIn('ready'), 'box')
      await expect(page.getByTestId('tool-blocked')).toHaveCount(0)
    })

    test('in the usage panel, a click on a way starts it and the panel stays open; Escape closes one layer at a time', async ({ page }) => {
      await codex(page, ownSignIn('signed_out'))
      await openCodexUsage(page)
      const line = page.getByTestId('usage-signed-out-line')
      await page.getByTestId('usage-signed-out-line-sign-in').click()
      await expect(page.getByTestId('usage-signed-out-line-ways')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('usage-signed-out-line-ways')).toHaveCount(0)
      await expect(line).toBeVisible()
      await page.getByTestId('usage-signed-out-line-sign-in').click()
      await page.getByTestId('usage-signed-out-line-way-chatgpt').click()
      await expect(line).toContainText('Waiting for the browser…')
      await page.getByTestId('usage-signed-out-line-stop-sign-in').click()
      await expect(line).toContainText('Codex is not signed in.')
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('usage-drop')).toHaveCount(0)
    })

    test('no state of the line is cut off: in the usage panel, and in the dialog of a narrow window', async ({ page }) => {
      await codex(page, ownSignIn('signed_out'))
      await openCodexUsage(page)
      await everySignInState(page, 'usage-signed-out-line', 'panel')
      await page.keyboard.press('Escape')
      await told(page, ownSignIn('signed_out'), 'codex')
      await pickCodex(page)
      await page.setViewportSize({ width: 360, height: 720 })
      await everySignInState(page, 'tool-blocked', 'narrow')
    })

    test('the empty session offers the same ways', async ({ page }) => {
      await codex(page, ownSignIn('signed_out'))
      await startSession(page, 'alpha')
      await page.getByTestId('session-start-tool-codex').click()
      await page.getByTestId('session-start-tool-blocked-sign-in').click()
      await expect(page.getByTestId('session-start-tool-blocked-ways').getByRole('menuitem')).toHaveCount(3)
    })

    test('a session whose own tool is signed out offers the ways at its start without a pick, and the line leaves once it is signed in', async ({ page }) => {
      const id = await startSession(page, 'alpha')
      await page.getByTestId('session-start-tool-codex').click()
      await expect.poll(() => toolOf(page, id)).toBe('codex')
      await expect(page.getByTestId('session-start-tool-blocked')).toHaveCount(0)
      await codex(page, ownSignIn('signed_out'))
      await told(page, ownSignIn('signed_out'), 'codex')

      const line = page.getByTestId('session-start-tool-blocked')
      const at = (s: string) => page.getByTestId(`session-start-tool-blocked-${s}`)
      await expect(line).toContainText('Codex is not signed in.')
      await expect(page.getByTestId('session-start-tool-codex')).toHaveAttribute('aria-checked', 'true')
      await at('sign-in').click()
      await expect(at('ways').getByRole('menuitem')).toHaveText(['ChatGPT', 'ChatGPT with a code', 'API key…'])
      await at('way-chatgpt').click()
      await expect(line).toContainText('Waiting for the browser…')
      await codex(page, ownSignIn('ready'))
      await told(page, ownSignIn('ready'), 'codex')
      await expect(line).toHaveCount(0)
      expect(await toolOf(page, id)).toBe('codex')
    })

    test("a key typed for one tool, its refusal and its wait are not kept for the next tool's line", async ({ page }) => {
      await page.evaluate(
        (s) => {
          const m = (window as unknown as MockWindow).__mock
          m.detected = m.detected.map((t: any) => (t.name === 'codex' || t.name === 'claude' ? { ...t, loggedIn: false, setup: s } : t))
          const answers = [() => Promise.reject(new Error('Codex is busy')), () => new Promise(() => {})]
          m.agents.signInWithKey = () => answers.shift()!()
        },
        ownSignIn('signed_out'),
      )
      await pickCodex(page)
      const saveKey = async () => {
        await page.getByTestId('tool-blocked-sign-in').click()
        await page.getByTestId('tool-blocked-way-api-key').click()
        await page.getByTestId('tool-blocked-key').fill('typed for codex')
        await page.getByTestId('tool-blocked-save-key').click()
      }
      await saveKey()
      await expect(page.getByTestId('tool-blocked-error')).toHaveText('Codex is busy')
      await page.getByTestId('tool-option-claude').click()
      await expect(page.getByTestId('tool-blocked')).toContainText('is not signed in.')
      await expect(page.getByTestId('tool-blocked-key')).toHaveCount(0)
      await expect(page.getByTestId('tool-blocked-error')).toHaveCount(0)

      await page.getByTestId('tool-option-codex').click()
      await saveKey()
      await expect(page.getByTestId('tool-blocked-save-key')).toBeDisabled()
      await page.getByTestId('tool-option-claude').click()
      await expect(page.getByTestId('tool-blocked-sign-in')).toBeEnabled()
    })
  })

  test('the first-run card offers the ways to sign in (#3104)', async ({ page }) => {
    await openMock(page)
    await expect(page.getByTestId('intro')).toBeVisible()
    await codex(page, ownSignIn('signed_out'))
    await page.getByTestId('redetect').click()
    await page.getByTestId('intro-card-codex-setup-sign-in').click()
    await expect(page.getByTestId('intro-card-codex-setup-ways').getByRole('menuitem')).toHaveCount(3)
  })

  test("OpenCode's first-run card adds a provider with a code without picking the tool, says it once it is signed in, and stays pickable (#3104)", async ({ page }) => {
    await openMock(page)
    await expect(page.getByTestId('intro')).toBeVisible()
    const detail = (signedIn: string) => `opencode 1.19.6${signedIn} · run opencode auth login in a terminal to add other providers`
    const openCode = (over: Record<string, unknown> = {}): Setup => ({ state: 'ready', install: 'terminal', signIn: 'none', ways: OPENCODE_WAYS, ...over })
    const detects = (said: string) =>
      page.evaluate(
        ([s, d]: readonly [Setup, string]) => {
          const m = (window as unknown as MockWindow).__mock
          const claude = m.detected.find((t: any) => t.name === 'claude')
          m.detected = [claude, { ...claude, name: 'opencode', label: 'OpenCode', mark: 'O', login: 'opencode auth login', installed: true, loggedIn: true, detail: d, setup: s }]
        },
        [openCode(), said] as const,
      )
    await detects(detail(''))
    await page.getByTestId('redetect').click()
    const line = page.getByTestId('intro-card-opencode-setup')
    const at = (s: string) => page.getByTestId(`intro-card-opencode-setup-${s}`)
    await expect(line).toContainText('Free models need no sign-in.')
    await screenshots(page, 'opencode-1-card')
    await at('sign-in').click()
    await expect(at('ways').getByRole('menuitem')).toHaveText(['ChatGPT', 'GitHub Copilot', 'SuperGrok'])
    await screenshots(page, 'opencode-2-ways')
    await at('way-openai').click()
    await expect(at('code')).toHaveText('ABCD-EFGHI')
    await showsWhole(page, 'intro-card-opencode-setup')
    await screenshots(page, 'opencode-3-code')
    await at('stop-sign-in').click()
    await expect(line).toContainText('Free models need no sign-in.')
    await told(page, openCode({ failure: { reason: 'failed', message: 'OpenCode did not finish the sign-in' } }), 'opencode')
    await expect(at('retry-sign-in')).toBeVisible()
    await screenshots(page, 'opencode-4-failed')
    await at('retry-sign-in').click()
    await at('way-xai').click()
    await detects(detail(' · signed in to SuperGrok'))
    await told(page, openCode(), 'opencode')
    await expect(page.getByTestId('intro-card-opencode-run')).toContainText('signed in to SuperGrok')
    await expect(page.getByTestId('intro')).toBeVisible()
    await page.getByTestId('intro-card-opencode-run').click()
    await expect(page.getByTestId('intro')).toHaveCount(0)
  })
}

export function toolSetupTests(): void {
  test.describe('a tool\'s setup line (#59)', () => {
    test.beforeEach(async ({ page }) => {
      await setup(page, { projects: ['/tmp/alpha'] })
    })

    test('not installed: Install, then progress with Stop, a failure with its reason and Retry', async ({ page }) => {
      await antigravity(page, centralu('not_installed'))
      await pickAntigravity(page)
      const line = page.getByTestId('tool-blocked')
      await expect(line).toContainText('Antigravity is not installed.')
      await expect(page.getByTestId('create-session-confirm')).toBeDisabled()

      await page.getByTestId('tool-blocked-install').click()
      await expect.poll(() => calls(page)).toEqual(['install:antigravity'])
      await expect(line).toHaveAttribute('data-setup', 'installing')
      await expect(page.getByTestId('tool-blocked-progress-text')).toContainText('Installing Antigravity… 0%')

      await told(page, centralu('installing', { progress: { received: 50, total: 100 } }))
      await expect(page.getByTestId('tool-blocked-progress-text')).toContainText('50%')
      await expect(page.getByTestId('tool-blocked-progress')).toHaveAttribute('aria-valuenow', '50')

      await expect(page.getByTestId('tool-blocked-stop-install')).toHaveText('Stop')
      await page.getByTestId('tool-blocked-stop-install').click()
      await expect.poll(() => calls(page)).toEqual(['install:antigravity', 'cancelInstall:antigravity'])
      await expect(line).toHaveAttribute('data-setup', 'install')

      await told(page, centralu('not_installed', { failure: { reason: 'network', message: 'The download stopped.' } }))
      await expect(line).toContainText('Could not install Antigravity: The download stopped.')
      await page.getByTestId('tool-blocked-retry-install').click()
      await expect.poll(() => calls(page)).toEqual(['install:antigravity', 'cancelInstall:antigravity', 'install:antigravity'])
      await expect(line).toHaveAttribute('data-setup', 'installing')

      await told(page, centralu('signed_out'))
      await expect(line).toHaveAttribute('data-setup', 'sign_in')
    })

    test("the app is installed but Centralu's connection is not: the line says so, and Install works as before", async ({ page }) => {
      await antigravity(page, centralu('not_installed', { appFound: true }))
      await pickAntigravity(page)
      const line = page.getByTestId('tool-blocked')
      await expect(line).toContainText("Antigravity is installed on this computer. Install Centralu's connection to it here.")
      await expect(line).toHaveAttribute('data-setup', 'install_app_found')
      await page.getByTestId('tool-blocked-install').click()
      await expect.poll(() => calls(page)).toEqual(['install:antigravity'])
      await expect(line).toHaveAttribute('data-setup', 'installing')
      expect(await page.evaluate(() => (window as unknown as MockWindow).__mock.detected.find((t: any) => t.name === 'antigravity').setup.appFound)).toBeUndefined()
    })

    test('on a linked machine the sentence names that machine', async ({ page }) => {
      await page.evaluate(() => (window as unknown as MockWindow).__mock.machines.add({ shell: 'posix', name: 'Box', sshTarget: 'me@box' }))
      await antigravity(page, centralu('ready'))
      await antigravity(page, centralu('not_installed', { appFound: true }), 'box')
      await page.getByTestId('add-project').click()
      await page.getByTestId('add-project-on-box').click()
      await page.getByTestId('add-remote-project-path').fill('/srv/beta')
      await page.getByTestId('add-remote-project-confirm').click()
      await expect(page.getByTestId('add-remote-project-dialog')).toHaveCount(0)
      await openSessionDialog(page, 'beta')
      await page.getByTestId('tool-option-antigravity').click()
      await expect(page.getByTestId('tool-blocked')).toContainText("Antigravity is installed on Box. Install Centralu's connection to it here.")
    })

    test('signed out: Sign in, waiting for the browser with Stop, then the line fades out and Start enables', async ({ page }) => {
      await antigravity(page, centralu('signed_out'))
      await pickAntigravity(page)
      const line = page.getByTestId('tool-blocked')
      await expect(line).toContainText('Antigravity needs a Google sign-in.')
      await expect(page.getByTestId('create-session-confirm')).toBeDisabled()

      await page.getByTestId('tool-blocked-sign-in').click()
      await expect.poll(() => calls(page)).toEqual(['signIn:antigravity'])
      await expect(line).toContainText('Waiting for the browser…')
      await expect(page.getByTestId('tool-blocked-stop-sign-in')).toHaveText('Stop')
      await page.getByTestId('tool-blocked-stop-sign-in').click()
      await expect(line).toHaveAttribute('data-setup', 'sign_in')
      await page.getByTestId('tool-blocked-sign-in').click()

      await told(page, centralu('ready', { plan: { name: 'Free' } }))
      await expect(page.getByTestId('create-session-confirm')).toBeEnabled()
      await expect(line).toHaveCount(0)
    })

    test('the 5-minute timeout says so and offers Sign in again', async ({ page }) => {
      await antigravity(page, centralu('signing_in'))
      await pickAntigravity(page)
      await expect(page.getByTestId('tool-blocked')).toContainText('Waiting for the browser…')
      await told(page, centralu('signed_out', { failure: { reason: 'timed_out', message: 'Sign-in timed out' } }))
      await expect(page.getByTestId('tool-blocked')).toContainText('Sign-in timed out.')
      await page.getByTestId('tool-blocked-retry-sign-in').click()
      await expect(page.getByTestId('tool-blocked')).toContainText('Waiting for the browser…')
      expect(await calls(page)).toEqual(['signIn:antigravity'])
    })

    test('an action the host refuses says why and leaves the line as it was', async ({ page }) => {
      await antigravity(page, centralu('signed_out'))
      await pickAntigravity(page)
      await page.evaluate(() => {
        ;(window as unknown as MockWindow).__mock.agents.signIn = async () => {
          throw new Error('Antigravity is busy')
        }
      })
      await page.getByTestId('tool-blocked-sign-in').click()
      await expect(page.getByTestId('tool-blocked-error')).toHaveText('Antigravity is busy')
      await expect(page.getByTestId('tool-blocked')).toHaveAttribute('data-setup', 'sign_in')
    })

    test('a tool the host is told signed in elsewhere enables Start without asking detect again', async ({ page }) => {
      await antigravity(page, centralu('signed_out'))
      await pickAntigravity(page)
      await expect(page.getByTestId('create-session-confirm')).toBeDisabled()
      await told(page, centralu('ready'))
      await expect(page.getByTestId('create-session-confirm')).toBeEnabled()
    })

    test('install progress does not make the top bar and the pickers ask again', async ({ page }) => {
      await antigravity(page, centralu('not_installed'))
      await pickAntigravity(page)
      await page.getByTestId('tool-blocked-install').click()
      await expect(page.getByTestId('tool-blocked')).toHaveAttribute('data-setup', 'installing')
      await page.evaluate(() => {
        const m = (window as unknown as MockWindow).__mock
        m.asked = 0
        const real = m.agents.detect.bind(m.agents)
        m.agents.detect = ({ machine }: { machine?: string } = {}) => {
          m.asked++
          return real({ machine })
        }
      })
      for (const received of [10, 20, 30, 40]) await told(page, centralu('installing', { progress: { received, total: 100 } }))
      await expect(page.getByTestId('tool-blocked-progress-text')).toContainText('40%')
      expect(await page.evaluate(() => (window as unknown as MockWindow).__mock.asked)).toBe(0)
    })

    test('after the host comes back, a setup it said before is not believed over what it says now', async ({ page }) => {
      await antigravity(page, centralu('signed_out'))
      await pickAntigravity(page)
      await page.getByTestId('tool-blocked-sign-in').click()
      await expect(page.getByTestId('tool-blocked')).toHaveAttribute('data-setup', 'signing_in')
      await page.evaluate(() => {
        const m = (window as unknown as MockWindow).__mock
        m.detected = m.detected.map((t: any) => (t.name === 'antigravity' ? { ...t, setup: { state: 'signed_out', install: 'centralu', signIn: 'centralu' } } : t))
        m.setConnectionState('disconnected')
      })
      await expect(page.getByTestId('connection')).toBeVisible()
      await page.evaluate(() => (window as unknown as MockWindow).__mock.setConnectionState('connected'))
      await expect(page.getByTestId('tool-blocked')).toHaveAttribute('data-setup', 'sign_in')
    })

    test('the line that fades out keeps the words of its own tool', async ({ page }) => {
      await page.evaluate(() => {
        const m = (window as unknown as MockWindow).__mock
        m.detected = m.detected.map((t: any) => (t.name === 'codex' ? { ...t, installed: true, loggedIn: false } : t))
      })
      await openSessionDialog(page, 'alpha')
      await page.getByTestId('tool-option-codex').click()
      await expect(page.getByTestId('tool-blocked')).toContainText('Codex needs a login')
      await page.getByTestId('tool-option-claude').click()
      await expect(page.getByTestId('tool-blocked')).not.toContainText('Claude Code')
      await expect(page.getByTestId('tool-blocked')).toHaveCount(0)
    })

    test('a tool the list of that machine does not have is not found there, not an empty line', async ({ page }) => {
      await page.evaluate(() => (window as unknown as MockWindow).__mock.machines.add({ shell: 'posix', name: 'Box', sshTarget: 'me@box' }))
      await antigravity(page, centralu('ready'))
      await page.evaluate(() => {
        const m = (window as unknown as MockWindow).__mock
        m.machineDetected = { ...m.machineDetected, box: m.detected.filter((t: any) => t.name !== 'antigravity') }
      })
      await page.getByTestId('add-project').click()
      await page.getByTestId('add-project-on-box').click()
      await page.getByTestId('add-remote-project-path').fill('/srv/beta')
      await page.getByTestId('add-remote-project-confirm').click()
      await expect(page.getByTestId('add-remote-project-dialog')).toHaveCount(0)
      await openSessionDialog(page, 'beta')
      await page.getByTestId('tool-option-antigravity').click()
      await expect(page.getByTestId('tool-blocked')).toHaveText('Antigravity not found (not installed)')
    })

    test('a sign-in running on a linked machine has no Cancel here', async ({ page }) => {
      await page.evaluate(() => (window as unknown as MockWindow).__mock.machines.add({ shell: 'posix', name: 'Box', sshTarget: 'me@box' }))
      await antigravity(page, centralu('ready'))
      await antigravity(page, centralu('signing_in'), 'box')
      await page.getByTestId('add-project').click()
      await page.getByTestId('add-project-on-box').click()
      await page.getByTestId('add-remote-project-path').fill('/srv/beta')
      await page.getByTestId('add-remote-project-confirm').click()
      await expect(page.getByTestId('add-remote-project-dialog')).toHaveCount(0)
      await openSessionDialog(page, 'beta')
      await page.getByTestId('tool-option-antigravity').click()
      await expect(page.getByTestId('tool-blocked')).toHaveText('Antigravity needs a Google sign-in. Sign in on Box.')
      await expect(page.getByTestId('tool-blocked').getByRole('button')).toHaveCount(0)
    })

    test('Claude Code keeps its terminal hint, and the sign-in of Antigravity is not offered for it', async ({ page }) => {
      await page.evaluate(() => {
        const m = (window as unknown as MockWindow).__mock
        m.detected = m.detected.map((t: any) => (t.name === 'codex' ? { ...t, installed: true, loggedIn: false } : t))
      })
      await openSessionDialog(page, 'alpha')
      await page.getByTestId('tool-option-codex').click()
      await expect(page.getByTestId('tool-blocked')).toHaveText('Codex needs a login — run codex login in a terminal')
      await expect(page.getByTestId('tool-blocked-sign-in')).toHaveCount(0)
      await expect(page.getByTestId('tool-blocked-install')).toHaveCount(0)
    })

    test('a linked machine: the line says to sign in there, and has no button', async ({ page }) => {
      await page.evaluate(() => (window as unknown as MockWindow).__mock.machines.add({ shell: 'posix', name: 'Box', sshTarget: 'me@box' }))
      await antigravity(page, centralu('ready'))
      await antigravity(page, centralu('signed_out'), 'box')
      await page.getByTestId('add-project').click()
      await page.getByTestId('add-project-on-box').click()
      await page.getByTestId('add-remote-project-path').fill('/srv/beta')
      await page.getByTestId('add-remote-project-confirm').click()
      await expect(page.getByTestId('add-remote-project-dialog')).toHaveCount(0)
      await openSessionDialog(page, 'beta')
      await page.getByTestId('tool-option-antigravity').click()
      await expect(page.getByTestId('tool-blocked')).toHaveText('Antigravity needs a Google sign-in. Sign in on Box.')
      await expect(page.getByTestId('tool-blocked').getByRole('button')).toHaveCount(0)
      await expect(page.getByTestId('create-session-confirm')).toBeDisabled()
    })

    test('an account that is not eligible: Verify account opens Google\'s address, then Sign in again', async ({ page }) => {
      const uri = 'https://accounts.google.com/verify?x=1'
      await antigravity(page, centralu('signed_out', { failure: { reason: 'ineligible', message: 'Google did not set up Antigravity for this account', verifyUri: uri } }))
      await pickAntigravity(page)
      const line = page.getByTestId('tool-blocked')
      await expect(line).toContainText('Google needs to verify this account.')
      await page.getByTestId('tool-blocked-verify').click()
      await expect.poll(() => page.evaluate(() => (window as unknown as MockWindow).__mock.openedUrls)).toEqual([uri])
      await page.getByTestId('tool-blocked-sign-in').click()
      await expect(line).toContainText('Waiting for the browser…')

      await told(page, centralu('signed_out', { failure: { reason: 'ineligible', message: 'no' } }))
      await expect(line).toContainText('Google did not set up Antigravity for this account.')
      await expect(page.getByTestId('tool-blocked-verify')).toHaveCount(0)
    })
  })

  test.describe("the empty session's tool capsule (#59, owner 2026-10-28)", () => {
    const likeTheRealAdapter = (page: Page) => page.evaluate(() => ((window as unknown as MockWindow).__mock.capabilityLimits.antigravity = { keepsRepoFilesOut: false }))

    test('a tool Centralu sets up is shown dimmed before it is ready; picking it takes the fill and shows the line, ready does not switch the session, and one more click does', async ({ page }) => {
      await setup(page, { projects: ['/tmp/alpha'], trusted: true })
      await likeTheRealAdapter(page)
      await antigravity(page, centralu('not_installed'))
      const id = await startSession(page, 'alpha')
      const radio = page.getByTestId('session-start-tool-antigravity')
      await expect(radio).toBeVisible()
      await expect(radio).toHaveClass(/(^|\s)opacity-50(\s|$)/)
      await page.evaluate(() => {
        const m = (window as unknown as MockWindow).__mock
        m.detected = m.detected.map((t: any) => (t.name === 'codex' ? { ...t, installed: false, loggedIn: false } : t))
      })

      await radio.click()
      await expect(radio).toHaveAttribute('aria-checked', 'true')
      await expect(page.getByTestId('session-start-tool-claude')).toHaveAttribute('aria-checked', 'false')
      expect(await toolOf(page, id)).toBe('claude')
      const line = page.getByTestId('session-start-tool-blocked')
      await expect(line).toContainText('Antigravity is not installed.')
      await line.getByTestId('session-start-tool-blocked-install').click()
      await expect(line).toHaveAttribute('data-setup', 'installing')
      await told(page, centralu('signed_out'))
      await page.evaluate(() => {
        const m = (window as unknown as MockWindow).__mock
        m.detected = m.detected.map((t: any) => (t.name === 'antigravity' ? { ...t, installed: true } : t))
      })
      await expect(line).toContainText('Antigravity needs a Google sign-in.')
      await line.getByTestId('session-start-tool-blocked-sign-in').click()
      await expect(line).toContainText('Waiting for the browser…')

      await told(page, centralu('ready'))
      await expect(line).toHaveCount(0)
      await expect(page.getByTestId('session-start-tool-claude')).toHaveAttribute('aria-checked', 'true')
      await expect(radio).toHaveAttribute('aria-checked', 'false')
      await expect(radio).not.toHaveClass(/(^|\s)opacity-50(\s|$)/)
      expect(await toolOf(page, id)).toBe('claude')
      await radio.click()
      await expect.poll(() => toolOf(page, id)).toBe('antigravity')
      await expect(page.getByTestId('session-start-tool-codex')).toHaveCount(0)
    })

    test("picking the session's own tool again moves the look back and folds the line; a running install keeps running, and finishing switches nothing", async ({ page }) => {
      await setup(page, { projects: ['/tmp/alpha'], trusted: true })
      await likeTheRealAdapter(page)
      await antigravity(page, centralu('not_installed'))
      const id = await startSession(page, 'alpha')
      const radio = page.getByTestId('session-start-tool-antigravity')
      const claude = page.getByTestId('session-start-tool-claude')
      await radio.click()
      await page.getByTestId('session-start-tool-blocked-install').click()
      await expect(page.getByTestId('session-start-tool-blocked')).toHaveAttribute('data-setup', 'installing')

      await claude.click()
      await expect(page.getByTestId('session-start-tool-blocked')).toHaveCount(0)
      await expect(claude).toHaveAttribute('aria-checked', 'true')
      await expect(radio).toHaveAttribute('aria-checked', 'false')
      await expect(radio).toHaveClass(/(^|\s)opacity-50(\s|$)/)
      expect(await calls(page)).toEqual(['install:antigravity'])
      await told(page, centralu('signed_out'))
      await told(page, centralu('ready'))
      await page.evaluate(() => {
        const m = (window as unknown as MockWindow).__mock
        m.detected = m.detected.map((t: any) => (t.name === 'antigravity' ? { ...t, installed: true, loggedIn: true } : t))
      })
      await expect(radio).not.toHaveClass(/(^|\s)opacity-50(\s|$)/)
      await expect(claude).toHaveAttribute('aria-checked', 'true')
      await expect(page.getByTestId('session-start-tool-blocked')).toHaveCount(0)
      expect(await toolOf(page, id)).toBe('claude')
    })
  })

  test.describe('first run (#59)', () => {
    for (const [name, tool, action] of [
      ['not installed', { installed: false, loggedIn: false, setup: { state: 'not_installed', install: 'centralu', signIn: 'centralu' } }, 'install'],
      ['installed, signed out', { installed: true, loggedIn: false, setup: { state: 'signed_out', install: 'centralu', signIn: 'centralu' } }, 'sign-in'],
      ['installed and signed in', { installed: true, loggedIn: true, setup: { state: 'ready', install: 'centralu', signIn: 'centralu' } }, null],
    ] as const) {
      test(`the first-run card of Antigravity (${name}) is not refused: ${action ? `its ${action} is in the card` : 'it can be picked'}`, async ({ page }) => {
        await openMock(page)
        await expect(page.getByTestId('intro')).toBeVisible()
        await page.evaluate((t) => {
          const m = (window as unknown as MockWindow).__mock
          m.capabilityLimits.antigravity = { keepsRepoFilesOut: false }
          const claude = m.detected.find((x: any) => x.name === 'claude')
          m.detected = [claude, { name: 'antigravity', label: 'Antigravity', mark: 'A', install: 'Installed from Centralu', login: 'Sign in with Google', detail: 'agent 1.4.3', ...t }]
        }, tool)
        await page.getByTestId('redetect').click()
        const card = page.getByTestId('intro-card-antigravity')
        await expect(card).toBeVisible()
        await expect(page.getByTestId('intro-card-antigravity-status')).toHaveCount(0)
        await expect(card).not.toContainText('runs only in trusted projects')
        if (action) {
          await expect(page.getByTestId(`intro-card-antigravity-setup-${action}`)).toBeVisible()
          await expect(card).not.toHaveAttribute('role', 'button')
        } else {
          await expect(page.getByTestId('intro-card-antigravity-setup')).toHaveCount(0)
          await expect(card).toHaveAttribute('role', 'button')
          await expect(card).toContainText('agent 1.4.3')
        }
      })
    }
  })

  test.describe('the top bar: a signed-out donut for a tool installed but signed out (#59)', () => {
    test.beforeEach(async ({ page }) => {
      await setup(page, { projects: ['/tmp/alpha'] })
    })

    test('Claude Code, Codex, Grok and Antigravity each get one when signed out; a missing tool and OpenCode do not', async ({ page }) => {
      await page.evaluate(() => {
        const m = (window as unknown as MockWindow).__mock
        const claude = m.detected.find((t: any) => t.name === 'claude')
        const mk = (name: string, over: object) => ({ ...claude, name, label: name, mark: name.slice(0, 1).toUpperCase(), ...over })
        m.detected = [
          { ...claude, loggedIn: false },
          mk('codex', { loggedIn: false }),
          mk('grok', { loggedIn: false }),
          mk('antigravity', { loggedIn: false, setup: { state: 'signed_out', install: 'centralu', signIn: 'centralu' } }),
          mk('opencode', { loggedIn: true, setup: { state: 'ready', install: 'terminal', signIn: 'none' } }),
          mk('absent', { installed: false, loggedIn: false }),
        ]
      })
      await declareTools(page)
      await page.evaluate(() => (window as unknown as MockWindow).__mock.setConnectionState('disconnected'))
      await expect(page.getByTestId('connection')).toBeVisible()
      await page.evaluate(() => (window as unknown as MockWindow).__mock.setConnectionState('connected'))
      for (const tool of ['claude', 'codex', 'grok', 'antigravity']) {
        await expect(page.getByTestId(`usage-donut-${tool}`)).toHaveAttribute('data-signed-out', 'true')
      }
      await expect(page.getByTestId('usage-donut-opencode')).not.toHaveAttribute('data-signed-out', 'true')
      await expect(page.getByTestId('usage-donut-absent')).toHaveCount(0)
      await expect(page.getByTestId('usage-no-agent')).toHaveCount(0)
    })

    test('its tooltip says it is not signed in; Antigravity\'s panel signs in, Claude Code\'s says how from a terminal', async ({ page }) => {
      await signedOutDonuts(page)
      const agy = page.getByTestId('usage-donut-antigravity')
      await agy.hover()
      await expect(page.getByTestId('usage-donut-tip-antigravity')).toContainText('Not signed in')

      await page.getByTestId('usage-donut-claude').click()
      await expect(page.getByTestId('usage-drop-title')).toHaveText('Claude Code')
      await expect(page.getByTestId('usage-signed-out-line')).toContainText('Claude Code is not signed in. Run claude auth login in a terminal.')

      await agy.click()
      await expect(page.getByTestId('usage-drop-title')).toHaveText('Antigravity')
      await expect(page.getByTestId('usage-signed-out-line')).toContainText('Antigravity needs a Google sign-in.')
      await page.getByTestId('usage-signed-out-line-sign-in').click()
      await expect(page.getByTestId('usage-signed-out-line')).toContainText('Waiting for the browser…')

      await told(page, centralu('ready'))
      await expect(agy).not.toHaveAttribute('data-signed-out', 'true')
      await expect(page.getByTestId('usage-signed-out')).toHaveCount(0)
    })

    test("a sign-in started from the donut stays in view while the browser is in front: the wait, Stop, then why it failed (#2953)", async ({ page }) => {
      await signedOutDonuts(page)
      await page.getByTestId('usage-donut-antigravity').click()
      await page.getByTestId('usage-signed-out-line-sign-in').click()
      await expect(page.getByTestId('usage-signed-out-line')).toContainText('Waiting for the browser…')

      await page.evaluate(() => window.dispatchEvent(new Event('blur')))
      expect(await page.evaluate(() => (window as unknown as MockWindow).__store.getState().usageOpen)).toBe(true)
      await expect(page.getByTestId('usage-signed-out-line-stop-sign-in')).toBeVisible()
      await told(page, centralu('signed_out', { failure: { reason: 'timed_out', message: 'Sign-in timed out' } }))
      await expect(page.getByTestId('usage-signed-out-line')).toContainText('Sign-in timed out.')
    })

    test('the keyboard goes from a donut into its panel, and Escape brings it back to that donut (#2953)', async ({ page }) => {
      await signedOutDonuts(page)
      const agy = page.getByTestId('usage-donut-antigravity')
      await agy.focus()
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('usage-drop')).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(page.getByTestId('usage-signed-out-line-sign-in')).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('usage-drop')).toHaveCount(0)
      await expect(agy).toBeFocused()
    })

    test('a click on a donut opens its panel with no focus ring, a click on another switches at once, and Escape goes to the one pressed last (#2953)', async ({ page }) => {
      await signedOutDonuts(page)
      const drop = page.getByTestId('usage-drop')
      await page.getByTestId('usage-donut-claude').click()
      await expect(drop).toBeFocused()
      await page.getByTestId('usage-donut-antigravity').click()
      await expect(page.getByTestId('usage-drop-title')).toHaveText('Antigravity')
      await expect(drop).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(drop).toHaveCount(0)
      await expect(page.getByTestId('usage-donut-antigravity')).toBeFocused()
    })

    test('a donut is told as leaving before it goes, and comes back', async ({ page }) => {
      await page.evaluate(() => {
        const m = (window as unknown as MockWindow).__mock
        const claude = m.detected.find((t: any) => t.name === 'claude')
        m.detected = [claude, { ...claude, name: 'antigravity', label: 'Antigravity', mark: 'A', loggedIn: false, setup: { state: 'signed_out', install: 'centralu', signIn: 'centralu' } }]
        m.setConnectionState('disconnected')
      })
      await declareTools(page)
      await expect(page.getByTestId('connection')).toBeVisible()
      await page.evaluate(() => (window as unknown as MockWindow).__mock.setConnectionState('connected'))
      await expect(page.getByTestId('usage-donut-antigravity')).toBeVisible()
      await told(page, centralu('not_installed'))
      await expect(page.getByTestId('usage-donut-antigravity')).toHaveAttribute('data-leaving', 'true')
      await expect(page.getByTestId('usage-donut-antigravity')).toHaveCount(0)
      await told(page, centralu('signed_out'))
      await expect(page.getByTestId('usage-donut-antigravity')).toBeVisible()
    })
  })

  test.describe('motion (#59, design-system §9)', () => {
    test("the line's changes are a short fade, with no travel, under reduced motion", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await setup(page, { projects: ['/tmp/alpha'] })
      await antigravity(page, centralu('signed_out'))
      await pickAntigravity(page)
      await page.getByTestId('tool-blocked-sign-in').click()
      await expect(page.getByTestId('tool-blocked')).toHaveAttribute('data-setup', 'signing_in')
      const swap = page.getByTestId('tool-blocked').locator('.cc-setup-swap')
      await expect(swap).toHaveCSS('animation-name', 'cc-setup-swap-still')
      await told(page, centralu('ready'))
      await expect(page.getByTestId('create-session-confirm')).toBeEnabled()
      await expect(page.getByTestId('tool-blocked')).toHaveCount(0)
    })
  })
}
