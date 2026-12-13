import type { Locator, Page } from '@playwright/test'
import { chordKeys, hick, pointing, strokesOf, type Box, type Choice, type Point, type Step } from './klm.js'

export class Recorder {
  private readonly log: Step[] = []
  private at: Point = { x: 0, y: 0 }
  readonly warnings: string[] = []

  constructor(readonly page: Page) {}

  async begin(start?: Point): Promise<void> {
    const size = this.page.viewportSize() ?? { width: 1280, height: 840 }
    this.at = start ?? { x: Math.round(size.width / 2), y: Math.round(size.height / 2) }
    await this.page.mouse.move(this.at.x, this.at.y)
  }

  steps(): Step[] {
    return [...this.log]
  }

  async press(chord: string, opts: { continues?: boolean; redundant?: boolean; among?: Locator | number; label?: string } = {}): Promise<void> {
    const choice = await this.choice(opts.among)
    await this.page.keyboard.press(chord)
    this.log.push({
      kind: 'press',
      label: opts.label ?? chord.replace(/ControlOrMeta/g, 'Mod'),
      keys: chordKeys(chord),
      ...(opts.continues ? { continues: true } : {}),
      ...(opts.redundant ? { redundant: true } : {}),
      ...(choice ? { choice } : {}),
    })
  }

  async type(text: string, opts: { string?: 'constant' | 'variable'; label?: string } = {}): Promise<void> {
    await this.page.keyboard.type(text)
    this.log.push({ kind: 'type', label: opts.label ?? JSON.stringify(text), text, strokes: strokesOf(text), string: opts.string ?? 'variable' })
  }

  async fill(field: Locator, text: string, opts: { string?: 'constant' | 'variable'; label?: string } = {}): Promise<void> {
    if (!(await hasFocus(field))) await this.click(field, { role: 'argument', label: `${opts.label ?? describe(field)} (focus)` })
    await this.type(text, opts)
  }

  async click(
    target: Locator,
    opts: { role?: 'command' | 'argument'; continues?: boolean; among?: Locator | number; label?: string } = {},
  ): Promise<void> {
    const choice = await this.choice(opts.among)
    const box = await this.boxOf(target)
    const p = pointing(this.at, box)
    await target.click({ position: { x: box.width / 2, y: box.height / 2 } })
    this.at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    this.log.push({
      kind: 'click',
      label: opts.label ?? describe(target),
      role: opts.role ?? 'command',
      pointing: p,
      ...(opts.continues ? { continues: true } : {}),
      ...(choice ? { choice } : {}),
    })
  }

  async point(target: Locator, opts: { label?: string } = {}): Promise<void> {
    const box = await this.boxOf(target)
    const p = pointing(this.at, box)
    this.at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await this.page.mouse.move(this.at.x, this.at.y)
    this.log.push({ kind: 'point', label: opts.label ?? describe(target), pointing: p })
  }

  async drag(source: Locator, target: Locator, opts: { at?: Point; label?: string } = {}): Promise<void> {
    const from = await this.boxOf(source)
    const grab = pointing(this.at, from)
    const grabbed = { x: from.x + from.width / 2, y: from.y + from.height / 2 }
    const to = await this.boxOf(target)
    const offset = opts.at ?? { x: to.width / 2, y: to.height / 2 }
    const dropped = { x: to.x + offset.x, y: to.y + offset.y }
    const drop = pointing(grabbed, { x: dropped.x - to.width / 2, y: dropped.y - to.height / 2, width: to.width, height: to.height })
    await this.page.mouse.move(grabbed.x, grabbed.y)
    await this.page.mouse.down()
    await this.page.mouse.move(dropped.x + 20, dropped.y, { steps: 8 })
    await this.page.mouse.move(dropped.x, dropped.y, { steps: 4 })
    await this.page.mouse.up()
    this.at = dropped
    this.log.push({ kind: 'drag', label: opts.label ?? `${describe(source)} → ${describe(target)}`, grab, drop })
  }

  async until(label: string, check: () => Promise<unknown>): Promise<void> {
    const t0 = performance.now()
    await check()
    this.log.push({ kind: 'wait', label, ms: performance.now() - t0 })
  }

  private async choice(among: Locator | number | undefined): Promise<Choice | undefined> {
    if (among === undefined) return undefined
    const n = typeof among === 'number' ? among : await among.count()
    return hick(n)
  }

  private async boxOf(target: Locator): Promise<Box> {
    await target.waitFor({ state: 'visible' })
    const before = await target.boundingBox()
    const size = this.page.viewportSize()
    if (before && size && (before.y < 0 || before.x < 0 || before.y + before.height > size.height || before.x + before.width > size.width)) {
      this.warnings.push(`${describe(target)} was outside the window: the scroll to reach it is not counted`)
      await target.scrollIntoViewIfNeeded()
    }
    const box = await target.boundingBox()
    if (!box) throw new Error(`${describe(target)} has no box to point at`)
    return box
  }
}

function describe(target: Locator): string {
  const s = String(target)
  return /getByTestId\('([^']+)'\)/.exec(s)?.[1] ?? s
}

async function hasFocus(field: Locator): Promise<boolean> {
  return field.evaluate((el) => {
    const active = el.ownerDocument.activeElement
    return active !== null && (el === active || el.contains(active))
  })
}
