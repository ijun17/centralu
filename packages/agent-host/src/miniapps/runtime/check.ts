import type { ReadResourceResult, Tool } from '@modelcontextprotocol/client'
import type { MiniappManifest } from '../rules/manifest.js'
import { toolNameError } from '../rules/manifest.js'
import { resourceUriOf, visibilityOf } from '../rules/visibility.js'
import { askUnless, askWhen, ASK_UNLESS_META_KEY, ASK_WHEN_META_KEY, declaredRisk, RISK_META_KEY } from '../rules/tool-risk.js'
import { isViewMimeType, viewHtmlOf, VIEW_MIME_TYPE } from '../views/view-document.js'

const BRIDGE_TAG = 'centralu:mcp-app.js'

type CheckLevel = 'problem' | 'warning'
export type CheckFinding = { level: CheckLevel; where: string; message: string }

export type CheckedTool = { name: string; visibility: string[]; readOnly: boolean | null; screen: string | null }

export type MiniappCheckReport = {
  ok: boolean
  findings: CheckFinding[]
  tools: CheckedTool[]
  screens: { uri: string; chars: number }[]
  restarted: boolean
  notes: string[]
  text: string
}

const problem = (where: string, message: string): CheckFinding => ({ level: 'problem', where, message })
const warning = (where: string, message: string): CheckFinding => ({ level: 'warning', where, message })

export function checkTools(manifest: MiniappManifest, tools: readonly Tool[]): { findings: CheckFinding[]; tools: CheckedTool[]; screens: string[] } {
  const findings: CheckFinding[] = []
  const summaries: CheckedTool[] = []
  const screens = new Set<string>()
  if (tools.length === 0) findings.push(warning('tool list', 'the mini app lists no tools — neither agents nor its screen have anything to call'))

  for (const t of tools) {
    const where = `tool ${t.name}`
    const nameError = toolNameError(t.name)
    if (nameError) findings.push(problem(where, `${nameError} — Centralu drops this tool, so nobody can call it`))
    const vis = visibilityOf(t)
    if (!vis.ok) findings.push(problem(where, `${vis.error} — Centralu drops this tool`))
    else if (vis.visibility.length === 0) findings.push(warning(where, '_meta.ui.visibility is an empty list, so neither agents nor the screen can call it'))

    const ann = t.annotations
    const readOnly = typeof ann?.readOnlyHint === 'boolean' ? ann.readOnlyHint : null
    if (readOnly === null) {
      findings.push(
        problem(
          where,
          'annotations.readOnlyHint is missing — write `readOnlyHint: true` if the tool only reads, `readOnlyHint: false` if it changes anything. ' +
            "Without it the tool counts as one that changes things: a session asks before every call, Codex's auto preset does not call it, " +
            "and every call makes all of this mini app's open screens read again",
        ),
      )
    } else if (readOnly && ann?.destructiveHint === true) {
      findings.push(warning(where, 'readOnlyHint: true together with destructiveHint: true — one of them is wrong'))
    }
    const declared = t._meta?.[RISK_META_KEY]
    if (declared !== undefined && !declaredRisk(t)) {
      findings.push(
        warning(
          where,
          declared === 'local' || declared === 'routine'
            ? readOnly === true
              ? `_meta["${RISK_META_KEY}"] on a read-only tool does nothing — it never asks`
              : `_meta["${RISK_META_KEY}"]: "local" counts only next to annotations.destructiveHint: false — the host ignores it, and the tool still asks`
            : `_meta["${RISK_META_KEY}"] is ${JSON.stringify(declared)} — the host knows "local" and "routine" only, and ignores this`,
        ),
      )
    }
    for (const [key, read] of [[ASK_WHEN_META_KEY, askWhen], [ASK_UNLESS_META_KEY, askUnless]] as const) {
      if (t._meta?.[key] === undefined) continue
      if (declaredRisk(t) !== 'routine')
        findings.push(warning(where, `_meta["${key}"] does nothing here — only a tool that declares "${RISK_META_KEY}": "routine" reads it, and any other write asks`))
      else if (!read(t))
        findings.push(
          warning(where, `_meta["${key}"] must be an object of argument names and plain values (true, false, a string, a number or "*"), such as { "push": true }; the host cannot read it, so the tool always asks`),
        )
    }
    if (!t.description?.trim()) findings.push(warning(where, 'no description — agents pick a tool by reading its description'))

    const ui = resourceUriOf(t)
    if (ui.error) findings.push(problem(where, `${ui.error} — it will not open as a screen`))
    if (ui.uri) screens.add(ui.uri)
    summaries.push({ name: t.name, visibility: vis.ok ? vis.visibility : [], readOnly, screen: ui.uri })
  }

  if (manifest.home) {
    const where = `home (${manifest.home})`
    const home = tools.find((t) => t.name === manifest.home)
    if (!home) {
      findings.push(problem(where, 'the tool the manifest names as home is not in the tool list — the mini app cannot be opened from the sidebar'))
    } else {
      if (resourceUriOf(home).uri === null) {
        findings.push(problem(where, 'the home tool has no screen — add `_meta: { ui: { resourceUri: "ui://…" } }` and register that resource with `centralu.uiResource`'))
      }
      const vis = visibilityOf(home)
      if (vis.ok && !vis.visibility.includes('app')) {
        findings.push(problem(where, `the home tool is not open to the screen (visibility: ${JSON.stringify(vis.visibility)}) — when the mini app opens, Centralu calls home from the screen's side`))
      }
    }
  }
  return { findings, tools: summaries, screens: [...screens] }
}

export function checkScreen(uri: string, read: ReadResourceResult | Error): { findings: CheckFinding[]; chars: number } {
  const where = `screen ${uri}`
  if (read instanceof Error) return { findings: [problem(where, `could not be read: ${read.message.split('\n')[0]}`)], chars: 0 }
  const content = read.contents.find((c) => c.uri === uri) ?? read.contents[0]
  if (!content) return { findings: [problem(where, 'it was read but came back empty (no contents)')], chars: 0 }
  const findings: CheckFinding[] = []
  if (!isViewMimeType(content.mimeType)) {
    findings.push(problem(where, `its mimeType is ${JSON.stringify(content.mimeType ?? null)} — a screen must be "${VIEW_MIME_TYPE}" (centralu.uiResource sets it)`))
  }
  const text = viewHtmlOf(content)
  if (text === null) return { findings: [...findings, problem(where, 'it has neither text nor a blob, so it cannot be shown')], chars: 0 }
  if (!('text' in content) || typeof content.text !== 'string') {
    findings.push(warning(where, "the HTML came as a blob, not as text — Centralu's template sends text"))
  }
  if (!text.trim()) findings.push(problem(where, 'the HTML is empty'))
  if (text.includes(BRIDGE_TAG)) {
    findings.push(problem(where, `<script src="${BRIDGE_TAG}"> is still in the page — this screen has no bridge, so it cannot call tools. Register it with centralu.uiResource`))
  }
  return { findings, chars: text.length }
}

export function formatReport(
  label: string,
  r: Omit<MiniappCheckReport, 'text' | 'ok' | 'notes' | 'restarted'>,
  context: { process: string | null; notes: string[]; stderr: string | null; restarted: boolean },
): MiniappCheckReport {
  const problems = r.findings.filter((f) => f.level === 'problem')
  const warnings = r.findings.filter((f) => f.level === 'warning')
  const ok = problems.length === 0
  const lines: string[] = []
  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`
  lines.push(
    ok
      ? `check ${label}: passed${warnings.length ? ` (${count(warnings.length, 'warning')})` : ''}`
      : `check ${label}: ${count(problems.length, 'problem')}${warnings.length ? `, ${count(warnings.length, 'warning')}` : ''} — fix them, then call check again`,
  )
  for (const f of [...problems, ...warnings]) lines.push(`- ${f.level} [${f.where}] ${f.message}`)
  for (const n of context.notes) lines.push(`- note: ${n}`)
  if (r.tools.length) {
    lines.push('Tools:')
    for (const t of r.tools) {
      const kind = t.readOnly === true ? 'reads' : t.readOnly === false ? 'changes' : 'no readOnlyHint'
      const who = t.visibility.join('+') || 'nobody'
      lines.push(`  ${t.name} — ${kind}, ${who}${t.screen ? `, screen ${t.screen}` : ''}`)
    }
  }
  for (const s of r.screens) lines.push(`Screen ${s.uri}: ${count(s.chars, 'character')}`)
  if (context.process) lines.push(`Process: ${context.process}`)
  if (!ok && context.stderr) lines.push(`The mini app's stderr (last lines):\n${context.stderr}`)
  return { ok, ...r, restarted: context.restarted, notes: context.notes, text: lines.join('\n') }
}
