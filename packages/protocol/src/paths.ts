export function wireSegments(path: string): string[] {
  return path.split('/')
}

export function wireBaseName(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? ''
}

export function wireParent(path: string): string {
  const cut = path.lastIndexOf('/')
  return cut < 0 ? '' : path.slice(0, cut)
}

export function wireJoin(...parts: string[]): string {
  return parts.filter(Boolean).join('/')
}

export function osPathBaseName(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() ?? ''
}

export const MAX_GIT_URL_LENGTH = 2048

export function gitSourceError(url: string): string | null {
  const u = url.trim()
  if (!u) return 'Give the address of the repository to clone.'
  if (u.length > MAX_GIT_URL_LENGTH) return 'The repository address is too long.'
  if (u.includes('::'))
    return 'Transport helpers such as ext:: are not cloned — give an https:// or ssh address.'
  if (/[\s\p{Cc}]/u.test(u))
    return 'The repository address has a space or a control character in it.'
  if (u.startsWith('-')) return 'A repository address cannot start with "-".'
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(u)?.[1]?.toLowerCase()
  if (scheme) {
    if (scheme !== 'https' && scheme !== 'ssh') {
      return `${scheme}:// addresses are not cloned — only https://, ssh:// and user@host:path.`
    }
    let parsed: URL
    try {
      parsed = new URL(u)
    } catch {
      return 'That is not a repository address.'
    }
    if (!parsed.hostname || parsed.hostname.startsWith('-') || parsed.username.startsWith('-'))
      return 'The repository address names no host.'
    if (parsed.password)
      return 'Leave the password out of the address — the machine’s own saved sign-in is used.'
    if (parsed.pathname.replace(/\/+/g, '') === '') return 'The repository address names no repository.'
    return null
  }
  const scp = /^(?:[A-Za-z0-9._~-]+@)?([A-Za-z0-9.-]+):(.+)$/.exec(u)
  const [, scpHost, scpPath] = scp ?? []
  if (
    scpHost !== undefined &&
    scpPath !== undefined &&
    scpHost.length > 1 &&
    !scpHost.startsWith('-') &&
    !scpPath.startsWith('-')
  )
    return null
  return 'A local folder is not cloned — give an https://, ssh:// or user@host:path address.'
}

export function gitRemoteKey(url: string): string | null {
  let u = url.trim()
  if (!u) return null
  u = u
    .replace(/[?#].*$/, '')
    .replace(/[/\\]+$/, '')
    .replace(/\.git$/i, '')
    .replace(/[/\\]+$/, '')
  const [, schemeName, rest] = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(.*)$/.exec(u) ?? []
  let host: string
  let path: string
  if (schemeName !== undefined && rest !== undefined) {
    if (schemeName.toLowerCase() === 'file') return null
    const slash = rest.indexOf('/')
    const authority = slash < 0 ? rest : rest.slice(0, slash)
    host = authority.replace(/^.*@/, '').replace(/:\d*$/, '')
    path = slash < 0 ? '' : rest.slice(slash + 1)
  } else {
    const [, scpHost, scpPath] = /^(?:[^@/\\]+@)?([A-Za-z0-9.-]{2,}):(?![/\\]{2})(.+)$/.exec(u) ?? []
    if (scpHost === undefined || scpPath === undefined) return null
    host = scpHost
    path = scpPath
  }
  path = path
    .replace(/\\/g, '/')
    .replace(/^~\//, '')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+|\/+$/g, '')
  if (!host || !path) return null
  return `${host.toLowerCase()}/${path}`
}

export function repoNameOf(url: string): string {
  const path = url
    .trim()
    .replace(/[?#].*$/, '')
    .replace(/[/\\]+$/, '')
    .replace(/\.git$/i, '')
  return path.split(/[/:\\]/).pop() ?? ''
}

const WINDOWS_RESERVED_NAME = /^(?:(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(\..*)?|conin\$|conout\$)$/i
const MAX_FOLDER_NAME_BYTES = 255

export const windowsShortens = (name: string): boolean => /[. ]$/.test(name)

export function folderNameError(name: string, windows: boolean): string | null {
  if (!name) return 'Give the new folder a name.'
  if (name === '.' || name === '..') return `"${name}" is not a folder name.`
  if (/[/\\]/.test(name)) return 'The name is one folder, without / or \\ in it.'
  if (/\p{Cc}/u.test(name)) return 'The name has a control character in it.'
  if (new TextEncoder().encode(name).length > MAX_FOLDER_NAME_BYTES)
    return 'The name is too long for a folder.'
  if (WINDOWS_RESERVED_NAME.test(name))
    return `"${name}" is a name Windows keeps for a device — choose another.`
  if (windows) {
    if (/[<>:"|?*]/.test(name))
      return 'The name has a character Windows does not allow in a folder name (< > : " | ? *).'
    if (windowsShortens(name)) return 'A folder name on Windows cannot end with a dot or a space.'
  }
  return null
}
