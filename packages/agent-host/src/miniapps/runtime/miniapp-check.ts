import { durationText } from '../../timing.js'
import type { ReadResourceResult } from '@modelcontextprotocol/client'
import { appLabel } from '@cc/protocol'
import type { MiniappLifecycle } from './miniapp-lifecycle.js'
import { resetLife, type MiniappEntry, type Blocker } from './miniapp-entry.js'
import { checkScreen, checkTools, formatReport, type MiniappCheckReport, type CheckFinding, type CheckedTool } from './check.js'
import type { MiniappRef } from '../rules/ref.js'
import type { RuntimeTiming } from './runtime-types.js'

export type CheckHost = {
  readonly timing: RuntimeTiming
  readonly lifecycle: MiniappLifecycle
  rescanNow(ref: MiniappRef): void
  find(ref: MiniappRef): MiniappEntry | undefined
  blocker(e: MiniappEntry, opts: { fresh?: boolean }): Blocker | null
  appsChanged(): void
}

const CHECK_WHERE: Record<Blocker['kind'], CheckFinding['where']> = {
  invalid: 'manifest',
  untrusted: 'trust',
  off: 'mini app',
  failed: 'start',
}

export async function checkMiniapp(host: CheckHost, ref: MiniappRef): Promise<MiniappCheckReport> {
  const label = appLabel(ref)
  const findings: CheckFinding[] = []
  const notes: string[] = []
  let tools: CheckedTool[] = []
  const screens: { uri: string; chars: number }[] = []
  let procLine: string | null = null
  let restarted = false
  const report = (stderr: string | null) => formatReport(label, { findings, tools, screens }, { process: procLine, notes, stderr, restarted })

  host.rescanNow(ref)
  const e = host.find(ref)
  if (!e) {
    findings.push({ level: 'problem', where: 'mini app', message: 'its folder was removed or renamed' })
    return report(null)
  }
  for (const w of e.warnings) findings.push({ level: 'warning', where: 'manifest', message: w })
  const blocked = host.blocker(e, { fresh: true })
  if (blocked) {
    findings.push({ level: 'problem', where: CHECK_WHERE[blocked.kind], message: blocked.kind === 'invalid' ? (e.error ?? 'the manifest is invalid') : blocked.reason })
    return report(null)
  }

  for (;;) {
    if (e.life.inflight === 0) {
      const wasStopped = e.life.gaveUp
      void host.lifecycle.halt(e, 'check: starting again from the files on disk')
      resetLife(e.life)
      if (wasStopped) host.appsChanged()
      restarted = true
      break
    }
    const busy = e.life.inflight
    if (!(await host.lifecycle.drain(e, host.timing.checkDrainMs))) {
      notes.push(
        `${busy} call${busy === 1 ? ' was' : 's were'} still running after ${durationText(host.timing.checkDrainMs)}, so the mini app was not restarted — ` +
          'this report is about the process that was already running, which may not have your latest code',
      )
      break
    }
  }

  let stderr: string | null = null
  let mask = (text: string): string => text
  const maskFinding = (f: CheckFinding): CheckFinding => ({ ...f, where: mask(f.where), message: mask(f.message) })
  try {
    await host.lifecycle.use(e, async (proc) => {
      mask = (text) => proc.log.mask(text)
      const listed = await proc.client.listTools(undefined, { timeout: host.timing.connectTimeoutMs })
      proc.tools = listed.tools
      host.lifecycle.readTools(e, proc)
      const t = checkTools(e.manifest!, listed.tools)
      findings.push(...t.findings.map(maskFinding))
      tools = t.tools.map((x) => ({ ...x, name: mask(x.name), screen: x.screen === null ? null : mask(x.screen) }))
      for (const uri of t.screens) {
        let read: ReadResourceResult | Error
        try {
          read = await proc.client.readResource({ uri }, { timeout: host.timing.connectTimeoutMs })
        } catch (err) {
          read = err as Error
        }
        const s = checkScreen(uri, read)
        findings.push(...s.findings.map(maskFinding))
        screens.push({ uri: mask(uri), chars: s.chars })
      }
      procLine = `pid ${proc.child.pid}, ${proc.client.getProtocolEra()} (${proc.client.getNegotiatedProtocolVersion()}), ${restarted ? 'restarted from the files on disk' : 'the process that was already running'}`
      stderr = proc.log.tail() || null
    })
  } catch (err) {
    findings.push({ level: 'problem', where: 'start', message: host.blocker(e, { fresh: true })?.reason ?? mask((err as Error).message) })
  }
  return report(stderr)
}
