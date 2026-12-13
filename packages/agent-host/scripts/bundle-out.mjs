import { isAbsolute, relative, resolve } from 'node:path'

export function bundleOutFolder(dir, root) {
  if (!dir || !isAbsolute(dir)) throw new Error(`CC_BUNDLE_OUT must be an absolute path: ${dir}`)
  const out = resolve(dir)
  const outside = (from, to) => {
    const rel = relative(from, to)
    return rel.startsWith('..') || isAbsolute(rel)
  }
  if (!outside(root, out) || !outside(out, root)) throw new Error(`CC_BUNDLE_OUT must be outside the checkout ${root}: ${out}`)
  return out
}
