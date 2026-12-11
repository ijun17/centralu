import type { AppToolSpec } from '../adapters/contract.js'
import type { AttachTexts, AppCallTexts, AppCheckTexts } from '../apps/port.js'
import { call, FILL } from '../kernel/call-shape.js'
import { durationText } from '../timing.js'
import { projectChoice } from './project-texts.js'

/* What an app call, an attach and app check tell an agent, worded from the facts the sessions module passes, and the run_status tool */

/** The words of the host's `run_status` tool, which apps adds to every app's list under its name (apps/session-apps.ts `withRunStatus`) */
export const RUN_STATUS_SPEC: Omit<AppToolSpec, 'name'> = {
  title: 'Run status',
  description:
    'If a call to this app took long and you got "still running" with a run id (run_…) first, pass that id here to see its state now and its result once it has finished. Check with this instead of calling the tool again.',
  inputSchema: {
    type: 'object',
    properties: { run_id: { type: 'string', description: 'The run id you got first (it starts with run_)' } },
    required: ['run_id'],
  },
  annotations: { title: 'Run status', readOnlyHint: true, openWorldHint: false },
}

export const APP_CALL_TEXTS: AppCallTexts = {
  appNotHere: (app) => `This session has no app named ${app}.`,
  appNoTool: (app, tool, tools) => `${app} has no tool ${JSON.stringify(tool)}. Nothing ran. Its tools: ${tools.join(', ') || '(none listed yet)'}.`,
  appWrongArgs: (tool, issues, schema) => `Wrong arguments for ${tool}: ${issues}. Nothing ran. Its arguments: ${JSON.stringify(schema)}`,
  appCallDenied: 'The person denied this call. Nothing ran.',
  appCardLate: (seconds) =>
    `The person did not answer the card for this call within ${seconds} s, so it was withdrawn and nothing ran. Tell them what you want to do, and call again once they agree.`,
  appCardWithdrawn: 'The card for this call was withdrawn. Nothing ran.',
  appLinkedCannotAsk: "That computer's Centralu cannot ask about it; update it. Nothing ran.",
  runRunning: (runId, seconds) => `Run ${runId} is still running${seconds === undefined ? '' : ` (${seconds} s so far)`}. Check again a little later.`,
  runFinished: (runId, status, durationMs) => `Run ${runId} has finished (${status}${durationMs === undefined ? '' : `, ${durationText(durationMs)}`}). Its result:`,
  runLogged: (runId, status, error) => `Run ${runId}: ${status}${error ? ` — ${error}` : ''}${status === 'running' ? '' : ' (its result is no longer kept)'}`,
  appCallEnded: (status, error) => `The app call ${status === 'cancelled' ? 'was cancelled' : status === 'rejected' ? 'was refused' : 'failed'} — ${error ?? 'no reason was given'}`,
}

export const ATTACH_TEXTS: AttachTexts = {
  cannotAttach: 'This session cannot attach apps.',
  attachNeedsProject: 'Only a session in a project can attach apps from other projects.',
  appAmbiguous: (id, refs) => `More than one app is called ${JSON.stringify(id)}: ${refs.join(', ')}. Name it as project/app.`,
  appProjectAmbiguous: (project, choices) => `More than one machine has a project named ${JSON.stringify(project)}: ${choices.map(projectChoice).join('; ')}. Name it as machine/project/app.`,
}

export const APP_CHECK_TEXTS: AppCheckTexts = {
  noAppToCheck: 'no app is in your folder.',
  severalToCheck: (appIds) => `${appIds.length} apps are in your folder (${appIds.map((id) => JSON.stringify(id)).join(', ')}). Name the one to check: ${call('app', 'check', { app: appIds[0] ?? FILL })}.`,
  notEditable: (given) => `${JSON.stringify(given)} is not in your folder. You can check only apps you can edit.`,
}
