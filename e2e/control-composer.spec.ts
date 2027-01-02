import { test, expect, type Page } from '@playwright/test'
import { setup, newSession, emitEvent, dropFile, QUESTIONS } from './fixtures/control.js'
import { comeBack } from './fixtures/mail-lines.js'

test('Attachments: attaching a file shows it in the list and rides along with the send', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  await page.getByTestId('attach-input').setInputFiles({
    name: 'screenshot.png',
    mimeType: 'image/png',
    buffer: Buffer.from('fake image data'),
  })
  await expect(page.getByTestId('attachment-list')).toContainText('screenshot.png')

  await page.getByTestId('prompt-input').fill('take a look at this screen')
  await page.getByTestId('prompt-input').press('Enter')

  const sent = await page.evaluate(() => (window as any).__mock.sentAttachments)
  expect(sent).toHaveLength(1)
  expect(sent[0].name).toBe('screenshot.png')
  await expect(page.getByTestId('msg-user').last()).toContainText('screenshot.png')
})

test('Sending with only an attachment and no text works (D abnormal path: empty text)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  await page.getByTestId('attach-input').setInputFiles({
    name: 'a.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('x'),
  })
  await expect(page.getByTestId('attachment-list')).toContainText('a.txt')
  await expect(page.getByTestId('turn-stop')).toBeVisible()
  await page.getByTestId('prompt-input').press('Enter')
  await expect.poll(() => page.evaluate(() => (window as any).__mock.sentAttachments.map((a: { name: string }) => a.name))).toEqual(['a.txt'])
})

test('Dragging and dropping also attaches a file', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  const dt = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.items.add(new File(['screenshot content'], 'shot.png', { type: 'image/png' }))
    return data
  })
  await page.getByTestId('input-dropzone').dispatchEvent('drop', { dataTransfer: dt })

  await expect(page.getByTestId('attachment-list')).toContainText('shot.png')
  await page.getByTestId('prompt-input').press('Enter')
  const sent = await page.evaluate(() => (window as any).__mock.sentAttachments)
  expect(sent.at(-1).name).toBe('shot.png')
})

test('Drag-and-drop defaults to rejection across the whole window — even where there is no drop target', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const before = page.url()

  const floor = await page.evaluate(() => {
    const out: Record<string, boolean[]> = {}
    for (const where of ['sidebar', 'body']) {
      const el = where === 'body' ? document.body : document.querySelector('[data-testid="sidebar"]')!
      const data = new DataTransfer()
      data.items.add(new File(['report'], 'report.pdf', { type: 'application/pdf' }))
      out[where] = ['dragenter', 'dragover', 'drop'].map((type) => {
        const e = new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true })
        el.dispatchEvent(e)
        return e.defaultPrevented
      })
    }
    return out
  })
  expect(floor).toEqual({ sidebar: [true, true, true], body: [true, true, true] })

  expect(page.url()).toBe(before)

  await page.keyboard.press('Meta+k')
  await expect(page.getByTestId('palette-input')).toBeVisible()
  const overInput = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="palette-input"]')!
    const drag = (kind: 'text' | 'file') => {
      const data = new DataTransfer()
      if (kind === 'file') data.items.add(new File(['report'], 'report.pdf', { type: 'application/pdf' }))
      else data.setData('text/plain', 'dragged-in text')
      const e = new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true })
      el.dispatchEvent(e)
      return e.defaultPrevented
    }
    return { text: drag('text'), file: drag('file') }
  })
  expect(overInput.file).toBe(true)
  expect(overInput.text).toBe(false)
  await expect(page.getByTestId('session-view')).toBeVisible()
})

test('Dropping anywhere in the panel, not just the composer, still attaches', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  await page
    .getByTestId('chat-stream')
    .dispatchEvent('drop', { dataTransfer: await dropFile(page, 'report.pdf') })

  await expect(page.getByTestId('attachment-list')).toContainText('report.pdf')
  await page.getByTestId('prompt-input').press('Enter')
  const sent = await page.evaluate(() => (window as any).__mock.sentAttachments)
  expect(sent.at(-1).name).toBe('report.pdf')
})

test('Typing a slash shows skills, and @ shows files', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.commandState = {
      ready: true,
      commands: [
        { name: 'review', description: 'Reviews the changes', argumentHint: '<path>' },
        { name: 'commit', description: 'Commits', argumentHint: '' },
      ],
    }
    m.fsState.entries[''] = [
      { name: 'SessionView.tsx', path: 'src/SessionView.tsx', isDir: false, ignored: false },
      { name: 'store.ts', path: 'src/store.ts', isDir: false, ignored: false },
    ]
  })
  await newSession(page, 'alpha', 'task')

  await page.getByTestId('prompt-input').fill('/rev')
  await expect(page.getByTestId('autocomplete')).toBeVisible()
  await expect(page.getByTestId('autocomplete-item-0')).toContainText('/review')
  await expect(page.getByTestId('autocomplete-item-0')).toContainText('<path>')

  await page.getByTestId('prompt-input').press('Enter')
  await expect(page.getByTestId('prompt-input')).toHaveValue('/review ')
  await expect(page.getByTestId('autocomplete')).toBeHidden()

  await page.getByTestId('prompt-input').fill('take a look at this @Session')
  await expect(page.getByTestId('autocomplete-item-0')).toContainText('SessionView.tsx')
  await page.getByTestId('prompt-input').press('Enter')
  await expect(page.getByTestId('prompt-input')).toHaveValue('take a look at this @src/SessionView.tsx ')
})

async function holdComposerFrames(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const frame = window.requestAnimationFrame
    const held: FrameRequestCallback[] = []
    window.requestAnimationFrame = (callback) => (held.push(callback), 0)
    ;(window as any).__releaseComposerFrames = () => {
      window.requestAnimationFrame = frame
      for (const callback of held) callback(performance.now())
    }
  })
  return () => page.evaluate(() => (window as any).__releaseComposerFrames())
}

for (const trigger of ['/rev', '@Session']) {
  test(`Replacing text after picking ${trigger} keeps the person's selection`, async ({ page }) => {
    await setup(page, { projects: ['/tmp/alpha'] })
    await page.evaluate(() => {
      const m = (window as any).__mock
      m.commandState = { ready: true, commands: [{ name: 'review', description: '', argumentHint: '' }] }
      m.fsState.entries[''] = [
        { name: 'SessionView.tsx', path: 'src/SessionView.tsx', isDir: false, ignored: false },
      ]
    })
    await newSession(page, 'alpha', 'task')
    const input = page.getByTestId('prompt-input')
    await input.fill(trigger)
    await expect(page.getByTestId('autocomplete-item-0')).toContainText(trigger === '/rev' ? '/review' : 'SessionView.tsx')

    const release = await holdComposerFrames(page)
    await page.keyboard.press('Enter')
    await expect(input).toHaveValue(trigger === '/rev' ? '/review ' : '@src/SessionView.tsx ')
    await page.keyboard.press('ControlOrMeta+A')
    await release()
    await page.keyboard.insertText('take a look at this @Session')
    await expect(input).toHaveValue('take a look at this @Session')
    await expect(page.getByTestId('autocomplete-item-0')).toContainText('SessionView.tsx')
    await page.keyboard.press('Enter')
    await expect(input).toHaveValue('take a look at this @src/SessionView.tsx ')
  })
}

for (const source of [
  'history recall',
  'history recall with a matching draft',
  'dropping a tree path',
  'dropping a link',
  'dropping text',
]) {
  test(`Replacing text after ${source} keeps the person's selection`, async ({ page }) => {
    await setup(page, { projects: ['/tmp/alpha'] })
    await newSession(page, 'alpha', 'sent message')
    const input = page.getByTestId('prompt-input')
    const recalling = source.startsWith('history recall')
    const draft = source === 'history recall with a matching draft'
      ? 'sent message'
      : recalling ? 'unsent draft' : 'see please'
    await input.fill(draft)
    if (source !== 'history recall with a matching draft') {
      await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(4, 4))
    }
    const release = await holdComposerFrames(page)
    if (recalling) {
      await page.keyboard.press('ArrowUp')
      await expect(input).toHaveValue('sent message')
    } else {
      const data = await page.evaluateHandle((kind) => {
        const dt = new DataTransfer()
        if (kind === 'dropping a tree path') dt.setData('application/x-cc-path', 'src/a.ts')
        else {
          dt.setData('text/plain', kind === 'dropping a link' ? 'reference' : 'dropped note')
          if (kind === 'dropping a link') dt.setData('text/uri-list', 'https://example.test/reference')
        }
        return dt
      }, source)
      await page.getByTestId('input-dropzone').dispatchEvent('drop', { dataTransfer: data })
      await data.dispose()
      const expected = source === 'dropping a tree path'
        ? 'see please @src/a.ts '
        : source === 'dropping a link'
          ? 'see [reference](https://example.test/reference) please'
          : 'see dropped note please'
      await expect(input).toHaveValue(expected)
    }
    await page.keyboard.press('ControlOrMeta+A')
    await release()
    await page.keyboard.insertText('replacement text')
    await expect(input).toHaveValue('replacement text')
    if (recalling) {
      await page.keyboard.press('ArrowDown')
      await expect(input).toHaveValue(draft)
    }
  })
}

test('When skills have not loaded yet, it does not claim there are none', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    ;(window as any).__mock.commandState = { ready: false, commands: [] }
  })
  await newSession(page, 'alpha', 'task')

  await page.getByTestId('prompt-input').fill('/')
  await expect(page.getByTestId('autocomplete-note')).toContainText('Skills are not ready yet')
  await expect(page.getByTestId('autocomplete-loading')).toBeHidden()
})

test('A skills list that could not be read says so, and is asked again on the next slash (#1143 U13)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.commandsError = 'the machine did not answer'
    m.commandState = { ready: true, commands: [{ name: 'review', description: '', argumentHint: '' }] }
  })
  await newSession(page, 'alpha', 'task')
  const input = page.getByTestId('prompt-input')

  await input.fill('/rev')
  await expect(page.getByTestId('autocomplete-note')).toContainText('Could not load skills: the machine did not answer')
  await expect(page.getByTestId('autocomplete-loading')).toBeHidden()

  await page.evaluate(() => ((window as any).__mock.commandsError = null))
  await input.fill('hello')
  await input.fill('/rev')
  await expect(page.getByTestId('autocomplete-item-0')).toContainText('/review')
  await expect(page.getByTestId('autocomplete-note')).toBeHidden()
})

test('A file search that failed is not "no files", and Enter waits for the next one (#1143 U14)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.searchError = 'the index is not ready'
    m.fsState.entries[''] = [{ name: 'SessionView.tsx', path: 'src/SessionView.tsx', isDir: false, ignored: false }]
  })
  await newSession(page, 'alpha', 'task')
  const input = page.getByTestId('prompt-input')

  await input.fill('see @Ses')
  await expect(page.getByTestId('autocomplete-note')).toContainText('Could not search files: the index is not ready')

  await page.evaluate(() => ((window as any).__mock.searchError = null))
  await input.pressSequentially('s')
  await expect(page.getByTestId('autocomplete-item-0')).toContainText('SessionView.tsx')
})

test('A slash in the middle of a sentence is not treated as a command', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    ;(window as any).__mock.commandState = {
      ready: true,
      commands: [{ name: 'review', description: '', argumentHint: '' }],
    }
  })
  await newSession(page, 'alpha', 'task')

  await page.getByTestId('prompt-input').fill('the path is src/rev')
  await expect(page.getByTestId('autocomplete')).toBeHidden()
})

test('The composer height returns to one line after sending a message', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  const input = page.getByTestId('prompt-input')
  const oneLine = (await input.boundingBox())!.height

  await input.fill('line one\nline two\nline three\nline four')
  const grown = (await input.boundingBox())!.height
  expect(grown).toBeGreaterThan(oneLine + 20)

  await page.getByTestId('prompt-input').press('Enter')
  await expect(input).toHaveValue('')

  expect((await input.boundingBox())!.height).toBeCloseTo(oneLine, 0)
})

test('The composer height also follows a value inserted by autocomplete', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.fsState.entries[''] = [
      { name: 'a'.repeat(120) + '.ts', path: 'src/' + 'a'.repeat(120) + '.ts', isDir: false, ignored: false },
    ]
  })
  await newSession(page, 'alpha', 'task')

  const input = page.getByTestId('prompt-input')

  await input.fill('@a')
  await expect(page.getByTestId('autocomplete')).toBeVisible()
  const beforePick = (await input.boundingBox())!.height
  await page.keyboard.press('Tab')

  await expect(input).not.toHaveValue('@a')
  expect((await input.boundingBox())!.height).toBeGreaterThan(beforePick)
})

test('Dragging from the file tree drops an @path into the composer', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.fsState.entries[''] = [{ name: 'a.ts', path: 'src/a.ts', isDir: false, ignored: false }]
  })
  await newSession(page, 'alpha', 'task')
  await page.getByTestId('evidence-tab-files').click()

  await page.getByTestId('prompt-input').fill('take a look at this')
  await page.dragAndDrop('[data-testid="file-src/a.ts"]', '[data-testid="input-dropzone"]')

  await expect(page.getByTestId('prompt-input')).toHaveValue('take a look at this @src/a.ts ')
})

test('An unfinished draft does not follow the wrong session', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  const a = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await newSession(page, 'alpha', 'second')
  const b = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.getByTestId(`session-row-${a}`).click()
  await page.getByTestId('prompt-input').fill('what I meant to say to A')

  await page.getByTestId(`session-row-${b}`).click()
  await expect(page.getByTestId('prompt-input')).toHaveValue('')

  await page.getByTestId(`session-row-${a}`).click()
  await expect(page.getByTestId('prompt-input')).toHaveValue('what I meant to say to A')
})
async function sendMessage(page: Page, body: string) {
  const seen = await page.getByTestId('msg-user').count()
  await page.getByTestId('prompt-input').fill(body)
  await page.getByTestId('prompt-input').press('Enter')
  await expect(page.getByTestId('msg-user')).toHaveCount(seen + 1)
}

test('arrow up skips messages other sessions and app views sent (#745)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first prompt')
  await emitEvent(page, 0, {
    type: 'user_message', seq: 991, text: 'Fix issue #12. Rules: run the tests first.',
    from: { sessionId: 'parent-session', name: 'parent session' },
  })
  await emitEvent(page, 0, {
    type: 'user_message', seq: 992, text: 'Open the board',
    fromApp: { appId: 'board', projectId: null, name: 'Board' },
  })
  await expect(page.getByTestId('msg-user-from')).toHaveCount(1)

  const input = page.getByTestId('prompt-input')
  await input.click()
  await input.press('ArrowUp')
  await expect(input).toHaveValue('first prompt')
  await input.press('ArrowUp')
  await expect(input).toHaveValue('first prompt')
})

test('arrow up walks back through what you sent, arrow down walks forward (#38)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first prompt')
  await sendMessage(page, 'second thing sent')
  await sendMessage(page, 'third thing sent')

  const input = page.getByTestId('prompt-input')
  await input.click()
  await input.press('ArrowUp')
  await expect(input).toHaveValue('third thing sent')
  await input.press('ArrowUp')
  await expect(input).toHaveValue('second thing sent')
  await input.press('ArrowUp')
  await expect(input).toHaveValue('first prompt')

  await input.press('ArrowUp')
  await expect(input).toHaveValue('first prompt')

  await input.press('ArrowDown')
  await expect(input).toHaveValue('second thing sent')
})

test('arrow down past the newest gives the unsent draft back (#38)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'sent message')

  const input = page.getByTestId('prompt-input')
  await input.fill('not yet sent text')
  await input.press('ArrowUp')
  await expect(input).toHaveValue('sent message')

  await input.press('ArrowDown')
  await expect(input).toHaveValue('not yet sent text')
})

test('words a stop gives back are still there after the next message, sent from a box that held an older one (#3603)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first prompt')
  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  const input = page.getByTestId('prompt-input')
  await input.click()
  await input.press('ArrowUp')
  await expect(input).toHaveValue('first prompt')
  await input.fill('')
  await expect(page.getByTestId('turn-stop')).toBeVisible()

  await emitEvent(page, 0, { type: 'notice', level: 'warning', text: '1 message(s) were not delivered', undelivered: ['the lost words'] })
  await emitEvent(page, 0, { type: 'state_change', state: 'waiting_input', reason: 'interrupted' })
  await expect(page.getByTestId('chat-stream')).toContainText('1 message(s) were not delivered')
  await input.fill('the next message')
  await input.press('Enter')

  await expect(page.getByTestId('msg-user').last()).toContainText('the next message')
  await expect(input).toHaveValue('the lost words')
})

for (const use of ['sent', 'sent with a file', 'made a command', 'sent as a reply to a mail'] as const) {
  test(`an older message called up and ${use} leaves the unsent text in the box (#3603)`, async ({ page }) => {
    await setup(page, { projects: ['/tmp/alpha'] })
    const sid = await newSession(page, 'alpha', 'sent message')
    const input = page.getByTestId(/^(prompt-input|mail-reply)$/)
    await input.fill('not yet sent text')
    if (use === 'sent with a file') {
      await page.getByTestId('attach-input').setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })
      await expect(page.getByTestId('attachment-list')).toContainText('a.txt')
    }
    await input.press('ArrowUp')
    await expect(input).toHaveValue('sent message')
    if (use === 'sent as a reply to a mail') {
      await page.evaluate((sessionId) => {
        const g = window as any
        const id = g.__mock.seedMail({ from: { address: `session:mock/${sessionId}`, kind: 'session', sessionId, name: 'Worker', state: 'idle' }, body: 'main or release?' })
        return g.__mock.mail.read({ id }).then(({ mail }: { mail: unknown }) => g.__store.getState().replyTo(sessionId, mail))
      }, sid)
      await expect(page.getByTestId('mail-reply')).toBeVisible()
    }
    if (use === 'made a command') await input.fill('/usage')
    await input.press('Enter')
    await expect(page.getByTestId('prompt-input')).toHaveValue('not yet sent text')
    await expect(page.getByTestId('attachment-list')).toHaveCount(0)
  })
}

test('Words that come back behind a called-up message are named over it, stay there on another session, and ArrowDown shows them (#3605)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const other = await newSession(page, 'alpha', 'other task')
  const sid = await newSession(page, 'alpha', 'sent message')
  const input = page.getByTestId('prompt-input')
  const behind = page.getByTestId('composer-behind')
  await input.click()
  await input.press('ArrowUp')
  await expect(input).toHaveValue('sent message')
  await expect(behind).toHaveCount(0)
  await comeBack(page, sid, 'the lost words')
  await expect(behind).toHaveText('Not sent yet: the lost words')
  await page.keyboard.type(', again')

  await page.getByTestId(`session-row-${other}`).click()
  await expect(input).toHaveValue('')
  await expect(behind).toHaveCount(0)
  await page.getByTestId(`session-row-${sid}`).click()
  await expect(input).toHaveValue('sent message, again')
  await expect(behind).toHaveText('Not sent yet: the lost words')
  await input.click()
  await input.press('ArrowDown')
  await expect(input).toHaveValue('the lost words')
  await expect(behind).toHaveCount(0)
})

test('ArrowUp goes on from the called-up message after another session was open, also in a conversation longer than what stays loaded (#3605)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const other = await newSession(page, 'alpha', 'other task')
  const sid = await newSession(page, 'alpha', 'task')
  await page.evaluate((id) => {
    for (let i = 0; i < 80; i++) (window as any).__mock.emit({ type: 'user_message', sessionId: id, seq: i + 10, text: `line ${i}` })
  }, sid)
  const input = page.getByTestId('prompt-input')
  await expect(page.getByTestId('chat-stream')).toContainText('line 79')
  await input.click()
  for (let i = 0; i < 20; i++) await input.press('ArrowUp')
  await expect(input).toHaveValue('line 60')
  await page.getByTestId(`session-row-${other}`).click()
  await expect(input).toHaveValue('')
  await page.getByTestId(`session-row-${sid}`).click()
  await expect(input).toHaveValue('line 60')
  await input.click()
  await input.press('ArrowUp')
  await expect(input).toHaveValue('line 59')
  await input.press('ArrowDown')
  await input.press('ArrowDown')
  await expect(input).toHaveValue('line 61')
})

test('Words that come back while the person types stand in front, and the caret and the selection stay where they were (#3605)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'task')
  const input = page.getByTestId('prompt-input')
  const selected = () => input.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))
  await input.click()
  await page.keyboard.type('half thought')
  for (let i = 0; i < 'thought'.length; i++) await page.keyboard.press('ArrowLeft')
  await comeBack(page, sid, 'first')
  await expect(input).toHaveValue('first\nhalf thought')
  await page.keyboard.type('a ')
  await expect(input).toHaveValue('first\nhalf a thought')
  for (let i = 0; i < 'thought'.length; i++) await page.keyboard.press('Shift+ArrowRight')
  await expect.poll(selected).toBe('thought')
  await comeBack(page, sid, 'second')
  await expect(input).toHaveValue('second\nfirst\nhalf a thought')
  expect(await selected()).toBe('thought')
})

test('recall does not reach into another session (#38)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'what I said to A')
  const a = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await newSession(page, 'alpha', 'what I said to B')

  const input = page.getByTestId('prompt-input')
  await input.click()
  await input.press('ArrowUp')
  await expect(input).toHaveValue('what I said to B')

  await page.getByTestId(`session-row-${a}`).click()
  await expect(input).toHaveValue('')
  await input.click()
  await input.press('ArrowUp')
  await expect(input).toHaveValue('what I said to A')
})

test('the autocomplete list keeps the arrows while it is open (#38)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    ;(window as any).__mock.commandState = {
      ready: true,
      commands: [
        { name: 'review', description: 'Reviews the changes', argumentHint: '' },
        { name: 'restart', description: 'Restarts', argumentHint: '' },
      ],
    }
  })
  await newSession(page, 'alpha', 'sent message')

  const input = page.getByTestId('prompt-input')
  await input.fill('/re')
  await expect(page.getByTestId('autocomplete')).toBeVisible()
  await expect(page.getByTestId('autocomplete-item-0')).toHaveAttribute('aria-selected', 'true')

  await input.press('ArrowDown')
  await expect(page.getByTestId('autocomplete-item-1')).toHaveAttribute('aria-selected', 'true')
  await expect(input).toHaveValue('/re')

  await input.press('ArrowUp')
  await expect(page.getByTestId('autocomplete-item-0')).toHaveAttribute('aria-selected', 'true')
  await expect(input).toHaveValue('/re')
})

test('in a multi-line draft the arrows move the caret first (#38)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'sent message')

  const input = page.getByTestId('prompt-input')
  await input.fill('line one\nline two')

  await input.press('ArrowUp')
  await expect(input).toHaveValue('line one\nline two')

  await input.press('ArrowUp')
  await expect(input).toHaveValue('sent message')
})

test('a long wrapped line moves the caret before it recalls history (#38)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'sent message')

  const input = page.getByTestId('prompt-input')
  const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ')
  await input.fill(long)

  const rows = await input.evaluate((el: HTMLTextAreaElement) => {
    const lh = parseFloat(getComputedStyle(el).lineHeight) || 16
    return Math.round(el.scrollHeight / lh)
  })
  expect(rows).toBeGreaterThan(1)

  await input.press('ArrowUp')
  await expect(input).toHaveValue(long)
  const moved = await input.evaluate((el: HTMLTextAreaElement) => el.selectionStart)
  expect(moved).toBeLessThan(long.length)

  for (let i = 0; i < rows + 1; i++) await input.press('ArrowUp')
  await expect(input).toHaveValue('sent message')
})

test('arrows do not recall while an IME is composing (#38)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'sent message')

  const input = page.getByTestId('prompt-input')
  await input.fill('ㅎ')
  await input.evaluate((el) => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', isComposing: true, bubbles: true }))
  })
  await expect(input).toHaveValue('ㅎ')

  await input.press('ArrowUp')
  await expect(input).toHaveValue('sent message')
})

test('a recalled multi-line message grows the composer (#38)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'one line')

  const input = page.getByTestId('prompt-input')
  await sendMessage(page, 'line one\nline two\nline three')
  const short = await input.evaluate((el) => el.clientHeight)

  await input.click()
  await input.press('ArrowUp')
  await expect(input).toHaveValue('line one\nline two\nline three')
  expect(await input.evaluate((el) => el.clientHeight)).toBeGreaterThan(short)
})

test('Focusing the composer wakes a dormant session', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.evaluate((sid: string) => {
    const st = (window as any).__store
    const m = (window as any).__mock
    ;[...m.heldSessions.values()].find((x: any) => x.id === sid)!.live = false
    st.setState({
      sessions: { ...st.getState().sessions, [sid]: { ...st.getState().sessions[sid], live: false } },
    })
  }, id)

  await page.getByTestId('prompt-input').blur()
  await page.getByTestId('prompt-input').click()
  await expect
    .poll(() => page.evaluate((sid: string) => (window as any).__store.getState().sessions[sid].live, id))
    .toBe(true)
  await expect(page.getByTestId('toast')).toHaveCount(0)
})

test('A message sent with an attachment renders only once', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first greeting')

  await page.evaluate(async () => {
    const store = (window as any).__store.getState()
    const sid = Object.keys(store.sessions).find((id: string) => store.sessions[id].name !== 'Assistant')
    await store.send(sid, 'take a look at this image', [
      { kind: 'image', path: '/tmp/att/shot.png', name: 'shot.png', mime: 'image/png', bytes: 10 },
    ])
  })

  const bubbles = page.getByText('take a look at this image')
  await expect(bubbles).toHaveCount(1)
  await expect(page.getByTestId('msg-user-attachment')).toContainText('shot.png')
})

test('The composer states first that text cannot answer once any file is attached to a question (#174)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'q')
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: [QUESTIONS[0]] })
  await expect(page.getByTestId('prompt-input')).toHaveAttribute('placeholder', /answer to the question/i)

  await page
    .getByTestId('attach-input')
    .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })
  await expect(page.getByTestId('attachment-list')).toContainText('notes.txt')
  await expect(page.getByTestId('prompt-input')).toHaveAttribute('placeholder', /closes the question card/i)
})

test('Nothing sends while an attachment is uploading, and it goes out with the text once it finishes (#180)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha')
  await page.evaluate(() => {
    const w = window as any
    const save = w.__mock.attachments.save
    w.__release = null
    w.__mock.attachments.save = async (...a: unknown[]) => {
      await new Promise<void>((r) => (w.__release = r))
      return save(...a)
    }
  })
  await page
    .getByTestId('attach-input')
    .setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('png') })
  await expect(page.getByTestId('attach-input')).toHaveValue('')
  await expect(page.getByTestId('attachment-uploading')).toBeVisible()

  await page.getByTestId('prompt-input').fill('take a look at this')
  await page.getByTestId('prompt-input').press('Enter')
  await expect(page.getByTestId('send')).toBeDisabled()
  await expect(page.getByTestId('prompt-input')).toHaveValue('take a look at this')
  expect(await page.evaluate(() => (window as any).__mock.sentAttachments.length)).toBe(0)

  await page.evaluate(() => (window as any).__release())
  await expect(page.getByTestId('attachment-list')).toContainText('shot.png')
  await page.getByTestId('prompt-input').press('Enter')
  await expect(page.getByTestId('msg-user').last()).toContainText('shot.png')
  expect(
    await page.evaluate(() => (window as any).__mock.sentAttachments.map((a: { name: string }) => a.name)),
  ).toEqual(['shot.png'])
})

test('Enter while the @ search for the latest keystroke is on its way picks nothing stale, and sends nothing', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.fsState.entries[''] = [
      { name: 'store.ts', path: 'src/store.ts', isDir: false, ignored: false },
      { name: 'stats.ts', path: 'src/stats.ts', isDir: false, ignored: false },
    ]
    const real = m.files.search
    const waiting: (() => void)[] = []
    ;(window as any).__answerStat = () => waiting.splice(0).forEach((answer) => answer())
    m.files.search = ({ projectId, query, limit, sessionId }: { projectId: string; query: string; limit: number; sessionId?: string }) => {
      ;(window as any).__searchedFor = sessionId
      if (!query.startsWith('sta')) return real({ projectId, query, limit })
      return new Promise((done) => waiting.push(() => done(real({ projectId, query, limit }))))
    }
  })
  await newSession(page, 'alpha', 'task')
  const input = page.getByTestId('prompt-input')
  await input.fill('look at @st')
  await expect(page.getByTestId('autocomplete-item-0')).toContainText('store.ts')
  expect(await page.evaluate(() => (window as any).__searchedFor)).toMatch(/^mock-session-/)

  await page.keyboard.type('at')
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue('look at @stat')
  await expect(page.getByTestId('autocomplete-loading')).toHaveText('Searching…')

  await page.evaluate(() => (window as any).__answerStat())
  await expect(page.getByTestId('autocomplete-item-0')).toContainText('stats.ts')
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue('look at @src/stats.ts ')
})

test('a hung @ search stops holding Enter, and the message goes out', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.fsState.entries[''] = [{ name: 'store.ts', path: 'src/store.ts', isDir: false, ignored: false }]
    const real = m.files.search
    m.files.search = ({ projectId, query, limit }: { projectId: string; query: string; limit: number }) =>
      query === 'nev' ? new Promise(() => {}) : real({ projectId, query, limit })
  })
  await newSession(page, 'alpha', 'task')
  const input = page.getByTestId('prompt-input')
  await input.fill('look at @ne')
  await page.keyboard.type('v')
  await expect(page.getByTestId('autocomplete')).toBeHidden({ timeout: 10_000 })
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue('')
  await expect(page.getByTestId('chat-stream')).toContainText('look at @nev')
})

test('narrowing an @ query that found nothing does not bring the menu back', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.fsState.entries[''] = [{ name: 'store.ts', path: 'src/store.ts', isDir: false, ignored: false }]
    const real = m.files.search
    ;(window as any).__answered = []
    m.files.search = ({ projectId, query, limit }: { projectId: string; query: string; limit: number }) =>
      real({ projectId, query, limit }).then((r: unknown) => ((window as any).__answered.push(query), r))
    ;(window as any).__menuSeen = 0
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="autocomplete"]')) (window as any).__menuSeen++
    }).observe(document.body, { childList: true, subtree: true })
  })
  await newSession(page, 'alpha', 'task')
  const input = page.getByTestId('prompt-input')
  await input.fill('look at @zz')
  await expect(page.getByTestId('autocomplete')).toBeHidden()
  await page.evaluate(() => ((window as any).__menuSeen = 0))
  await page.keyboard.type('zzz')
  await expect(input).toHaveValue('look at @zzzzz')
  await page.waitForFunction(() => (window as any).__answered.includes('zzzzz'))
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(await page.evaluate(() => (window as any).__menuSeen)).toBe(0)
})
