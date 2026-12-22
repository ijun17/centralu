import { isAbsolute, relative, sep } from 'node:path'

export function relativeInside(root, path) {
  const rel = relative(root, path)
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel
}
