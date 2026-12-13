import { wireSegments, type MachineInfo } from '@cc/protocol/client'

export type RemoteIdeTarget = { ok: true; url: string } | { ok: false; reason: string }

const LINKABLE_TARGET = /^[^\s/\\?#]+$/

const WINDOWS_DRIVE = /^([A-Za-z]):[\\/]?(.*)$/

export function remoteIdeSupport(machine: Pick<MachineInfo, 'name' | 'sshTarget' | 'shell'>): { ok: true } | { ok: false; reason: string } {
  if (machine.shell === 'wsl') {
    return { ok: false, reason: `VS Code's Remote-SSH reaches Windows on ${machine.name}, not the WSL distro the project is in` }
  }
  if (!LINKABLE_TARGET.test(machine.sshTarget) || machine.sshTarget.startsWith('-')) {
    return { ok: false, reason: `VS Code's Remote-SSH needs a host name or a ~/.ssh/config alias, not ${machine.sshTarget}` }
  }
  return { ok: true }
}

export function remoteIdeUrl(
  machine: Pick<MachineInfo, 'name' | 'sshTarget' | 'shell'>,
  root: string,
  rel: string,
  file?: { line?: number | null },
): RemoteIdeTarget {
  const support = remoteIdeSupport(machine)
  if (!support.ok) return support

  let segments: string[]
  let drive: string | null = null
  if (machine.shell === 'powershell') {
    const [, letter, rest] = WINDOWS_DRIVE.exec(root) ?? []
    if (letter === undefined || rest === undefined) return { ok: false, reason: `VS Code's Remote-SSH opens a folder on a drive; ${root} is not one` }
    drive = `${letter.toUpperCase()}:`
    segments = rest.split(/[\\/]/)
  } else {
    if (!root.startsWith('/')) return { ok: false, reason: `${root} is not an absolute path on ${machine.name}` }
    segments = wireSegments(root)
  }
  segments.push(...wireSegments(rel))
  const parts = segments.filter((s) => s !== '' && s !== '.')
  if (parts.includes('..')) return { ok: false, reason: `${rel} leaves the project` }

  const path = (drive ? `/${drive}` : '') + parts.map((s) => `/${encodeURIComponent(s)}`).join('') || '/'
  const line = file ? `:${Math.max(1, Math.trunc(file.line ?? 1))}` : ''
  const target = encodeURIComponent(machine.sshTarget).replaceAll('%40', '@')
  return { ok: true, url: `vscode://vscode-remote/ssh-remote+${target}${path}${line}` }
}
