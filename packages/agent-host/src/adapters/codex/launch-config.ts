import { realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { PermissionPreset } from '@cc/protocol'
import { readsRepoFiles, type CreateSessionOpts } from '../contract.js'

export function permissionOptionsFor(preset: PermissionPreset): Record<string, unknown> {
  if (preset === 'auto') return { approvalPolicy: 'never', sandbox: 'danger-full-access' }
  return {}
}

export function repoFilesConfig(opts: Pick<CreateSessionOpts, 'cwd' | 'projectTrusted' | 'noSettingFiles'>): Record<string, unknown> {
  if (readsRepoFiles(opts)) return {}
  const keys = new Set<string>()
  for (const start of folderForms(opts.cwd)) {
    for (let dir = start; ; dir = dirname(dir)) {
      keys.add(dir)
      if (dirname(dir) === dir) break
    }
  }
  return {
    project_doc_max_bytes: 0,
    projects: Object.fromEntries([...keys].map((k) => [k, { trust_level: 'untrusted' }])),
  }
}

export function folderForms(path: string): string[] {
  let real: string
  try {
    real = realpathSync.native(path)
  } catch {
    real = resolve(path)
  }
  return [...new Set([resolve(path), real])]
}


export const CODEX_TOOL_TIMEOUT_SEC = 300
