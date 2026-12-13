import { execFileSync } from 'node:child_process'
import { versionOnlyDirt } from '../../../scripts/stamp-version.mjs'

export function buildId(root) {
  try {
    const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    return versionOnlyDirt(root).length ? `${sha}-dirty` : sha
  } catch {
    return 'unknown'
  }
}
