import { execFileSync } from 'node:child_process'

export function processes() {
  try {
    const out =
      process.platform === 'win32'
        ? execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine)" }'], { encoding: 'utf8', maxBuffer: 64 << 20 })
        : execFileSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 64 << 20 })
    return parseProcesses(out)
  } catch {
    return []
  }
}

export function parseProcesses(out) {
  return out.split('\n').flatMap((l) => {
    const m = l.trim().match(/^(\d+)\s+(\d+)\s*(.*)$/)
    return m ? [{ pid: m[1], ppid: m[2], cmd: m[3] }] : []
  })
}

export function agentProcesses(all, isAgent) {
  const matched = all.filter((p) => isAgent(p.cmd) && !/^(pgrep|ps)\b/.test(p.cmd))
  const pids = new Set(matched.map((p) => p.pid))
  return matched.filter((p) => !pids.has(p.ppid))
}

export function ownAgents(isAgent, list = processes) {
  const seen = new Set()
  return (hostPid) => {
    const all = list()
    const tree = new Set([String(hostPid)])
    for (let grew = true; grew; ) {
      grew = false
      for (const p of all) if (tree.has(p.ppid) && !tree.has(p.pid)) (tree.add(p.pid), (grew = true))
    }
    for (const p of agentProcesses(all, isAgent)) if (tree.has(p.pid)) seen.add(p.pid)
    const alive = new Set(all.filter((p) => isAgent(p.cmd)).map((p) => p.pid))
    return [...seen].filter((pid) => alive.has(pid))
  }
}
