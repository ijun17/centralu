import { z } from 'zod'

export const INTERNAL_DRAG_MIME = 'application/x-cc-internal'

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
