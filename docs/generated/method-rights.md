# What the limited credential may call

Generated from the RPC declarations (`packages/agent-host/src/rpc/`) by `pnpm docs:rights`; do not edit by hand.
The rules behind the classes are in [security.md](../security.md) §3.1, §3.2 and §4.2 (#1405).
The token (a window, or a hub linked to this host) calls every method.

## everyday

With the limited credential: runs.

- `agents.account`
- `agents.applyVersions`
- `agents.assistantSkills`
- `agents.autoCompact`
- `agents.cancelInstallTool`
- `agents.cancelSignIn`
- `agents.capabilities`
- `agents.clearBackgroundTasks`
- `agents.commands`
- `agents.detect`
- `agents.interrupt`
- `agents.known`
- `agents.listExternalSessions`
- `agents.mcpProposals`
- `agents.models`
- `agents.restartSession`
- `agents.resumeSession`
- `agents.send`
- `agents.sent`
- `agents.setSleepPolicy`
- `agents.skillProposals`
- `agents.sleepPolicy`
- `agents.stopBackgroundTask`
- `agents.usage`
- `agents.versions`
- `agents.worktreeStatus`
- `assistant.get`
- `assistant.peek`
- `attachments.save`
- `commands.log`
- `commands.resize`
- `commands.run`
- `commands.state`
- `commands.stop`
- `files.search`
- `fs.exists`
- `fs.importFile`
- `fs.listDir`
- `fs.move`
- `fs.readFile`
- `fs.resolve`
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
- `grid.get`
- `host.activity`
- `host.handover`
- `host.stop`
- `machines.activity`
- `machines.cancelUpdate`
- `machines.disconnect`
- `machines.list`
- `machines.probe`
- `machines.reconnect`
- `machines.revokeCredential`
- `machines.setAutoReconnect`
- `machines.sshHosts`
- `messages.image`
- `messages.load`
- `messages.mailRow`
- `messages.resolveFile`
- `messages.search`
- `messages.subagent`
- `messages.subagentTrashed`
- `miniapps.check`
- `miniapps.errors`
- `miniapps.inlineViews`
- `miniapps.list`
- `miniapps.reach`
- `miniapps.restart`
- `miniapps.restoreVersion`
- `miniapps.runs`
- `miniapps.usage`
- `miniapps.versions`
- `prefs.get`
- `processes.stop`
- `processes.strays`
- `projects.createPreview`
- `projects.deleteOutlook`
- `projects.gitStatus`
- `projects.inspect`
- `projects.list`
- `projects.origin`
- `projects.reorder`
- `reports.document`
- `reports.folder`
- `reports.frame`
- `reports.list`
- `reports.preview`
- `reports.resolve`
- `reports.savePreview`
- `schedules.list`
- `sessions.list`
- `sessions.rename`
- `sessions.reorder`
- `sessions.setStarred`
- `subagents.trash`
- `subagents.usage`
- `terminal.close`
- `terminal.create`
- `terminal.input`
- `terminal.list`
- `terminal.resize`
- `terminal.restart`
- `themes.import`
- `themes.list`
- `themes.remove`
- `themes.resolve`
- `themes.save`
- `trash.list`
- `trash.read`
- `trash.readRun`
- `trash.restoreSubagentSteps`
- `updates.status`
- `usage.history`
- `workspace.load`
- `worktrees.setTrunk`

## asks

With the limited credential: waits for the person's card in the window and runs once allowed; refused at once when no window that shows the card is attached.

- `agents.archiveIfAtRest`
- `agents.deleteAssistantSkill`
- `agents.deleteSession`
- `agents.handoff`
- `agents.installTool`
- `agents.signIn`
- `assistant.reset`
- `machines.add`
- `machines.autostart`
- `machines.install`
- `machines.remove`
- `machines.rollback`
- `machines.uninstall`
- `projects.add`
- `projects.create`
- `projects.delete`
- `projects.setCommands`
- `projects.setTrusted`
- `projects.setWorktreeSetup`
- `trash.deleteWorktree`
- `trash.purge`
- `trash.purgeRuns`
- `trash.purgeSubagentSteps`

Asks only for some parameters (everyday otherwise):

- `agents.createSession`, when it says a hub starts it (`fromHub`) or names the session it takes over from (`handoff.fromSessionId`)
- `agents.setAutoApplyVersions`, when it turns updating the agent CLIs on
- `agents.updateSettings`, when it names a hand (`by`, `bySession`), which only a hub sends
- `machines.update`, when `when` is `now`, or the hub's automatic updates are off, or the machine does not run an older release that the update brings to the hub's own version
- `miniapps.setOff`, when it turns the mini app back on
- `miniapps.setUsedIn`, when the list names a project
- `prefs.set`, when it sets the agent depth, turns updating the agent CLIs on, or turns approval notifications or their sound off
- `updates.apply`, when the person's Automatic updates are off, or something is running (a turn, a card waiting, background work, a terminal or a command)
- `updates.setAuto`, when it turns automatic updates on
- `updates.setAutoApply`, when it turns automatic applying on

## window

With the limited credential: refused, never a card: the person's own answers and the window's own state.

- `agents.answerQuestion`
- `agents.archiveLosses`
- `agents.resolveMcpProposal`
- `agents.resolveSkillProposal`
- `agents.respondApproval`
- `agents.signInWithKey`
- `assistant.configure`
- `grid.set`
- `host.devServer`
- `host.systemEnding`
- `mail.answer`
- `mail.done`
- `mail.inbox`
- `mail.peek`
- `mail.read`
- `messages.toolInput`
- `miniapps.closeView`
- `miniapps.holdViews`
- `miniapps.inlineReopen`
- `miniapps.invoke`
- `miniapps.openView`
- `miniapps.readResource`
- `miniapps.recoverView`
- `miniapps.setSecret`
- `miniapps.tools`
- `miniapps.viewDocument`
- `miniapps.viewFrame`
- `miniapps.viewMessage`
- `ownAgents.add`
- `ownAgents.change`
- `ownAgents.check`
- `ownAgents.list`
- `ownAgents.remove`
- `programs.allow`
- `programs.list`
- `programs.revoke`
- `projects.setFolder`
- `requests.answer`
- `requests.list`
- `schedules.act`
- `schedules.save`
- `secrets.save`
- `sessions.clearError`
- `sessions.markRead`
- `sessions.stopContinue`
- `ui.reportCrash`
- `ui.reportMemory`
- `updates.answerApply`
- `updates.reportApply`
- `workspace.save`

Refused only for some parameters (everyday otherwise):

- `agents.switchTool`, when it names an Assistant's session, or one that is not listed

## link

With the limited credential: refused: a hub linked to this host calls it, with the token.

- `agents.startForHub`
- `host.appCall`
- `host.appCancel`
- `host.appNotice`
- `host.approveAppCall`
- `host.apps`
- `host.credentials`
- `host.hubOffer`
- `host.mail`
- `host.mailMove`
- `host.mailRows`
- `host.readSession`
- `host.recall`
- `host.sessions`
- `places.make`

## bridge

With the limited credential: refused: a session's own tool channel, which a Codex bridge reaches with its own credential.

- `assistant.tool`
- `assistant.tools`

## own

Refused to a session's credential, whatever its class above says:

- `agents.switchTool`, when it switches the tool of its own session or one not below it: only a session above it does
- `agents.updateSettings`, when it sets the model, effort, service tier or verbosity of its own session or one not below it: only a session above it changes those
