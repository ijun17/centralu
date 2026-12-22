import { isAbsolute, resolve } from 'node:path'
import { relativeInside } from '../../../scripts/relative-inside.mjs'

export function bundleOutFolder(dir, root) {
  if (!dir || !isAbsolute(dir)) throw new Error(`CC_BUNDLE_OUT must be an absolute path: ${dir}`)
  const out = resolve(dir)
  if (relativeInside(root, out) !== null || relativeInside(out, root) !== null) throw new Error(`CC_BUNDLE_OUT must be outside the checkout ${root}: ${out}`)
  return out
}
