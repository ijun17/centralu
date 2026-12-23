import { AppDragMessage, type AppId } from '@cc/protocol/client'

export const MINIAPP_LINK_DROP_EVENT = 'cc-app-link-drop'

export type MiniappLinkDrop = {
  uri: string
  text: string
  from: { appId: AppId; projectId: string | null }
  landed: boolean
}

type Box = { left: number; top: number; width: number; height: number }
type End = Extract<AppDragMessage, { phase: 'end' }>

const DRAG_START_TTL_MS = 120_000

function contentBox(frame: HTMLIFrameElement): Box {
  const rect = frame.getBoundingClientRect()
  const cs = getComputedStyle(frame)
  const k = frame.offsetWidth > 0 ? rect.width / frame.offsetWidth : 1
  const l = parseFloat(cs.borderLeftWidth) * k || 0
  const r = parseFloat(cs.borderRightWidth) * k || 0
  const t = parseFloat(cs.borderTopWidth) * k || 0
  const b = parseFloat(cs.borderBottomWidth) * k || 0
  return { left: rect.left + l, top: rect.top + t, width: rect.width - l - r, height: rect.height - t - b }
}

export function pagePoint(end: Pick<End, 'x' | 'y' | 'width' | 'height'>, box: Box, inPage: boolean): { x: number; y: number } {
  if (inPage) return { x: end.x, y: end.y }
  return { x: box.left + (end.x * box.width) / end.width, y: box.top + (end.y * box.height) / end.height }
}

const inside = (p: { x: number; y: number }, b: Box) => p.x >= b.left && p.x < b.left + b.width && p.y >= b.top && p.y < b.top + b.height

export class DragRelay {
  private started: { uri: string; text: string; at: number } | null = null

  constructor(
    private readonly frame: () => HTMLIFrameElement | null,
    private readonly from: () => MiniappLinkDrop['from'],
    private readonly endInPage: boolean,
    private readonly now: () => number = Date.now,
  ) {}

  take(params: unknown): MiniappLinkDrop | null {
    const parsed = AppDragMessage.safeParse(params)
    if (!parsed.success) return null
    const m = parsed.data
    if (m.phase === 'start') {
      this.started = m.uri || m.text ? { uri: m.uri, text: m.text, at: this.now() } : null
      return null
    }
    const started = this.started
    this.started = null
    const frame = this.frame()
    if (!started || !frame || this.now() - started.at > DRAG_START_TTL_MS) return null
    const doc = frame.ownerDocument
    if (doc.activeElement !== frame) return null
    const box = contentBox(frame)
    const at = pagePoint(m, box, this.endInPage)
    if (inside(at, box)) return null
    const target = doc.elementFromPoint(at.x, at.y)
    if (!target || target instanceof HTMLIFrameElement) return null
    const drop: MiniappLinkDrop = { uri: started.uri, text: started.text, from: this.from(), landed: false }
    target.dispatchEvent(new CustomEvent<MiniappLinkDrop>(MINIAPP_LINK_DROP_EVENT, { bubbles: true, detail: drop }))
    return drop
  }
}
