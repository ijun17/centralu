export const INPUT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-ce47a1ce47a1$/i

export function newInputId(): ReturnType<typeof crypto.randomUUID> {
  const id = crypto.randomUUID()
  return `${id.slice(0, 8)}-${id.slice(9, 13)}-${id.slice(14, 18)}-${id.slice(19, 23)}-ce47a1ce47a1`
}

export const isInputId = (id: unknown): boolean => typeof id === 'string' && INPUT_ID.test(id)
