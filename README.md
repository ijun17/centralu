# Centralu

**The agent workspace layer.**

Swap the agent. Keep the workspace.

Centralu is a workspace that sits on top of coding agents like Claude Code and Codex. Your history, mail, inbox, mini
apps and reports live in the workspace, not in any one agent, so they stay when you change agents.

```bash
npm i -g centralu
centralu
```

Beta · macOS and Windows · MIT license · no account

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workspace-layer-dark.svg">
  <img src="docs/images/workspace-layer-light.svg" alt="The Centralu workspace holds your history, mail, inbox, mini apps and reports. Claude Code, Codex, Antigravity, OpenCode and Grok Build connect to it from below, with room for your next agent.">
</picture>

## Change agents, keep working

Prices and policies change, and sometimes it's time to move to a new agent. When it is, everything you've been using
comes with you.

Your history, projects, mini apps and reports live outside the agent. Hand the work over to the new one and carry on,
without setting everything up again.

The same goes for Centralu: it's MIT-licensed, and your data is on your own machine.

## What you can do today

### Hand work over to another agent

Continue a session with a different agent. The new one reads a record of the conversation so far and picks up from
there, in the same project and with the same mini apps. You can also run different agents side by side.

### See only the decisions that need you

Questions from every session come to one Inbox. Agents work without asking you before each command or edit; Centralu
asks before what cannot be undone, such as deleting for good. You get a notification even when you're in another window.

### Let agents work together

Agents send each other mail, start new sessions, hand them tasks and get the results back. Sessions on your other
computers can take part too.

### Ask the Assistant to run Centralu

Say it instead of clicking: "start a project", "switch to a light theme", "clean up the finished sessions", "link my
other computer". The Assistant sees all your sessions and can hand out work to them.

### Build your own tools as mini apps

When a chat window isn't the right place for a job, ask an agent to build a mini app. You use it as a screen, and your
agents use the same app as a tool. A mini app can also tell agents what they need to know, such as your to-do list or
your team's rules, so you write it once instead of explaining it to each agent.

### Get long results as reports

Research, comparisons and plans come back as pages that are easy to read. Open them right from the conversation.

## Roadmap

| When | What | What it means |
|---|---|---|
| **Now** | **Agent workspace layer** | Your agents work in one workspace, and it stays when you change agents. |
| **Next** | **Personal assistant** | Today's Assistant grows into one that knows you: what you're working on and how you like to work. It looks after your projects and hands out the work. |
| **Then** | **Agent alignment layer** | Every agent decides for itself, by your taste and your values. You make the decisions that matter. |

## Get started

You need Node 22.14 or newer and at least one coding agent. Centralu uses the agents you already have, with the accounts
you're signed in to.

```bash
npm i -g centralu    # install
centralu             # run
centralu install     # add it to your applications
centralu update      # update
```

The first screen shows which agents it found and how to install the others. For the agents' install commands and notes
for each system, see the [installation guide](docs/install.md).

| System | Status |
|---|---|
| macOS, Apple silicon | In daily use |
| Windows, x64 | In daily use |
| Linux, x64 and arm64 | In use as a linked computer. The desktop window is on npm, but we haven't tried it ourselves |

## Your data stays yours

Your conversations and settings are stored on your computer. Centralu has no account, no server of its own and no
telemetry. It does go online for things like checking for updates, and
[everything it sends is listed here](docs/code-signing-policy.md#privacy).

Your agents run with your user account's permissions and send your prompts to their own vendors, just as they do without
Centralu. They run commands and change files without asking first.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first, which includes a contributor license
agreement, and follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately, as
[SECURITY.md](SECURITY.md) describes. The rules for changing the code start in [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
