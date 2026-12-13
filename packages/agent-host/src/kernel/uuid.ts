import type { randomUUID } from 'node:crypto'

const UUID_FORMAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(s: string): s is ReturnType<typeof randomUUID> {
  return UUID_FORMAT.test(s)
}
