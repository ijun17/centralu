import type { MachineProbe } from '@cc/protocol'
import { runSsh, SshRunFailure } from './ssh-run.js'
import { lastLine, powershell, WSL_DISTRO_RE } from './tunnel.js'
import { rpcError } from '../kernel/rpc-error.js'

const PROBE_MARK = 'CENTRALU-PROBE'

const PROBE_PS = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "$l = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'",
  '$d = (Get-ItemProperty -LiteralPath $l).DefaultDistribution',
  `"${PROBE_MARK} platform=$([Environment]::OSVersion.Platform)"`,
  `"${PROBE_MARK} shell=$((Get-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\OpenSSH').DefaultShell)"`,
  'Get-ChildItem -LiteralPath $l | ForEach-Object { $n = (Get-ItemProperty -LiteralPath $_.PSPath).DistributionName; ' +
    `if ($n) { if ($_.PSChildName -eq $d) { "${PROBE_MARK} wsl-default=$n" } else { "${PROBE_MARK} wsl=$n" } } }`,
].join('\n')

export function probeCommand(): string {
  return powershell(PROBE_PS)
}

export function parseProbe(target: string, run: { code: number | null; stdout: string; stderr: string }): MachineProbe {
  const base = { sshTarget: target, windowsShell: null, wslDistros: [], error: null }
  if (run.code === 255) return { ...base, reachable: false, os: null, error: lastLine(run.stderr) || 'ssh could not reach it' }
  const facts = new Map<string, string[]>()
  for (const raw of run.stdout.split('\n')) {
    const m = new RegExp(`^${PROBE_MARK} ([a-z-]+)=(.*)$`).exec(raw.replace(/\r$/, '').trim())
    if (m) facts.set(m[1]!, [...(facts.get(m[1]!) ?? []), m[2]!.trim()])
  }
  const platform = facts.get('platform')?.[0]
  if (platform?.startsWith('Win')) {
    const shell = (facts.get('shell')?.[0] ?? '').replace(/^"|"$/g, '')
    const exe = shell.split(/[\\/]/).pop()!.toLowerCase()
    const windowsShell = !shell || exe === 'cmd.exe' ? 'cmd' : exe === 'powershell.exe' ? 'powershell' : exe === 'pwsh.exe' ? 'pwsh' : 'other'
    const distro = (name: string) => WSL_DISTRO_RE.test(name) && !/^docker-desktop/i.test(name)
    const wslDistros = [
      ...(facts.get('wsl-default') ?? []).filter(distro).map((name) => ({ name, default: true })),
      ...(facts.get('wsl') ?? []).filter(distro).map((name) => ({ name, default: false })),
    ]
    return { ...base, reachable: true, os: 'windows', windowsShell, wslDistros }
  }
  if (platform === 'Unix') return { ...base, reachable: true, os: 'posix' }
  if (run.code === 127 || /powershell: (command )?not found|not found: powershell|Unknown command:? .?powershell/i.test(run.stderr)) {
    return { ...base, reachable: true, os: 'posix' }
  }
  return { ...base, reachable: true, os: null, error: lastLine(run.stderr) || (run.code ? `It answered with exit ${run.code} and nothing Centralu reads` : 'It answered nothing Centralu reads') }
}

export type ProbeOptions = {
  ssh?: string
  configFile?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
}

export function probeTarget(target: string, opts: ProbeOptions = {}): Promise<MachineProbe> {
  const t = target.trim()
  if (!t || t.startsWith('-') || /\s/.test(t)) {
    return Promise.reject(rpcError('Not an ssh target: use a host alias from ~/.ssh/config, or user@host'))
  }
  const args = [...(opts.configFile ? ['-F', opts.configFile] : []), '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', t, probeCommand()]
  return runSsh({ ssh: opts.ssh, args, env: opts.env, timeoutMs: opts.timeoutMs ?? 30_000, label: t }).then(
    (run) => parseProbe(t, run),
    (e: unknown) => {
      const kind = e instanceof SshRunFailure ? e.kind : 'spawn'
      const why = kind === 'timeout' ? `ssh to ${t} did not answer in time` : kind === 'spawn' ? `Could not run ssh: ${(e as Error).message}` : (e as Error).message
      return parseProbe(t, { code: 255, stdout: '', stderr: why })
    },
  )
}
