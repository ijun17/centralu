import { z } from 'zod'

export const ATTACHMENT_MAX_BYTES = 32 * 1048576
export const ATTACHMENT_MAX_BASE64 = Math.ceil(ATTACHMENT_MAX_BYTES / 3) * 4

export const MAIL_SECRET_MAX_CHARS = 64 * 1024
export const MAIL_SECRET_NAME_MAX = 60
export const MAIL_SECRET_FILE = /^[0-9a-f]{32}$/

export const SIGN_IN_KEY_MAX_CHARS = 4096

export const SECRET_CALLS = {
  'secrets.save': { flag: 'takesSecrets', what: 'a secret', again: 'send again' },
  'agents.signInWithKey': { flag: 'takesSignInKey', what: 'an API key', again: 'save it again' },
} as const

export type SecretFlag = (typeof SECRET_CALLS)[keyof typeof SECRET_CALLS]['flag']

export const secretCall = (method: string): (typeof SECRET_CALLS)[keyof typeof SECRET_CALLS] | null =>
  method === 'secrets.save' || method === 'agents.signInWithKey' ? SECRET_CALLS[method] : null

export const secretFlags = (hello: Partial<Record<SecretFlag, true>>): SecretFlag[] =>
  Object.values(SECRET_CALLS).flatMap(({ flag }) => (hello[flag] === true ? [flag] : []))

export const FS_EXISTS_MAX_PATHS = 200

export const MessageImageRefusal = z.enum([
  'not_mentioned',
  'not_found',
  'not_an_image',
  'too_large',
  'unreadable',
])
export type MessageImageRefusal = z.infer<typeof MessageImageRefusal>

export const IMAGE_PREVIEW_MAX_BYTES = 10 * 1024 * 1024

export const FsEntry = z.object({
  name: z.string(),
  path: z.string(),
  isDir: z.boolean(),
  ignored: z.boolean(),
})
export type FsEntry = z.infer<typeof FsEntry>

export const FsFile = z.object({
  text: z.string(),
  truncated: z.boolean(),
  binary: z.boolean(),
  bytes: z.number(),
  image: z.object({ mime: z.string(), data: z.string() }).optional(),
  previewError: z.string().optional(),
})
export type FsFile = z.infer<typeof FsFile>

export const MessageImage = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), mime: z.string(), data: z.string(), file: z.string().optional() }),
  z.object({
    ok: z.literal(false),
    reason: MessageImageRefusal,
    message: z.string(),
    file: z.string().optional(),
  }),
])
export type MessageImage = z.infer<typeof MessageImage>

export const MessageFileRefusal = z.enum(['not_mentioned', 'not_found', 'unreadable'])
export type MessageFileRefusal = z.infer<typeof MessageFileRefusal>

export const MessageFile = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), file: z.string() }),
  z.object({ ok: z.literal(false), reason: MessageFileRefusal, message: z.string() }),
])
export type MessageFile = z.infer<typeof MessageFile>

export const FsResolvePurpose = z.enum(['trash', 'reveal', 'open', 'project'])
export type FsResolvePurpose = z.infer<typeof FsResolvePurpose>
