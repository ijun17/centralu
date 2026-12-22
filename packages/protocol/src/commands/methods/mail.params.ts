import { z } from 'zod'

export const mailParams = {
  'mail.inbox': z.object({ before: z.string().optional() }),
  'mail.read': z.object({ id: z.string() }),
  'mail.peek': z.object({ id: z.string() }),
  'mail.answer': z.object({ id: z.string(), text: z.string().min(1), choice: z.number().int().min(0).optional() }),
  'mail.done': z.object({ id: z.string() }),
} as const
