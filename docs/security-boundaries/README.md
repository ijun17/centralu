# Security boundaries and residual limits

These controls reduce risks from untrusted repository and agent content. They do not
sandbox an already-executing process with the user's OS privileges. An app's server is such a
process ("App servers"); an app's screen is sandboxed ("App views"). The app model itself is in
[apps/](../apps/README.md).

Each file holds one boundary: what it stops, the code that holds it, and what it leaves open. A change to any of
them is reviewed at the deep tier (`.centralu/tiers.json`, `pnpm tier`).

## The files

| File | What it holds |
|---|---|
| [inter-agent-content.md](inter-agent-content.md) | Text one agent passes to another; Claude's independent-session messaging |
| [start-agent.md](start-agent.md) | Starting other sessions in the same project: the child's preset, depth and workspace |
| [cross-project-and-machines.md](cross-project-and-machines.md) | Starting a session in another project, and a linked machine's session reaching this computer |
| [tool-matrix.md](tool-matrix.md) | What each session's tools can do: the two roles, the role × tool matrix and each role's rules |
| [mailbox-and-requests.md](mailbox-and-requests.md) | The mailbox's boundaries, the one hold's accepted gaps, a session asking the Assistant |
| [assistant-commands.md](assistant-commands.md) | The Assistant's `sessions create` in a project, `sessions create_sub` on a linked machine, the switch, proposals, the `centralu` tool |
| [presets.md](presets.md) | The two presets (`ask`, `auto`), the table of which of Centralu's own actions each cards, and turning things off |
| [approvals.md](approvals.md) | When the person is asked: the table per call and preset, archiving in the window |
| [approvals-from-the-assistant.md](approvals-from-the-assistant.md) | "Always allow"; an existing folder, linked machines, settings and trust from the Assistant |
| [untrusted-text.md](untrusted-text.md) | Tool output in the store, a subagent's steps, text an app sends |
| [project-trust.md](project-trust.md) | Repository configuration and project trust; git before trust |
| [local-data-and-transport.md](local-data-and-transport.md) | The data folder, Antigravity's agent and its token, local transport |
| [credentials.md](credentials.md) | Who holds full power: the full and the limited credential; OpenCode's sign-ins, read for its providers' limits |
| [dev-browser-tabs.md](dev-browser-tabs.md) | A `dev:live` tab the person trusted to send as them: a host-issued key, until the tab closes |
| [remote-host.md](remote-host.md) | The remote host (`centralu serve`): what holds it |
| [remote-host-residuals.md](remote-host-residuals.md) | The remote host: what it leaves open |
| [keeper.md](keeper.md) | The keeper's control socket and the front door |
| [signed-content.md](signed-content.md) | Signed content, and local content signing |
| [app-servers.md](app-servers.md) | An app's server: code running as the person |
| [imported-apps.md](imported-apps.md) | Apps an earlier build imported |
| [app-views.md](app-views.md) | An app's views: the sandbox in layers |
| [reports.md](reports.md) | A report an agent wrote: shown isolated, named by its folder, deleted only by the person or the Assistant |
| [desktop.md](desktop.md) | Desktop command permissions, project files and native handoff, images a reply names |
| [windows.md](windows.md) | What differs on Windows, and what holds it |
