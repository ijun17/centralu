# How each method reaches a linked machine

Generated from the RPC declarations (`packages/agent-host/src/rpc/`) by `pnpm docs:routes`; do not edit by hand.
The router that reads it is in [plans/remote-hub.md](../plans/remote-hub.md) §5; "answer rewritten" turns a machine's ids into the hub's terms.

## hub

Goes to the hub's own host, whatever the parameters say.

- `agents.assistantSkills`
- `agents.cancelSignIn`
- `agents.deleteAssistantSkill`
- `agents.mcpProposals`
- `agents.resolveMcpProposal`
- `agents.resolveSkillProposal`
- `agents.signIn`
- `agents.skillProposals`
- `apps.holdViews`
- `apps.viewFrame`
- `assistant.configure`
- `assistant.get`
- `assistant.peek`
- `assistant.reset`
- `grid.get`
- `grid.set`
- `host.activity`
- `host.appCall`
- `host.appCancel`
- `host.appNotice`
- `host.approveAppCall`
- `host.apps`
- `host.credentials`
- `host.devTabCode`
- `host.devTabs`
- `host.handover`
- `host.hubAuto`
- `host.hubOffer`
- `host.mail`
- `host.mailMove`
- `host.mailRows`
- `host.readSession`
- `host.recall`
- `host.revokeDevTab`
- `host.sessions`
- `host.setHubAuto`
- `host.stop`
- `host.systemEnding`
- `host.trustDevTab`
- `machines.acceptVersions`
- `machines.activity`
- `machines.add`
- `machines.autostart`
- `machines.cancelUpdate`
- `machines.disconnect`
- `machines.hubAuto`
- `machines.install`
- `machines.list`
- `machines.probe`
- `machines.reconnect`
- `machines.remove`
- `machines.revokeCredential`
- `machines.rollback`
- `machines.setAutoReconnect`
- `machines.sshHosts`
- `machines.uninstall`
- `machines.update`
- `mail.answer`
- `mail.done`
- `mail.inbox`
- `prefs.get`
- `prefs.set`
- `reports.folder`
- `reports.frame`
- `reports.list`
- `reports.preview`
- `reports.savePreview`
- `requests.answer`
- `requests.list`
- `themes.import`
- `themes.list`
- `themes.remove`
- `themes.resolve`
- `themes.save`
- `ui.reportCrash`
- `ui.reportMemory`
- `updates.answerApply`
- `updates.apply`
- `updates.reportApply`
- `updates.setAuto`
- `updates.setAutoApply`
- `updates.status`
- `workspace.load`
- `workspace.save`

## internal

Goes to the hub's own agents' callbacks, never across a link.

- `assistant.tool`
- `assistant.tools`

## session

Goes to the machine named by the prefix of `sessionId`.

- `agents.answerQuestion`
- `agents.archiveIfAtRest`
- `agents.archiveLosses`
- `agents.autoCompact`
- `agents.clearBackgroundTasks`
- `agents.commands`
- `agents.deleteSession`
- `agents.exportHandoffRecord`
- `agents.handoff`: answer rewritten
- `agents.interrupt`
- `agents.respondApproval`
- `agents.restartSession`: answer rewritten
- `agents.resumeSession`: answer rewritten
- `agents.send`
- `agents.stopBackgroundTask`
- `agents.switchTool`: answer rewritten
- `agents.updateSettings`: answer rewritten
- `agents.worktreeStatus`
- `apps.inlineReopen`: answer rewritten
- `apps.inlineViews`: answer rewritten
- `apps.reach`: parameters rewritten
- `attachments.save`
- `messages.image`: answer rewritten
- `messages.load`: answer rewritten
- `messages.subagent`: answer rewritten
- `messages.subagentTrashed`
- `sessions.clearError`
- `sessions.markRead`
- `sessions.rename`
- `sessions.setStarred`
- `sessions.stopContinue`
- `subagents.trash`
- `trash.purge`
- `trash.purgeSubagentSteps`
- `trash.read`: answer rewritten
- `trash.restoreSubagentSteps`

## project

Goes to the machine named by the prefix of `projectId`; no project: the hub's.

- `agents.createSession`: parameters rewritten; answer rewritten
- `agents.listExternalSessions`: answer rewritten
- `apps.check`
- `apps.errors`: by `machine` when there is no project; answer rewritten
- `apps.forgetPermission`: by `machine` when there is no project
- `apps.openView`: by `machine` when there is no project; parameters rewritten; answer rewritten
- `apps.permissions`: by `machine` when there is no project
- `apps.recoverView`: by `machine` when there is no project; parameters rewritten; answer rewritten
- `apps.remove`: by `machine` when there is no project
- `apps.restart`: by `machine` when there is no project
- `apps.restoreVersion`: by `machine` when there is no project; answer rewritten
- `apps.runs`: by `machine` when there is no project; answer rewritten
- `apps.setOff`
- `apps.setSecret`: by `machine` when there is no project
- `apps.usage`: by `machine` when there is no project
- `apps.versions`: by `machine` when there is no project
- `commands.log`: answer rewritten
- `commands.resize`
- `commands.run`: answer rewritten
- `commands.state`: answer rewritten
- `commands.stop`
- `files.search`
- `fs.exists`: parameters rewritten
- `fs.importFile`
- `fs.listDir`
- `fs.move`
- `fs.readFile`: parameters rewritten
- `fs.watch`
- `git.branches`
- `git.cancel`
- `git.checkout`
- `git.commit`
- `git.commitDetail`
- `git.diff`
- `git.ignoredEntries`
- `git.log`
- `git.push`
- `git.stage`
- `git.status`
- `projects.delete`
- `projects.deleteOutlook`
- `projects.gitStatus`: answer rewritten
- `projects.origin`
- `projects.setCommands`
- `projects.setTrusted`
- `projects.setWorktreeSetup`
- `sessions.reorder`: parameters rewritten; answer rewritten
- `terminal.create`: answer rewritten
- `terminal.list`: answer rewritten
- `worktrees.setTrunk`

## terminal

Goes to the machine named by the prefix of `terminalId`.

- `terminal.close`
- `terminal.input`
- `terminal.resize`
- `terminal.restart`: answer rewritten

## machine

Goes to the machine the optional `machine` parameter names, the hub when absent.

- `agents.account`
- `agents.applyVersions`: answer rewritten
- `agents.cancelInstallTool`
- `agents.capabilities`
- `agents.detect`
- `agents.installTool`
- `agents.models`
- `agents.setAutoApplyVersions`
- `agents.setSleepPolicy`
- `agents.sleepPolicy`
- `agents.usage`: a tool on the hub's account reads its limits on the hub; answer rewritten
- `agents.versions`
- `places.make`: answer rewritten
- `processes.stop`
- `processes.strays`
- `projects.add`: answer rewritten
- `projects.create`: answer rewritten
- `projects.createPreview`
- `projects.inspect`: answer rewritten
- `trash.purgeRuns`
- `trash.readRun`: answer rewritten
- `usage.history`: answer rewritten

## merge

Goes to every reachable machine, combined by the router.

- `approvals.deleteRule`
- `approvals.rules`
- `apps.list`
- `messages.search`
- `projects.list`
- `projects.reorder`
- `sessions.list`
- `subagents.usage`
- `trash.empty`
- `trash.list`

## view

Goes to an app view's call, named by several ids: the machine any names; ids of two machines, or of a machine and the hub, are refused.

- `apps.closeView`: by `instanceId`
- `apps.invoke`: by `projectId`, `instanceId`
- `apps.readResource`: by `projectId`, `instanceId`
- `apps.viewDocument`: by `instanceId`; answer rewritten
- `apps.viewMessage`: by `sessionId`, `instanceId`

## noRemote

Goes to as `session` or `project`, and refused for a remote one: the answer is a path for this computer's OS.

- `fs.resolve`: by `projectId`
- `messages.resolveFile`: by `sessionId`; answered here for a remote one
- `reports.resolve`: by `sessionId`; answered here for a remote one

## chain

Goes to the machine named by the prefix of `id` when a mail id follows it; the hub's own otherwise.

- `mail.read`: answer rewritten
