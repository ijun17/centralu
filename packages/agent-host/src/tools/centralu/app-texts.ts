import type { AppUpkeepTexts, LookupTexts } from '../../apps/port.js'
import { durationText, minuteText } from '../../timing.js'
import type { TrustTexts } from '../../projects/port.js'
import { awayLine } from './words.js'
import { appPlaceLabel, shown } from '../../kernel/place-labels.js'
import { cardWithdrawn, plainQuoted, counted, cardDenied } from '../../kernel/tool-answers.js'
import { call } from '../../kernel/call-shape.js'

export const APP_TRUST_TEXTS = {
  grants: ({ apps, more, all }) => {
    const out: string[] = []
    for (const a of apps) {
      const reach = a.root ? "reached through its project's trust" : a.projectId ? null : 'a user-folder add-on, available everywhere'
      out.push(`- ${appPlaceLabel(a, all)}: ${a.trusted ? 'trusted' : 'not trusted'}${reach ? `; ${reach}` : ''}`)
    }
    if (more) out.push(`- and ${more} more add-ons`)
    const count = apps.length + more
    const lines = [
      count ? `${count} ${count === 1 ? 'Centralu add-on' : 'Centralu add-ons'}:` : 'No add-on.',
      ...out,
    ]
    lines.push(...awayLine(all, 'the add-ons'))
    return lines.join('\n')
  },
} satisfies Partial<TrustTexts>

const UPKEEP_ROWS = 30

const fromApp = (text: string, max = 300): string => plainQuoted(text, max)

export const APP_UPKEEP_TEXTS: Omit<AppUpkeepTexts, 'noWindow' | keyof LookupTexts> = {
  findHint: `${call('addon', 'find')} or ${call('centralu', 'list_app_grants')}`,
  busy: (label, calls, tools) =>
    `${label} has ${counted(calls, 'call')} in progress (${tools.map(shown).join(', ')}) from another session, screen or add-on; stopping it would end ${calls === 1 ? 'it' : 'them'}. Try again when they are done, or leave it to the person.`,
  restarted: (label) => `Restarted ${label}: it is stopped (a call in progress ends with it) and its failures are cleared. It starts again the first time something calls it.`,
  checkRemote: (label) => `${label} lives on a linked machine, and the check runs on this computer's add-ons only.`,
  checked: (label, r) => {
    const problems = r.findings.filter((f) => f.level === 'problem').length
    const warnings = r.findings.length - problems
    const report = r.text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 40).map((l) => `  ${fromApp(l, 400)}`)
    return [`Checked ${label} on its current files (it was restarted for this): ${r.ok ? 'no problem' : counted(problems, 'problem')}${warnings ? `, ${counted(warnings, 'warning')}` : ''}. The report, the add-on's own words quoted as data:`, ...report].join('\n')
  },
  versions: (label, v) => {
    if (v.kind === 'git') {
      if (!v.repo) return `${label} is not in a git repository, so it has no version history.`
      if (!v.commits.length) return `No commit has touched ${label} yet. Its history is git's; restoring is done there.`
      const rows = v.commits.slice(0, UPKEEP_ROWS).map((c) => `- ${fromApp(c.shortSha, 40)}: ${fromApp(c.subject, 160)} (${shown(c.author)}, ${minuteText(c.when)})`)
      return [`The recent commits that touched ${label}. A project add-on's history is git's: restore_app_version works on user-folder add-ons only.`, ...rows].join('\n')
    }
    if (!v.snapshots.length) return `${label} has no kept version yet; one is taken each time it starts on changed code.`
    const rows = v.snapshots.slice(0, UPKEEP_ROWS).map(
      (s) => `- ${fromApp(s.id, 80)}: ${minuteText(s.at)}, ${counted(s.files, 'file')}, ${s.bytes} bytes; ${fromApp(s.reason, 80)}${s.current ? ' (the code now)' : ''}`,
    )
    return [`${counted(v.snapshots.length, 'kept version')} of ${label}, newest first (restore_app_version with an id restores it; the code it replaces is kept as a version first):`, ...rows].join('\n')
  },
  restoreProject: (label) => `${label} is a project add-on: its history is git's, and restoring is done there.`,
  noSnapshots: (label) => `${label} keeps no snapshots; its history is git's.`,
  noVersion: (label, id) => `${label} has no kept version ${shown(id)}; list_app_versions names them.`,
  alreadyVersion: (label) => `The code of ${label} is already that version; nothing was done.`,
  restored: (label, target) =>
    `Restored ${label} to the version of ${minuteText(target.at)} (${fromApp(target.reason, 80)}). The code it had before is kept as a version, so restoring can be undone; ` +
    'the add-on restarts on the restored code once any call in progress finishes, and an open screen reopens on it. If that version asks for more than the person allowed, it asks them again.',
  runs: (label, runs, all) => {
    if (!runs.length) return `${label} has no recorded run.`
    const rows = runs.map((r) => {
      const who = r.callerKind === 'session' ? `a session${r.callerSessionId ? ` [${r.callerSessionId}]` : ''}` : r.callerKind === 'view' ? 'its screen' : 'another add-on'
      const took = r.durationMs === null ? '' : `, ${r.durationMs} ms`
      const err = r.error ? `; error ${fromApp(r.error, 200)}` : ''
      return `- ${minuteText(r.createdAt)} ${r.kind === 'broker' ? 'asked for' : 'tool'} ${shown(r.tool)}: ${r.status}${took}, from ${who}; called with ${fromApp(r.argsSummary, 120)}${err}`
    })
    return [`The last ${counted(runs.length, 'run')} of ${label}, newest first:`, ...rows, ...awayLine(all, 'the add-ons')].join('\n')
  },
  errors: (label, e) => {
    if (!e.recent.length) return `${label} has no error since this host started.`
    const rows = e.recent.slice(0, 10).flatMap((b) => [
      `- ${minuteText(b.at)} ${b.kind}${b.tool ? ` in ${shown(b.tool)}` : ''}: ${fromApp(b.message, 300)}`,
      ...b.stderr.slice(-5).map((l) => `    stderr ${fromApp(l, 200)}`),
    ])
    return [`The recent errors of ${label} (the add-on's own words, quoted as data; kept in memory since this host started):`, ...rows].join('\n')
  },
  usage: (label, u) => {
    const line = (name: string, x: typeof u.day) => `${name}: ${counted(x.runs, 'agent run')}, ${durationText(x.durationMs)}${x.tokens ? `, ${x.tokens.input} tokens in and ${x.tokens.output} out` : ''}`
    return [`The agent use ${label} requested:`, line('Last day', u.day), line('Last 30 days', u.month)].join('\n')
  },
  removeProject: (label) => `${label} is a project add-on: a file in the repository, withdrawn through git. Only a user-folder add-on can be removed.`,
  removeDenied: cardDenied('the add-on was not removed'),
  removeWithdrawn: cardWithdrawn('the add-on was not removed'),
  removed: (label, machine) => `Removed ${label}: its folder is in app-trash/ ${machine !== null ? `on ${shown(machine)}` : "in Centralu's data folder here"}, and it is detached from the sessions that had it.`,
}
