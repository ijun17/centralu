import { expect, test, type Page } from '@playwright/test'
import { PLACED_PARTS } from '@cc/protocol/page-names'
import { PARENT, seed } from './sidebar-groups.js'
import { setup } from './project-screen.js'
import { setPrefs, writePage } from './pages.js'

const KID = 'g-kid-1'
const row = (page: Page, id: string) => page.locator(`session-row[session="${id}"]`)
const state = (page: Page, sessionId: string, to: string) => page.evaluate(([id, s]) => (window as any).__mock.emit({ type: 'state_change', sessionId: id, state: s }), [sessionId, to] as const)
const store = <T>(page: Page, read: string): Promise<T> => page.evaluate((code) => new Function('s', `return ${code}`)((window as any).__store.getState()), read)

async function open(page: Page): Promise<string> {
  await setup(page, ['/tmp/alpha', '/tmp/beta'])
  const { plain } = await seed(page)
  await expect(row(page, PARENT)).toBeVisible()
  return plain
}

async function putOn(page: Page, text: string): Promise<void> {
  await writePage(page, 'mine', text)
  await setPrefs(page, { pages: ['mine'] })
}

const order = (page: Page, id: string) =>
  row(page, id).evaluate((el) => [...el.querySelectorAll<HTMLElement>('.yours, button')].filter((x) => x.getClientRects().length > 0).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((x) => (x.className === 'yours' ? x.textContent : 'ours'))[0])

export function templateTests(): void {
  test('yours stands before and after ours, with the facts of the part, and both follow what changes', async ({ page }) => {
    const plain = await open(page)
    const button = page.getByTestId(`session-row-${plain}`)
    await button.evaluate((el) => ((window as any).__ours = el))
    await putOn(page, '<template for="session-row"><i class="yours" title="{{state}}">{{name}}/{{project}}</i><slot></slot><b class="yours after">{{ agent }}</b></template>')
    await expect(row(page, plain).locator('i.yours')).toHaveText('New session/alpha')
    expect(await order(page, plain)).toBe('New session/alpha')
    expect(await row(page, plain).locator('.after').evaluate((el) => el.getBoundingClientRect().left > el.closest('session-row')!.querySelector('button')!.getBoundingClientRect().left)).toBe(true)
    await page.evaluate((id) => (window as any).__store.getState().rename(id, 'renamed'), plain)
    await expect(row(page, plain).locator('i.yours')).toHaveText('renamed/alpha')
    await state(page, plain, 'working')
    await expect(row(page, plain).locator('i.yours')).toHaveAttribute('title', 'working')
    expect(await button.evaluate((el) => (window as any).__ours === el)).toBe(true)
    await setPrefs(page, { pages: [] })
    await expect(page.locator('.yours')).toHaveCount(0)
    await expect(button).toBeVisible()
  })

  test('without a <slot> only yours is there, and ours is not drawn until the page goes', async ({ page }) => {
    await open(page)
    await putOn(page, '<template for="session-row"><button command="open">{{name}}</button></template><template for="session-name">never seen</template><template for="project-name">mine</template>')
    await expect(row(page, PARENT)).toHaveText('parent')
    await expect(page.getByTestId(`session-row-${PARENT}`)).toHaveCount(0)
    await expect(page.locator('project-block[project=alpha] project-name')).toHaveText(/mine/)
    await expect(page.getByTestId('project-header-alpha')).toBeHidden()
    await row(page, KID).getByRole('button', { name: 'kid 1' }).click()
    await expect.poll(() => store(page, 's.focusedSessionId')).toBe(KID)
    await expect(row(page, KID)).toHaveAttribute('selected')
    await setPrefs(page, { pages: [] })
    await expect(page.getByTestId(`session-row-${PARENT}`)).toBeVisible()
    await expect(page.getByTestId('project-header-alpha')).toBeVisible()
  })

  test('of several that fit the last one counts, and it changes with the facts', async ({ page }) => {
    await open(page)
    await putOn(page, '<template for="session-row"><slot></slot><i class="yours">any</i></template><template for="project-block[project=alpha] session-row[state=working]"><slot></slot><i class="yours">busy</i></template>')
    await expect(row(page, KID).locator('.yours')).toHaveText('any')
    await state(page, KID, 'working')
    await expect(row(page, KID).locator('.yours')).toHaveText('busy')
    await expect(row(page, PARENT).locator('.yours')).toHaveText('any')
    await state(page, KID, 'idle')
    await expect(row(page, KID).locator('.yours')).toHaveText('any')
  })

  test('a page holds no code: what could run or reach out is not built', async ({ page }) => {
    await open(page)
    await putOn(
      page,
      `<template for="side-bar"><slot></slot><section class="mine" onclick="window.__ran = 1" onpointerenter="window.__ran = 1" style="color: red">
        <script>window.__ran = 1</script><img src="x" onerror="window.__ran = 1"><iframe srcdoc="<script>parent.__ran = 1</script>"></iframe><a href="javascript:window.__ran = 1">a</a>
        <form action="https://elsewhere.example"><input></form><object data="x"></object><svg onload="window.__ran = 1" viewBox="0 0 1 1"><use href="x"></use><animate></animate><path d="M0 0"></path></svg>
        <button formaction="x" type="submit" popovertarget="y">b</button><b class="end">end</b></section></template>`,
    )
    const mine = page.locator('section.mine')
    await expect(mine.locator('.end')).toBeVisible()
    await mine.click({ position: { x: 2, y: 2 } })
    expect(await mine.evaluate((el) => [...el.querySelectorAll('*')].map((x) => [x.localName, ...x.getAttributeNames()].join(' ')))).toEqual(['img', 'svg viewBox', 'path d', 'button type', 'b class'])
    expect(await mine.evaluate((el) => el.getAttributeNames())).toEqual(['class', 'style'])
    expect(await mine.locator('button').getAttribute('type')).toBe('button')
    expect(await page.evaluate(() => (window as any).__ran)).toBeUndefined()
  })

  test('a part that stands in its own template does not apply it again', async ({ page }) => {
    await open(page)
    await putOn(page, '<template for="side-bar"><p class="yours">top</p><side-bar></side-bar></template>')
    await expect(page.locator('.yours')).toHaveCount(1)
    await expect(page.getByTestId(`session-row-${PARENT}`)).toHaveCount(1)
  })

  test('every part that can be placed stands where the page puts it and draws what it shows', async ({ page }) => {
    await open(page)
    await page.evaluate((id) => {
      const m = (window as any).__mock
      m.emit({ type: 'approval_request', sessionId: id, requestId: 'r1', detail: { kind: 'command', command: 'rm -rf build', cwd: '/tmp' } })
    }, KID)
    const parts = Object.keys(PLACED_PARTS)
    await putOn(page, `<style>app-screen { overflow: auto } .p { height: 300px; display: flex; flex-direction: column }</style><template for="app-screen">${parts.map((part) => `<div class="p" title="${part}"><${part}></${part}></div>`).join('')}</template>`)
    for (const part of parts.filter((name) => name !== 'mail-pane')) await expect(page.locator(`.p[title="${part}"] ${part}`).first()).toBeVisible()
    await expect(page.locator('.p[title=session-count]')).toHaveText('6')
    await expect(page.locator('.p[title=session-list] session-row')).toHaveCount(6)
    await expect(page.locator('.p[title=waiting-cards] approval-card')).toHaveCount(1)
    await expect(page.locator('.p[title=waiting-cards] chat-cards')).toHaveAttribute('name', 'kid 1')
    await expect(page.locator('.p[title=project-list] project-block')).toHaveCount(2)
    await page.locator('.p[title=session-list]').getByTestId(`session-row-${KID}`).click()
    await expect(page.locator('.p[title=chat-pane] chat-pane')).toHaveAttribute('session', KID)
    await page.locator('.p[title=waiting-cards]').getByTestId('approve-deny').click()
    await expect(page.locator('.p[title=waiting-cards] waiting-cards')).toHaveAttribute('empty')
    await setPrefs(page, { pages: [] })
    await expect(page.getByTestId('app-header')).toHaveCount(1)
    await expect(page.getByTestId(`session-row-${KID}`)).toHaveCount(1)
  })

  test('lists follow their state, one list may name several, and each says when it is empty', async ({ page }) => {
    await open(page)
    await putOn(page, '<template for="side-bar"><session-list state="working"></session-list><em><session-count state="working finished"></session-count></em><session-list class="named" session="kid 2"></session-list></template>')
    const working = page.locator('session-list[state=working]')
    await expect(working).toHaveAttribute('empty')
    await state(page, KID, 'working')
    await expect(working.locator('session-row')).toHaveAttribute('session', KID)
    await expect(working).not.toHaveAttribute('empty')
    await expect(page.locator('em')).toHaveText('6')
    await expect(page.locator('.named session-row')).toHaveAttribute('name', 'kid 2')
  })

  test('what one was typing and reading stays when the page is saved again', async ({ page }) => {
    await open(page)
    const pane = (more: string) => `<template for="side-bar"><p>${more}</p><chat-pane session="kid 1"></chat-pane></template>`
    await page.evaluate((id) => {
      const m = (window as any).__mock
      for (let i = 0; i < 60; i++) m.emit({ type: 'assistant_text', sessionId: id, text: `line ${i}`, final: true })
    }, KID)
    await putOn(page, pane('one'))
    const placed = page.locator('side-bar chat-pane')
    const box = placed.locator('textarea').first()
    await box.click()
    await box.pressSequentially('half a sen')
    await box.evaluate((el: HTMLTextAreaElement) => {
      ;(window as any).__box = el
      el.setSelectionRange(3, 5)
    })
    await writePage(page, 'mine', pane('two'))
    await expect(page.locator('side-bar p')).toHaveText('two')
    expect(await box.evaluate((el: HTMLTextAreaElement) => [(window as any).__box === el, document.activeElement === el, el.value, el.selectionStart, el.selectionEnd])).toEqual([true, true, 'half a sen', 3, 5])
  })

  test('buttons of a page act only when the person presses them', async ({ page }) => {
    const plain = await open(page)
    await putOn(
      page,
      `<template for="session-row[session='${plain}']"><slot hidden></slot><button command="send" value="Review {{name}}">send</button><button command="stop">stop</button><button command="press" value="session-actions">menu</button><button command="archive">archive</button></template>
      <template for="project-row"><slot></slot><button command="start" value="Begin">start</button></template>
      <template for="top-bar"><slot></slot><button command="open" session="kid 1">other</button></template>`,
    )
    const mine = row(page, plain)
    await mine.getByRole('button', { name: 'send' }).evaluate((el: HTMLButtonElement) => el.click())
    expect(await store(page, `(s.chat['${plain}'] ?? []).length`)).toBe(0)
    await mine.getByRole('button', { name: 'send' }).click()
    await expect.poll(() => store(page, `(s.chat['${plain}'] ?? []).map((m) => m.text)[0]`)).toBe('Review New session')
    await mine.getByRole('button', { name: 'stop' }).focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => page.evaluate(() => (window as any).__mock.interrupts)).toEqual([plain])
    await mine.getByRole('button', { name: 'menu' }).click()
    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()
    expect(Math.abs((await menu.boundingBox())!.y - (await mine.boundingBox())!.y)).toBeLessThan(60)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'other' }).click()
    await expect.poll(() => store(page, 's.focusedSessionId')).toBe(KID)
    await page.locator('project-row[project=beta]').getByRole('button', { name: 'start' }).click()
    await expect.poll(() => store(page, `Object.values(s.sessions).some((x) => s.projects[x.projectId]?.name === 'beta' && (s.chat[x.id] ?? []).some((m) => m.text === 'Begin'))`)).toBe(true)
    await mine.getByRole('button', { name: 'archive' }).click()
    await expect(page.getByText('Could not archive: This session is starred.')).toBeVisible()
    await page.evaluate((id) => (window as any).__store.getState().setStarred(id, false), plain)
    await mine.getByRole('button', { name: 'archive' }).click()
    await expect(mine).toHaveCount(0)
  })

  test('with no template on nothing of it is there', async ({ page }) => {
    await open(page)
    await putOn(page, '<style>session-row { color: red }</style>')
    await expect(row(page, PARENT)).toHaveCSS('color', 'rgb(255, 0, 0)')
    expect(await page.evaluate(() => [...document.querySelectorAll('*')].filter((el) => el.shadowRoot || /^centralu-/.test(el.localName)).length)).toBe(0)
  })
}
