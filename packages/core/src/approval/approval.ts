import { NO_PATH, alwaysAllowKey, matchesAllowRule, type ApprovalDetail, type ApprovalScope, displayName } from '@cc/protocol/client'

export type ApprovalRule = {
  scope: ApprovalScope
  projectId?: string
  sessionId?: string
  matcher: string
}

export function matchesRule(command: string, matcher: string): boolean {
  return matchesAllowRule(alwaysAllowKey({ kind: 'command', command, cwd: '' }), matcher)
}

export function findMatchingRule(
  detail: ApprovalDetail,
  rules: readonly ApprovalRule[],
  ctx: { sessionId: string; projectId: string },
): ApprovalRule | null {
  if (detail.kind !== 'command') return null
  return (
    rules.find((r) => {
      if (r.scope === 'session' && r.sessionId !== ctx.sessionId) return false
      if (r.scope === 'project' && r.projectId !== ctx.projectId) return false
      return matchesRule(detail.command, r.matcher)
    }) ?? null
  )
}

export function suggestMatcher(command: string): string {
  return alwaysAllowKey({ kind: 'command', command, cwd: '' })
}

export function projectAccessQuestion(d: Extract<ApprovalDetail, { kind: 'project_access' }>): string {
  const named = d.to.machine ? `${quoted(d.to.name)} on ${quoted(d.to.machine)}` : quoted(d.to.name)
  const to = d.to.trusted === false ? `${named} (not trusted)` : named
  return `Let ${quoted(d.from.name)} use ${d.app ? `the mini app ${quoted(d.app.name)} from ` : 'mini apps from '}${to}?`
}

function quoted(name: string): string {
  return JSON.stringify(cardName(name))
}

export function cardName(name: string): string {
  return displayName(name, 120) || '(no name)'
}

export function projectAccessNotes(d: Extract<ApprovalDetail, { kind: 'project_access' }>): { remembered: string; untrusted: string | null } {
  return {
    remembered: d.to.machine
      ? 'Nothing is remembered for a project on another machine: it asks each time.'
      : `Always is remembered for ${cardName(d.from.name)} → ${cardName(d.to.name)}; revoke it in Settings.`,
    untrusted:
      d.to.trusted === false
        ? `You have not trusted ${cardName(d.to.name)}. The session there reads none of its settings or instruction files and runs none of its mini apps, but it works on that project's files under your own permission settings.`
        : null,
  }
}

export function agentStartNote(d: Extract<ApprovalDetail, { kind: 'agent_start' }>): string {
  return `It opens on ${d.machine ? cardName(d.machine) : 'another machine'}, in that machine's checkout of this repository, with that machine's own logins and its own approvals and Stop there; its answer comes back here. Nothing is remembered for another machine: it asks each time.`
}

export function projectCardText(d: Extract<ApprovalDetail, { kind: 'project_create' | 'project_add' }>): { name: string; machine: string | null; branch: string | null; note: string } {
  const machine = d.machine ? cardName(d.machine) : null
  const source = d.kind === 'project_create' ? d.source : undefined
  return {
    name: cardName(d.name),
    machine,
    branch: source?.branch ? cardName(source.branch) : null,
    note: source
      ? `It is cloned with ${machine ? `${machine}'s` : "this machine's"} own git and saved sign-ins, without its submodules, and added to the sidebar. Nothing is made unless you choose Create.`
      : 'An empty folder is made there and added to the sidebar. Nothing is made unless you choose Create.',
  }
}

export function agentStartQuestion(d: Extract<ApprovalDetail, { kind: 'agent_start' }>): string {
  const place = d.project.id ? quoted(d.project.name) : d.project.name
  const on = d.machine ? `${place} on ${quoted(d.machine)}` : place
  const where = d.worktree ? `${on}, in a new worktree on ${quoted(d.worktree.branch)},` : `${on},`
  const model = d.model ? ` (${d.model}${d.difficulty ? `, your choice for ${d.difficulty} work` : ''})` : ''
  const named = d.name ? ` as ${quoted(d.name)}` : ''
  const withheld =
    d.autoWithheld === 'machine_off'
      ? ` (not auto: ${quoted(d.machine ?? '')} does not allow auto from a linked computer)`
      : ''
  return `Start ${d.tool}${model}${named} in ${where} with ${d.preset} permissions${withheld}, to ${d.text}?`
}

export function centraluUpdateQuestion(d: Extract<ApprovalDetail, { kind: 'centralu_update' }>): string {
  return `Allow this session to ${d.action === 'check' ? 'check for' : 'install'} a Centralu update?`
}

export function projectCreateQuestion(d: Extract<ApprovalDetail, { kind: 'project_create' }>): string {
  const { name, machine, branch } = projectCardText(d)
  const where = machine ? `${d.path} on ${machine}` : d.path
  if (d.source) return `Clone ${d.source.git}${branch ? ` (${branch})` : ''} into ${where} and add it as the project ${name}?`
  return `Make the empty folder ${where} and add it as the project ${name}?`
}

export function approvalNotes(d: ApprovalDetail): string[] {
  if (d.kind === 'command') {
    return [
      ...(d.stdin ? ['Input to a terminal that is already running'] : []),
      ...(d.network ? [`Network access to ${d.network.host}${d.network.protocol ? ` (${d.network.protocol})` : ''}`] : []),
      ...(d.unsandboxed ? ['Runs outside the sandbox'] : []),
      ...(d.reason ? [`Reason: ${d.reason}`] : []),
    ]
  }
  if (d.kind === 'file_edit') {
    if (d.change === 'delete') return ['Deletes the file']
    if (d.change === 'move') return [`Moves the file to ${d.movePath ?? 'another path'}`]
    if (d.change === 'add') return ['Creates the file']
  }
  return []
}

export function answersInPlace(detail: ApprovalDetail, otherPending = 0): boolean {
  if (otherPending > 0) return false
  if (detail.kind === 'command') {
    const c = detail.command.trim()
    return c !== '' && !c.includes('\n') && !detail.stdin && !detail.network && !detail.unsandboxed
  }
  if (detail.kind === 'file_edit') {
    const named = detail.path.trim() !== '' && detail.path !== NO_PATH
    return !detail.multi && named && (detail.change === undefined || detail.change === 'update' || detail.change === 'add')
  }
  return false
}
