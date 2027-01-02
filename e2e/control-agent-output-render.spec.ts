import { test, expect, type Page } from '@playwright/test'
import { setup, newSession, emitEvent } from './fixtures/control.js'
import { startSession } from './fixtures/new-session.js'
import { openFolds } from './fixtures/folds.js'

test('Creating a session renders the conversation stream', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'Hello')
  await expect(page.getByTestId('msg-user')).toContainText('Hello')

  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'Yes, ' })
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'nice to meet you' })
  await expect(page.getByTestId('msg-assistant')).toContainText('Yes, nice to meet you')
})

test('Two replies with no human message between them render as two chunks — live and from the transcript alike (#77)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'Run the review')
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'One review ' })
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'is still running.' })
  await emitEvent(page, 0, { type: 'turn_complete' })
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'All six reviews are in.' })
  await expect(page.getByTestId('msg-assistant')).toHaveText([
    'One review is still running.',
    'All six reviews are in.',
  ])

  const id = await page.evaluate(async () => {
    const m = (window as any).__mock
    const project = Object.values((window as any).__store.getState().projects)[0] as {
      id: string
      path: string
    }
    const info = await m.agents.createSession({ projectId: project.id, cwd: project.path, tool: 'claude' })
    m.emit({ type: 'session_created', sessionId: info.id, session: info })
    const row = (seq: number, role: string, text: string) => ({
      sessionId: info.id,
      seq,
      role,
      kind: 'text',
      payload: { text },
      ts: Date.now(),
    })
    m.heldMessages.set(info.id, [
      row(1, 'user', 'Imported question'),
      row(2, 'assistant', 'First imported reply.'),
      row(3, 'assistant', 'Second imported reply.'),
    ])
    return info.id as string
  })
  await page.evaluate((sid) => (window as any).__store.getState().focusSession(sid), id)
  await expect(page.getByTestId('msg-user')).toContainText('Imported question')
  await expect(page.getByTestId('msg-assistant')).toHaveText([
    'First imported reply.',
    'Second imported reply.',
  ])
})

test('Tool card: closed, it is its title row; opened, it shows the whole output', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'x')
  await emitEvent(page, 0, {
    type: 'tool_call',
    callId: 'c1',
    summary: { tool: 'Read', title: 'Read: a.ts', paths: [] },
  })
  await emitEvent(page, 0, {
    type: 'tool_result',
    callId: 'c1',
    ok: true,
    summary: `line one\nline two\nline three\nline four\n200 lines of file content`,
  })
  await openFolds(page)
  const card = page.getByTestId('tool-card')
  await expect(card).toBeVisible()
  await expect(card).not.toContainText('line one')
  await expect(page.getByTestId('tool-card-output')).toHaveCount(0)
  await expect(page.getByTestId('tool-card-more')).toHaveCount(0)
  await page.getByTestId('tool-card-toggle').click()
  await expect(page.getByTestId('tool-card-output')).toContainText('line one')
  await expect(page.getByTestId('tool-card-output')).toContainText('200 lines of file content')
  await expect(page.getByTestId('tool-card-input')).toHaveCount(0)
  await expect(card).not.toContainText('Output')
})

test('An opened card shows a long input whole above its output, each named, a shell command after a prompt sign', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'x')
  const command = `pnpm exec vitest run ${Array.from({ length: 6 }, (_, i) => `packages/ui/src/file-${i}.test.ts`).join(' ')}`
  await emitEvent(page, 0, { type: 'tool_call', callId: 'c2', summary: { tool: 'Bash', title: command, paths: [] } })
  await emitEvent(page, 0, { type: 'tool_result', callId: 'c2', ok: true, summary: 'Tests 6 passed' })
  await openFolds(page)
  await expect(page.getByTestId('tool-card-input')).toHaveCount(0)
  await page.getByTestId('tool-card-toggle').click()
  const input = page.getByTestId('tool-card-input')
  await expect(input).toContainText('Input')
  await expect(input).toContainText(`$ ${command}`)
  await expect(page.getByTestId('tool-card')).toContainText('Output')
  await expect(page.getByTestId('tool-card-output')).toHaveText('Tests 6 passed')
})

const asked = (page: Page) => page.evaluate(() => (window as any).__asked)

async function foreignCall(page: Page, answer: string, summary: Record<string, unknown> = {}) {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'x')
  await page.evaluate((body) => {
    const w = window as any
    w.__asked = []
    w.__mock.messages.toolInput = async (q: unknown) => {
      w.__asked.push(q)
      if (body === 'unknown') throw new Error('Unknown method: messages.toolInput')
      return { input: body }
    }
  }, answer)
  await emitEvent(page, 0, { type: 'tool_call', callId: 'c3', summary: { tool: 'mcp__tracker__create_issue', title: 'mcp__tracker__create_issue', paths: [], ...summary } })
  await emitEvent(page, 0, { type: 'tool_result', callId: 'c3', ok: true, summary: 'Created issue 12' })
  await openFolds(page)
}

test('A call whose title is only its name is asked for its input once opened, and shows every value whole (#1129)', async ({ page }) => {
  const body = 'The search takes two seconds with many sessions. '.repeat(8).trim()
  await foreignCall(page, JSON.stringify({ title: 'Search is slow', body, labels: ['bug', 'search'] }))
  expect(await asked(page)).toEqual([])
  await page.getByTestId('tool-card-toggle').click()
  const input = page.getByTestId('tool-card-input')
  await expect(input).toContainText('Search is slow')
  await expect(input.getByText(body)).toBeVisible()
  await expect(input).toContainText('"search"')
  await expect(page.getByTestId('tool-card')).toContainText('Output')
  expect(await asked(page)).toHaveLength(1)
})

for (const [when, answer] of [['cannot be read', 'unknown'], ['only repeats the answer', '{"text":"Created issue 12"}']] as const)
  test(`An input that ${when} leaves the card as it was (#1129)`, async ({ page }) => {
    await foreignCall(page, answer)
    await page.getByTestId('tool-card-toggle').click()
    await expect.poll(() => asked(page)).toHaveLength(1)
    await expect(page.getByTestId('tool-card-output')).toHaveText('Created issue 12')
    await expect(page.getByTestId('tool-card-input')).toHaveCount(0)
    await expect(page.getByTestId('tool-card')).not.toContainText('Output')
  })

for (const answer of ['{"issue":12,"state":"Created"}', '{"note":"","assignee":null}', '{"id":"12"}'])
  test(`Short values the answer happens to hold are still shown as the input: ${answer} (#1129)`, async ({ page }) => {
    await foreignCall(page, answer)
    await page.getByTestId('tool-card-toggle').click()
    await expect(page.getByTestId('tool-card-input')).toContainText(Object.keys(JSON.parse(answer))[0]!)
  })

test('An input opened while its call runs stays when the answer repeats it, and arguments inside a wrapper are fields too (#1129)', async ({ page }) => {
  const plan = 'First the parser.\nThen the screen.'
  await foreignCall(page, JSON.stringify({ server: 'tracker', arguments: { body: plan } }))
  await emitEvent(page, 0, { type: 'tool_call', callId: 'c4', summary: { tool: 'mcp__tracker__plan', title: 'mcp__tracker__plan', paths: [] } })
  const cards = page.getByTestId('tool-card')
  await cards.first().getByTestId('tool-card-toggle').click()
  await expect(cards.first().getByTestId('tool-card-input').getByText(plan)).toHaveText(plan)
  await page.evaluate((text) => ((window as any).__mock.messages.toolInput = async () => ({ input: JSON.stringify({ text }) })), plan)
  await cards.last().getByTestId('tool-card-toggle').click()
  const input = cards.last().getByTestId('tool-card-input')
  await expect(input).toContainText('Then the screen.')
  await emitEvent(page, 0, { type: 'tool_result', callId: 'c4', ok: true, summary: plan })
  await expect(cards.last().getByTestId('tool-card-output')).toContainText('Then the screen.')
  await expect(cards.last().getByLabel('running')).toHaveCount(0)
  await expect(input).toContainText('Then the screen.')
})

test('A title that shows a cut of its arguments gives way to the whole input, and stays when there is none (#1129)', async ({ page }) => {
  const title = `tracker: create_issue {title: Search is slow, body: ${'word '.repeat(9)}…}`
  await foreignCall(page, 'unknown', { tool: 'create_issue', title })
  await page.getByTestId('tool-card-toggle').click()
  await expect(page.getByTestId('tool-card-input')).toContainText('tracker: create_issue')
  await page.getByTestId('tool-card-toggle').click()
  await page.evaluate(() => ((window as any).__mock.messages.toolInput = async () => ({ input: '{"title":"Search is slow"}' })))
  await page.getByTestId('tool-card-toggle').click()
  await expect(page.getByTestId('tool-card-input')).toContainText('Search is slow')
  await expect(page.getByTestId('tool-card-input')).not.toContainText('tracker: create_issue')
})

test('Agent replies render as markdown (M2.5)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  await emitEvent(page, 0, {
    type: 'message_delta',
    role: 'assistant',
    text: '## Result\n\n- **Important** item\n- a `code` snippet\n\n```ts\nconst x = 1\n```',
  })
  const md = page.getByTestId('markdown')
  await expect(md.locator('h2')).toContainText('Result')
  await expect(md.locator('strong')).toContainText('Important')
  await expect(md.locator('pre code')).toContainText('const x = 1')
})

test('In a table, a short cell stays on one line beside a long column, and a long cell breaks between words only (#3533)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const long = '보드 앱과 개발용 스크립트를 일부 포함하며 생성된 파일은 세지 않았습니다. '.repeat(8)
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: `| State | 추가 | 설명 |\n|---|---|---|\n| configuration | 5,462줄 | ${long} |\n| \`pnpm\` ci | 약 120줄 | ${long} |` })
  const table = page.getByTestId('markdown').locator('table')
  await expect(table.locator('td')).toHaveCount(6)
  const broken = await table.locator('td').evaluateAll((cells) => {
    const oneLine = (range: Range, cell: Element) => range.getBoundingClientRect().height < 1.5 * Number.parseFloat(getComputedStyle(cell).lineHeight)
    const whole = (cell: Element) => {
      const range = document.createRange()
      range.selectNodeContents(cell)
      return oneLine(range, cell)
    }
    const splitWords = (cell: Element) =>
      [...cell.textContent.matchAll(/\S+/g)].flatMap(({ 0: word, index }) => {
        const range = document.createRange()
        range.setStart(cell.firstChild!, index)
        range.setEnd(cell.firstChild!, index + word.length)
        return oneLine(range, cell) ? [] : [word]
      })
    return cells.flatMap((cell, i) => (i % 3 === 2 ? splitWords(cell) : whole(cell) ? [] : [cell.textContent]))
  })
  expect(broken).toEqual([])
  expect(await table.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
})

test('Tool cards open and close without an inner scrollbar', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.evaluate((sid) => {
    const m = (window as any).__mock
    m.emit({
      type: 'tool_call',
      sessionId: sid,
      callId: 'c1',
      summary: { tool: 'Bash', title: 'pnpm test', paths: [] },
    })
    m.emit({
      type: 'tool_result',
      sessionId: sid,
      callId: 'c1',
      ok: true,
      summary: Array.from({ length: 40 }, (_, i) => `output ${i + 1}`).join('\n'),
    })
  }, id)

  await openFolds(page)
  await expect(page.getByTestId('tool-card')).toBeVisible()
  const output = page.getByTestId('tool-card-output')
  await expect(output).toHaveCount(0)
  await expect(page.getByTestId('tool-card-more')).toHaveCount(0)

  await page.getByTestId('tool-card-toggle').click()
  await expect(output).toContainText('output 1')
  await expect(output).toContainText('output 40')
  const scrollable = await output.evaluate((el) => {
    const s = getComputedStyle(el)
    return s.overflowY === 'auto' || s.overflowY === 'scroll' || el.scrollHeight > el.clientHeight + 1
  })
  expect(scrollable).toBe(false)

  await page.getByTestId('tool-card-toggle').click()
  await expect(output).toHaveCount(0)
})

test('A single blob with no newlines adds nothing to a closed card, and wraps whole once it is opened', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.evaluate((sid) => {
    const m = (window as any).__mock
    m.emit({
      type: 'tool_call',
      sessionId: sid,
      callId: 'c1',
      summary: { tool: 'mcp__resource__upload', title: 'upload', paths: [] },
    })
    const blob = JSON.stringify({
      resourceList: Array.from({ length: 30 }, (_, i) => ({
        ruid: `e0665a7978ed49539afab9544eec53${i}`,
        name: 'msa_532_5341503_icon_icon_c09af380e8',
        size: 1013,
      })),
    })
    m.emit({ type: 'tool_result', sessionId: sid, callId: 'c1', ok: true, summary: blob })
  }, id)

  await openFolds(page)
  const card = page.getByTestId('tool-card')
  const toggle = page.getByTestId('tool-card-toggle')
  await expect(card).toBeVisible()
  const closed = (await card.boundingBox())!.height
  expect(closed).toBeLessThanOrEqual((await toggle.boundingBox())!.height + 2)

  await toggle.click()
  const output = page.getByTestId('tool-card-output')
  await expect(output).toBeVisible()
  const opened = await output.evaluate((el) => ({
    height: el.getBoundingClientRect().height,
    line: parseFloat(getComputedStyle(el).lineHeight),
    scrollable: el.scrollHeight > el.clientHeight + 1,
  }))
  expect(opened.height).toBeGreaterThan(opened.line * 10)
  expect(opened.scrollable).toBe(false)
  await expect(page.getByTestId('tool-card-more')).toHaveCount(0)
})

test('A long URL or path does not push the conversation panel sideways', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  const long = `https://example.com/${'very-long-segment'.repeat(20)}`
  await page.getByTestId('prompt-input').fill(long)
  await page.getByTestId('prompt-input').press('Enter')
  await page.evaluate(
    ({ sid, text }) =>
      (window as any).__mock.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text }),
    { sid: id, text: `Note: ${long}` },
  )
  await expect(page.getByTestId('msg-assistant').last()).toBeVisible()

  const stream = await page.getByTestId('chat-stream').evaluate((el) => ({
    scroll: el.scrollWidth,
    client: el.clientWidth,
  }))
  expect(stream.scroll).toBeLessThanOrEqual(stream.client + 1)

  const page2 = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }))
  expect(page2.scroll).toBeLessThanOrEqual(page2.client)
})

test('An indicator shows while waiting for a response, with a way to stop from there', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await startSession(page, 'alpha')
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()
  await page.getByTestId('prompt-input').fill('something that takes a while')
  await page.getByTestId('prompt-input').press('Enter')

  await page.getByTestId('prompt-input').fill('do something that takes forever')
  await page.getByTestId('prompt-input').press('Enter')

  await expect(page.getByTestId('turn-state')).toBeVisible()

  await page.getByTestId('turn-stop').press('Enter')
  await expect(page.getByTestId('turn-state')).toBeHidden()
})

test('Compacting looks different from waiting for a response', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'Start')

  await page.getByTestId('prompt-input').fill('clean up the conversation')
  await page.getByTestId('prompt-input').press('Enter')
  await expect(page.getByTestId('turn-label')).toHaveText('Waiting for response')

  await emitEvent(page, 0, { type: 'activity', activity: 'compacting' })
  await expect(page.getByTestId('turn-label')).toHaveText('Compacting context')

  await emitEvent(page, 0, { type: 'activity', activity: null })
  await expect(page.getByTestId('turn-label')).toHaveText('Waiting for response')
})

test('Retrying looks different from waiting for a response, and leaves no failure line', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'Start')

  await page.getByTestId('prompt-input').fill('say hi')
  await page.getByTestId('prompt-input').press('Enter')
  await expect(page.getByTestId('turn-label')).toHaveText('Waiting for response')

  await emitEvent(page, 0, { type: 'activity', activity: 'retrying' })
  await expect(page.getByTestId('turn-label')).toHaveText('Retrying')

  await emitEvent(page, 0, { type: 'activity', activity: null })
  await expect(page.getByTestId('turn-label')).toHaveText('Waiting for response')
  await expect(page.locator('[data-testid="msg-mark"][data-mark="failed"]')).toHaveCount(0)
})

test('A lock error that arrives after the session was handed back says only that it could not resume', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'Start')
  await expect(page.getByTestId('dormant-note')).toBeHidden()

  await emitEvent(page, 0, {
    type: 'error',
    error: { code: 'conversation_locked', message: 'This conversation is already open elsewhere', retryable: true },
  })
  await expect(page.getByText('Could not open this conversation — This conversation is already open elsewhere')).toBeVisible()
  await expect(page.getByTestId('dormant-note')).toHaveText(/^Could not resume$/)
  await expect(page.getByTestId('dormant-retry')).toHaveCount(0)
})

test('the elapsed count survives a view change — the start instant is what is stored', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'start')

  await page.getByTestId('prompt-input').fill('something slow')
  await page.getByTestId('prompt-input').press('Enter')
  await expect(page.getByTestId('turn-state')).toBeVisible()

  const id = await page.evaluate(() => {
    const store = (window as any).__store
    const sessionId = store.getState().focusedSessionId as string
    store.setState({ workingSince: { [sessionId]: Date.now() - 185_000 } })
    return sessionId
  })
  await expect(page.getByTestId('turn-elapsed')).toHaveText(/^3m/)

  await page.getByTestId('grid-button').click()
  await expect(page.getByTestId('grid')).toBeVisible()
  await expect(page.getByTestId('turn-state')).toBeHidden()

  await page.getByTestId(`session-row-${id}`).click()
  await expect(page.getByTestId('turn-state')).toBeVisible()
  await expect(page.getByTestId('turn-elapsed')).toHaveText(/^3m/)
})

test('A working session has the answering look on its marker', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  const mark = page.getByTestId('tool-mark-claude')
  await expect(mark).toHaveAttribute('data-state', /idle|waiting_input|working/)

  await page.getByTestId('prompt-input').fill('something that takes a while')
  await page.getByTestId('prompt-input').press('Enter')

  await expect(mark).toHaveAttribute('data-state', 'working')
  await expect(mark).toHaveAttribute('data-look', 'working')
})

test('An image sent by the agent renders in the conversation — a failure states its reason', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const id = await page.evaluate(
    () => (window as never as { __store: any }).__store.getState().focusedSessionId,
  )
  const PNG =
    'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGP8z8Dwn4EIwESMolGFtFEIAJ2yAhH+Iz4jAAAAAElFTkSuQmCC'
  await page.evaluate(
    ({ sid, png }: { sid: string; png: string }) => {
      const mock = (window as never as { __mock: any }).__mock
      mock.emit({
        type: 'message_image',
        sessionId: sid,
        mime: 'image/png',
        data: png,
        path: '/tmp/shot.png',
      })
      mock.emit({
        type: 'message_image',
        sessionId: sid,
        mime: '',
        data: '',
        path: '/tmp/big.png',
        note: 'too large (12MB)',
      })
    },
    { sid: id, png: PNG },
  )
  const img = page.getByTestId('msg-image').locator('img')
  await expect(img).toBeVisible()
  await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  await expect(page.getByTestId('msg-image-missing')).toHaveText('Viewed an image: big.png — could not be read (too large (12MB))')

  await page.evaluate((sid: string) => {
    const store = (window as never as { __store: any }).__store
    store.setState({ chat: { ...store.getState().chat, [sid]: undefined }, held: {} })
    return store.getState().loadHistory(sid)
  }, id)
  await expect(img).toBeVisible()
  await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  await expect(page.getByTestId('msg-image-missing')).toContainText('too large')
})

test('An image the window cannot decode is a line saying so, not an empty framed box (#1464)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const id = await page.evaluate(() => (window as never as { __store: any }).__store.getState().focusedSessionId)
  const NOT_A_PICTURE = Buffer.from('this is text, not a picture').toString('base64')
  await page.evaluate(
    ({ sid, data }: { sid: string; data: string }) => {
      const mock = (window as never as { __mock: any }).__mock
      mock.emit({ type: 'message_image', sessionId: sid, mime: 'image/png', data, path: '/tmp/Screenshot 1.png' })
    },
    { sid: id, data: NOT_A_PICTURE },
  )
  const note = page.getByTestId('msg-image-missing')
  await expect(note).toHaveText('Viewed an image: Screenshot 1.png — could not be read (The window could not draw this image)')
  await expect(page.getByTestId('msg-image')).toHaveCount(0)
})

test('Streaming text is not duplicated even after attaching twice', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  await page.evaluate(async () => {
    const s = (window as any).__store.getState()
    await s.attach(s.platform)
  })

  await page.evaluate(() => {
    const s = (window as any).__store.getState()
    ;(window as any).__mock.emit({
      type: 'message_delta',
      sessionId: s.focusedSessionId,
      role: 'assistant',
      text: 'abc',
    })
  })

  const reply = page.getByTestId('msg-assistant').last()
  await expect(reply).toHaveText('abc')
})

test('Hovering an icon button shows its description', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  await page.getByTestId('turn-stop').hover()
  await expect(page.getByRole('tooltip')).toContainText('Stop the turn')

  await page.getByTestId('restart-session').hover()
  await expect(page.getByRole('tooltip')).toContainText('Restart')

  await page.getByTestId('restart-session').focus()
  await expect(page.getByRole('tooltip')).toBeVisible()
})

test('A menu opened with the keyboard is not under the description of its own button', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'work')

  await page.getByTestId(`session-menu-${id}`).focus()
  await expect(page.getByRole('tooltip')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId(`session-menu-open-${id}`)).toBeVisible()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
})

test('When the screen breaks, it shows what happened instead of a blank page', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(
    () => (window as never as { __store: any }).__store.getState().focusedSessionId,
  )

  await page.evaluate((sid: string) => {
    const store = (window as never as { __store: any }).__store
    const s = store.getState()
    store.setState({ sessions: { ...s.sessions, [sid]: { ...s.sessions[sid], touchedPaths: undefined } } })
  }, id)

  await expect(page.getByTestId('app-crashed')).toBeVisible()
  await expect(page.getByTestId('app-crashed-reload')).toBeVisible()
})

test('Tool cards appear collapsed, as the tool name and its command on one line', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await emitEvent(page, 0, {
    type: 'tool_call',
    callId: 'c1',
    summary: { tool: 'Bash', title: 'npm run build', paths: [] },
  })
  await emitEvent(page, 0, {
    type: 'tool_result',
    callId: 'c1',
    ok: true,
    summary: 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8',
  })

  await openFolds(page)
  const card = page.getByTestId('tool-card').first()
  await expect(card).toBeVisible()
  await expect(card.getByTestId('tool-card-toggle')).toHaveAttribute('aria-expanded', 'false')
  await expect(card.getByTestId('tool-card-title')).toHaveText('npm run build')

  await card.getByTestId('tool-card-toggle').click()
  await expect(card.getByTestId('tool-card-toggle')).toHaveAttribute('aria-expanded', 'true')
  expect(id).toBeTruthy()
})

test("codex's reasoning summary shows as a gray block and survives a restore", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  await emitEvent(page, 0, { type: 'reasoning_delta', text: '**Reviewing path constraints**' })
  await emitEvent(page, 0, { type: 'reasoning_delta', text: '\n\n**Checking the minimum count**' })
  await openFolds(page)
  await expect(page.getByTestId('msg-reasoning')).toContainText('Reviewing path constraints')
  await expect(page.getByTestId('msg-reasoning')).toContainText('Checking the minimum count')

  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await page.evaluate((sid: string) => {
    const store = (window as never as { __store: any }).__store
    store.setState({ chat: { ...store.getState().chat, [sid]: undefined }, held: {} })
    return store.getState().loadHistory(sid)
  }, id)
  await openFolds(page)
  await expect(page.getByTestId('msg-reasoning')).toContainText('Reviewing path constraints')
})

test("claude's thinking shows as Thinking, without a count, and disappears when the turn ends (#3033)", async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  await emitEvent(page, 0, { type: 'reasoning_delta', estTokens: 500 })
  await emitEvent(page, 0, { type: 'reasoning_delta', estTokens: 1000 })
  await expect(page.getByTestId('turn-label')).toHaveText('Thinking')

  await expect(page.getByTestId('msg-reasoning')).toHaveCount(0)

  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(page.getByTestId('turn-state')).toHaveCount(0)
})

test("codex's plan shows as a checklist, updates replace the snapshot, and it disappears when the turn ends", async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  await emitEvent(page, 0, {
    type: 'plan_update',
    steps: [
      { text: 'Prepare to run the command', status: 'inProgress' },
      { text: 'Run the command', status: 'pending' },
    ],
  })
  await expect(page.getByTestId('turn-plan')).toBeVisible()
  await expect(page.getByTestId('plan-step-0')).toHaveAttribute('data-status', 'inProgress')
  await expect(page.getByTestId('plan-step-1')).toContainText('Run the command')

  await emitEvent(page, 0, {
    type: 'plan_update',
    steps: [
      { text: 'Prepare to run the command', status: 'completed' },
      { text: 'Run the command', status: 'inProgress' },
    ],
  })
  await expect(page.getByTestId('plan-step-0')).toHaveAttribute('data-status', 'completed')
  await expect(page.getByTestId('plan-step-1')).toHaveAttribute('data-status', 'inProgress')

  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(page.getByTestId('turn-plan')).toHaveCount(0)
})

test('Live tool output streams as a tail in an open card, and switches to the result once complete', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  await emitEvent(page, 0, {
    type: 'tool_call',
    callId: 'exec-1',
    summary: {
      tool: 'Bash',
      title: 'for i in 1 2 3; do echo tick $i; sleep 1; done',
      paths: [],
    },
  })
  await emitEvent(page, 0, { type: 'tool_output_delta', callId: 'exec-1', text: 'tick 2\n' })
  await emitEvent(page, 0, { type: 'tool_output_delta', callId: 'exec-1', text: 'tick 3\n' })
  await openFolds(page)
  await expect(page.getByTestId('tool-card-toggle').getByLabel('running')).toBeVisible()
  await expect(page.getByTestId('tool-card-live')).toHaveCount(0)
  await page.getByTestId('tool-card-toggle').click()
  await expect(page.getByTestId('tool-card-live')).toContainText('tick 3')

  await emitEvent(page, 0, {
    type: 'tool_result',
    callId: 'exec-1',
    ok: true,
    summary: 'tick 1\ntick 2\ntick 3',
  })
  await expect(page.getByTestId('tool-card-live')).toHaveCount(0)
  await expect(page.getByTestId('tool-card-output')).toContainText('tick 1')
  await expect(page.getByTestId('tool-card-toggle').getByLabel('running')).toHaveCount(0)
})

test('A tool that prints for long keeps its card one height once the log fills its box, follows the newest line, and grows to the whole output when it ends instead of jumping', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  await emitEvent(page, 0, { type: 'tool_call', callId: 'long-1', summary: { tool: 'Bash', title: 'pnpm test', paths: [] } })
  const print = (from: number, to: number) =>
    page.evaluate(
      ([a, b]) => {
        const m = (window as any).__mock
        const sessionId = [...m.heldSessions.values()][0].id
        for (let i = a; i < b; i++) m.emit({ type: 'tool_output_delta', sessionId, callId: 'long-1', text: `line ${i}\n` })
      },
      [from, to] as const,
    )
  await print(0, 5)
  await openFolds(page)
  await page.getByTestId('tool-card-toggle').click()
  const log = page.getByTestId('tool-card-live')
  await expect(log).toContainText('line 4')
  await print(5, 400)
  await expect(log).toContainText('line 399')
  const card = page.getByTestId('tool-card')
  const full = (await card.boundingBox())!.height
  await print(400, 2000)
  await expect(log).toContainText('line 1999')
  expect((await card.boundingBox())!.height).toBe(full)
  expect(await log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2)

  await page.addStyleTag({ content: '.cc-grow { transition-duration: 60s !important; }' })
  await emitEvent(page, 0, { type: 'tool_result', callId: 'long-1', ok: true, summary: Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n') })
  const out = page.getByTestId('tool-card-output')
  await expect(out).toHaveClass(/cc-grow/)
  const heightAt = async (ms: number) => {
    await out.evaluate((el, at) => {
      const growth = el.getAnimations()[0]!
      growth.pause()
      growth.currentTime = at
    }, ms)
    return (await card.boundingBox())!.height
  }
  expect(await heightAt(0)).toBe(full)
  expect(await heightAt(30_000)).toBeGreaterThan(full)
  await out.evaluate((el) => el.getAnimations()[0]!.finish())
  await expect(out).not.toHaveClass(/cc-grow/)
  expect(await out.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
})

test('With reduced motion the whole output of a tool stands there at once when it ends', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const printed = Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n')
  await emitEvent(page, 0, { type: 'tool_call', callId: 'long-1', summary: { tool: 'Bash', title: 'pnpm test', paths: [] } })
  await emitEvent(page, 0, { type: 'tool_output_delta', callId: 'long-1', text: printed })
  await openFolds(page)
  await page.getByTestId('tool-card-toggle').click()
  await expect(page.getByTestId('tool-card-live')).toContainText('line 399')
  await emitEvent(page, 0, { type: 'tool_result', callId: 'long-1', ok: true, summary: printed })
  const out = page.getByTestId('tool-card-output')
  await expect(out).toContainText('line 399')
  expect(await out.evaluate((el) => [el.classList.contains('cc-grow'), el.scrollHeight - el.clientHeight > 1])).toEqual([false, false])
})

test('My own sent message does not render twice', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  await page.getByTestId('prompt-input').fill('the same words')
  await page.getByTestId('prompt-input').press('Enter')
  const mine = () =>
    page.evaluate(() => {
      const st = (window as any).__store.getState()
      const id = st.focusedSessionId
      return st.chat[id].filter((i: any) => i.kind === 'user' && i.text === 'the same words').map((i: any) => typeof i.storedSeq)
    })
  await expect.poll(mine).toEqual(['number'])
})

test('A sent image shows as itself in the bubble and zooms on click', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  const PNG_1PX =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  await page.getByTestId('attach-input').setInputFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: Buffer.from(PNG_1PX, 'base64'),
  })
  await expect(page.getByTestId('attachment-thumb').locator('img')).toHaveAttribute('alt', 'pixel.png')
  await page.getByTestId('prompt-input').fill('take a look at this')
  await page.getByTestId('prompt-input').press('Enter')

  const thumb = page.getByTestId('msg-user-attachment')
  await expect(thumb.locator('img')).toBeVisible()
  await thumb.locator('img').click()
  await expect(page.getByTestId('image-lightbox')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('image-lightbox')).toHaveCount(0)

  await page.evaluate(async () => {
    const store = (window as any).__store.getState()
    await store.loadHistory(store.focusedSessionId)
  })
  await expect(page.getByTestId('msg-user-attachment').locator('img')).toBeVisible()
})

test('A long error sentence does not push the conversation sideways', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const id = await page.evaluate(() => [...(window as any).__mock.heldSessions.keys()][0])

  const long =
    'Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.'
  await page.evaluate(
    ([sid, message]: [string, string]) => {
      const m = (window as any).__mock
      m.emit({ type: 'error', sessionId: sid, error: { code: 'internal', message, retryable: false } })
    },
    [id, long] as [string, string],
  )

  const mark = page.getByTestId('msg-mark').last()
  await expect(mark).toContainText('refresh token was revoked')

  const overflow = await page.getByTestId('chat-stream').evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }))
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1)
})

test('a link in a reply opens through the platform, not as a new page', async ({ page, context }) => {
  const popups: string[] = []
  context.on('page', (p) => popups.push(p.url()))
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'Where are the docs?')
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'See [the docs](https://example.test/docs?from=chat).' })
  const link = page.getByTestId('msg-assistant').getByRole('link', { name: 'the docs' })
  await expect(link).toHaveAttribute('href', 'https://example.test/docs?from=chat')
  const here = page.url()

  await link.click()
  await expect.poll(() => page.evaluate(() => (window as any).__mock.openedUrls as string[])).toEqual([
    'https://example.test/docs?from=chat',
  ])
  expect(popups).toEqual([])
  expect(page.url()).toBe(here)
})
