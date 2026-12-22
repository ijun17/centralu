import { z } from 'zod'

export const INTERNAL_DRAG_MIME = 'application/x-cc-internal'

export function markPictureDrag(e: DragEvent, mark: string): void {
  const pressed = e.target instanceof Node ? e.target : null
  const selection = getSelection()
  const picked = pressed && selection && !selection.isCollapsed && selection.containsNode(pressed, true) ? selection : null
  const dragged = picked ? picked.getRangeAt(0).cloneContents() : pressed
  const picture = 'img, svg, input[type=image], object, embed'
  const isPicture = dragged instanceof Element && dragged.matches(picture)
  const holdsPicture = (dragged instanceof Element || dragged instanceof DocumentFragment) && dragged.querySelector(picture)
  if (!e.dataTransfer || (!isPicture && !holdsPicture)) return
  e.dataTransfer.setData(mark, '1')
  if (picked) e.dataTransfer.setData('text/plain', String(picked))
}

export const APP_DRAG_NOTIFICATION = 'centralu/notifications/drag'

export const APP_DRAG_TEXT_MAX = 4096

export const AppDragMessage = z.discriminatedUnion('phase', [
  z.object({
    phase: z.literal('start'),
    uri: z.string().max(APP_DRAG_TEXT_MAX),
    text: z.string().max(APP_DRAG_TEXT_MAX),
  }),
  z.object({
    phase: z.literal('end'),
    x: z.number(),
    y: z.number(),
    width: z.number().positive(),
    height: z.number().positive(),
  }),
])
export type AppDragMessage = z.infer<typeof AppDragMessage>

export const AppReach = z.discriminatedUnion('reachable', [
  z.object({ reachable: z.literal(true) }),
  z.object({
    reachable: z.literal(false),
    reason: z.enum(['other-project', 'untrusted', 'app-unusable', 'restart', 'bridge-failed', 'unavailable']),
    status: z.string().optional(),
  }),
])
export type AppReach = z.infer<typeof AppReach>
