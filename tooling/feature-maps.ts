import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO_PATH = /`((?:packages|apps|e2e|docs|tooling|scripts|packaging)\/[^`\s]+)`/g

export function missingPaths(text: string, exists: (path: string) => boolean): string[] {
  const named = [...text.matchAll(REPO_PATH)].map((m) => m[1] ?? '')
  return [...new Set(named)].filter((path) => !exists(path))
}

export function staleMaps(root: string): { map: string; missing: string[] }[] {
  const folder = join(root, 'docs', 'feature-maps')
  return readdirSync(folder)
    .filter((name) => name.endsWith('.md'))
    .map((name) => ({ map: name, missing: missingPaths(readFileSync(join(folder, name), 'utf8'), (path) => existsSync(join(root, path))) }))
    .filter((m) => m.missing.length > 0)
}
