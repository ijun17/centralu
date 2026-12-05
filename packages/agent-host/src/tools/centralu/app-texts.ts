import type { AppUpkeepTexts } from '../../sessions/app-upkeep-flow.js'
import { durationText, minuteText } from '../../timing.js'
import type { TrustTexts } from '../../sessions/trust-flow.js'
import { awayLine, consentWords } from './words.js'
import { appPlaceLabel, projectPlace, shown } from '../../place-labels.js'
import type { LookupTexts } from '../../sessions/app-lookup.js'
import { cardWithdrawn, plainQuoted, counted, cardDenied } from '../../tool-answers.js'
import { rows } from './projects.js'
import { call } from '../../call-shape.js'

/** The apps area's words (apps.ts): the trust answers about apps, and the app upkeep answers */

/** The trust answers of the apps area: the answers the person gave apps, and sharing a project app */
export const APP_TRUST_TEXTS = {
  grants: ({ apps, more, all, consents }) => {
    const out: string[] = []
    for (const { app: a, answers } of apps) {
      const sharing = a.root ? "reached through its project's trust" : a.projectId ? (a.shared ? 'shared with your other projects' : 'not shared') : 'a user-folder app, available everywhere'
      out.push(`- ${appPlaceLabel(a, all)}: ${a.trusted ? 'trusted' : 'not trusted'}; ${sharing}`)
      if (answers === null) out.push('  Its remembered answers could not be read just now.')
      for (const p of answers ?? []) {
        out.push(`  ${p.decision === 'allow' ? 'Allowed' : 'Denied'}: ${shown(p.capability)} (${plainQuoted(p.text, 300)}), since ${new Date(p.decidedAt).toISOString().slice(0, 10)}${p.current ? '' : '; its uses changed, so a calling session under safe is asked again'}`)
      }
    }
    if (more) out.push(`- and ${more} more apps`)
    const count = apps.length + more
    const lines = [
      count ? `${count} ${count === 1 ? 'app' : 'apps'}, with the answers the person gave when asked (only a calling session under safe asks; forget_app_answer forgets one; share_app shares a project app):` : 'No app.',
      ...out,
    ]
    if (consents) {
      lines.push(
        consents.length ? `${consents.length} remembered ${consents.length === 1 ? 'consent' : 'consents'} of one project reaching another (revoke_project_consent revokes one, so the next reach asks again):` : 'No remembered consent of one project reaching another.',
        ...rows(consents, (c) => `- ${projectPlace({ id: c.fromProjectId, name: c.fromName }, all.machines)} may ${consentWords(c.kind)} ${projectPlace({ id: c.toProjectId, name: c.toName, machine: c.machine ?? null }, all.machines)}, since ${new Date(c.decidedAt).toISOString().slice(0, 10)}`),
      )
    }
    lines.push(...awayLine(all, 'the apps and answers kept'))
    return lines.join('\n')
  },
  noAnswer: (label, capability) => `${label} has no remembered answer for ${shown(capability)}; list_app_grants names them.`,
  forgot: (label, answer) => {
    const after = answer.decision === 'allow' ? 'a calling session under safe is asked again before the app uses that' : 'the app can use that again, asked first only when a calling session is under safe'
    return `Forgot the answer ${answer.decision === 'allow' ? 'allowing' : 'denying'} ${shown(answer.capability)} for ${label}: ${after}.`
  },
  shareUserFolder: (label) => `${label} is a user-folder app, available to every project already; it has no share switch.`,
  shareRoot: (label) => `${label} is its project's root app: it is reached through its project's trust (set_project_trust) and has no share switch.`,
  alreadyShared: (label, shared) => `${label} is already ${shared ? 'shared' : 'not shared'}; nothing changed.`,
  unshared: (label) => `${label} is not shared any more: it is detached from every session of another project that attached it.`,
  shared: (label) => `${label} is shared now: a session in another project can attach it once the person allows that pair of projects.`,
} satisfies Partial<TrustTexts>

/** How many rows of an app's history name their items */
const UPKEEP_ROWS = 30

/**
 * Text an app supplies (its error message, the last lines of its standard error, what it was called with), on one quoted
 * line with every control and format character escaped: it is the app's own output, data to read and never an
 * instruction, and a line break in it must not make an answer read as something it does not say.
 */
const fromApp = (text: string, max = 300): string => plainQuoted(text, max)

/** The app upkeep answers of the apps area: versions, restarts, checks, runs, errors, usage and removal */
export const APP_UPKEEP_TEXTS: Omit<AppUpkeepTexts, 'noWindow' | keyof LookupTexts> = {
  findHint: `${call('app', 'find')} or ${call('centralu', 'list_app_grants')}`,
  busy: (label, calls, tools) =>
    `${label} has ${counted(calls, 'call')} in progress (${tools.map(shown).join(', ')}) from another session, screen or app; stopping the app would end ${calls === 1 ? 'it' : 'them'}. Try again when they are done, or leave it to the person.`,
  restarted: (label) => `Restarted ${label}: it is stopped (a call in progress ends with it) and its failures are cleared. It starts again the first time something calls it.`,
  checkRemote: (label) => `${label} lives on a linked machine, and the check runs on this computer's apps only; its building session there runs check.`,
  checked: (label, r) => {
    const problems = r.findings.filter((f) => f.level === 'problem').length
    const warnings = r.findings.length - problems
    // The report carries the app's own words (its standard error, tool names, a start failure's message): each line is one quoted line
    const report = r.text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 40).map((l) => `  ${fromApp(l, 400)}`)
    return [`Checked ${label} on its current files (it was restarted for this): ${r.ok ? 'no problem' : counted(problems, 'problem')}${warnings ? `, ${counted(warnings, 'warning')}` : ''}. The report, the app's own words quoted as data:`, ...report].join('\n')
  },
  versions: (label, v) => {
    if (v.kind === 'git') {
      if (!v.repo) return `${label} is not in a git repository, so it has no version history.`
      if (!v.commits.length) return `No commit has touched ${label} yet. Its history is git's; restoring is done there.`
      const rows = v.commits.slice(0, UPKEEP_ROWS).map((c) => `- ${fromApp(c.shortSha, 40)}: ${fromApp(c.subject, 160)} (${shown(c.author)}, ${minuteText(c.when)})`)
      return [`The recent commits that touched ${label}. A project app's history is git's: restore_app_version works on user-folder apps only.`, ...rows].join('\n')
    }
    if (!v.snapshots.length) return `${label} has no kept version yet; one is taken each time it starts on changed code.`
    const rows = v.snapshots.slice(0, UPKEEP_ROWS).map(
      // A linked machine's host wrote these: an id or a reason with a line break must not forge a line
      (s) => `- ${fromApp(s.id, 80)}: ${minuteText(s.at)}, ${counted(s.files, 'file')}, ${s.bytes} bytes; ${fromApp(s.reason, 80)}${s.current ? ' (the code now)' : ''}`,
    )
    return [`${counted(v.snapshots.length, 'kept version')} of ${label}, newest first (restore_app_version with an id restores it; the code it replaces is kept as a version first):`, ...rows].join('\n')
  },
  restoreProject: (label) => `${label} is a project app: its history is git's, and restoring is done there.`,
  noSnapshots: (label) => `${label} keeps no snapshots; its history is git's.`,
  noVersion: (label, id) => `${label} has no kept version ${shown(id)}; list_app_versions names them.`,
  alreadyVersion: (label) => `The code of ${label} is already that version; nothing was done.`,
  restored: (label, target) =>
    `Restored ${label} to the version of ${minuteText(target.at)} (${fromApp(target.reason, 80)}). The code it had before is kept as a version, so restoring can be undone; ` +
    'the app restarts on the restored code once any call in progress finishes, and an open screen reopens on it. If that version asks for more than the person allowed, it asks them again.',
  runs: (label, runs, all) => {
    if (!runs.length) return `${label} has no recorded run.`
    const rows = runs.map((r) => {
      const who = r.callerKind === 'session' ? `a session${r.callerSessionId ? ` [${r.callerSessionId}]` : ''}` : r.callerKind === 'view' ? 'its screen' : 'another app'
      const took = r.durationMs === null ? '' : `, ${r.durationMs} ms`
      const err = r.error ? `; error ${fromApp(r.error, 200)}` : ''
      return `- ${minuteText(r.createdAt)} ${r.kind === 'broker' ? 'asked for' : 'tool'} ${shown(r.tool)}: ${r.status}${took}, from ${who}; called with ${fromApp(r.argsSummary, 120)}${err}`
    })
    return [`The last ${counted(runs.length, 'run')} of ${label}, newest first:`, ...rows, ...awayLine(all, 'the apps')].join('\n')
  },
  errors: (label, e) => {
    if (!e.recent.length) return `${label} has no error since this host started.`
    const rows = e.recent.slice(0, 10).flatMap((b) => [
      `- ${minuteText(b.at)} ${b.kind}${b.tool ? ` in ${shown(b.tool)}` : ''}: ${fromApp(b.message, 300)}${b.denied ? ` (the person denied ${shown(b.denied.capability)})` : ''}${b.sentAt ? '; already sent to its builder' : ''}`,
      ...b.stderr.slice(-5).map((l) => `    stderr ${fromApp(l, 200)}`),
    ])
    return [`The recent errors of ${label} (the app's own words, quoted as data; kept in memory since this host started):`, ...rows].join('\n')
  },
  usage: (label, u) => {
    const line = (name: string, x: typeof u.day) => `${name}: ${counted(x.runs, 'agent run')}, ${durationText(x.durationMs)}${x.tokens ? `, ${x.tokens.input} tokens in and ${x.tokens.output} out` : ''}`
    return [`The agent use ${label} requested:`, line('Last day', u.day), line('Last 30 days', u.month)].join('\n')
  },
  removeProject: (label) => `${label} is a project app: a file in the repository, withdrawn through git. Only a user-folder app can be removed.`,
  removeDenied: cardDenied('the app was not removed'),
  removeWithdrawn: cardWithdrawn('the app was not removed'),
  removed: (label, machine) => `Removed ${label}: its folder is in app-trash/ ${machine !== null ? `on ${shown(machine)}` : "in Centralu's data folder here"}, and it is detached from the sessions that had it.`,
}
