# Centralu

Every Claude Code, Codex and other coding agent session you have running, in one window.

![Four sessions in one window: one still working, one blocked on an approval it wants for
`git push --force`, one asking which option to take, one finished and quiet.](docs/images/grid.png)

Beta. See [where it runs](#where-it-runs).

Your conversations stay on your machine, in `~/.centralu/store.db`. Nothing is sent
anywhere. There's no account and nothing to sign into.

## What you get

Three agents running. One's blocked on a command it wants approved, one finished a
while back and is sitting idle, one's still going. With terminal tabs, you find that
out by clicking through all three.

Centralu shows them together and points at the one that needs you.

- Approve a command or answer a question without leaving the window
- Get a sound and a dock badge when something starts waiting, even with the app buried behind your editor
- See "blocked on approval" apart from "finished, waiting on you" — the first is costing you time, the second can sit all afternoon
- Search anything anyone ever said, including from before the last restart
- Run an Assistant session that reads your other sessions and hands them work

It doesn't write code. And it won't approve anything on your behalf — the moment
something needs approval is exactly the moment a person should be looking.

## What you need

Centralu drives the CLIs you already have rather than running agents itself. Without
them it starts up fine and then has nothing to open a session with.

| | |
|---|---|
| **Node 22.14 or newer** | the host sidecar runs on it, and the bundled database crashes on an older 22.x. If it's missing, the app says so on startup |
| **`claude` CLI**, logged in | for Claude Code sessions — `npm i -g @anthropic-ai/claude-code` |
| **`codex` CLI**, logged in | for Codex sessions — `npm i -g @openai/codex` |
| **Cursor CLI** (`agent`), logged in | for Cursor sessions — `curl https://cursor.com/install -fsS \| bash` (Windows: `irm 'https://cursor.com/install?win32=true' \| iex`) |
| **`opencode` CLI** | for OpenCode sessions — `npm i -g opencode-ai` |
| **`grok` CLI** (Grok Build), logged in | for Grok Build sessions — `curl -fsSL https://x.ai/cli/install.sh \| bash` (Windows: `irm https://x.ai/cli/install.ps1 \| iex`), then `grok login`. The official script also links its own `grok` and `agent` into `~/.local/bin` (or `/usr/local/bin`), replacing an `agent` already there such as the Cursor CLI's, and adds `~/.grok/bin` to your shell's rc file |
| **Antigravity** | nothing to install by hand: Centralu installs it and signs you in with Google from Antigravity's line |

Any one of them is enough. The first-run screen tells you which it found and
prints the command for whatever's missing.

## Install

```bash
npm i -g centralu   # beta — centralu@beta pins you to the beta line
centralu            # run it
centralu install    # add it to /Applications, so Spotlight and Launchpad find it
centralu update     # when a newer version exists
```

`install` is its own command on purpose. Writing into someone's `/Applications` from a
postinstall hook, uninvited, isn't something this project does. `centralu uninstall`
puts it back and leaves your conversations alone.

> **Why npm instead of a download.** macOS never looks at an app and decides it seems
> dangerous. It checks for a `com.apple.quarantine` tag, and whatever fetched the file
> is what puts the tag there. Browsers do. npm doesn't. So the same build, downloaded,
> greets you with "Apple could not verify it is free of malware", and installed through
> npm it just opens. We measured that rather than assuming it —
> [beta release checklist §2](docs/plans/beta-release-checklist.md) has the numbers.

### On Windows

The same commands, in PowerShell or cmd (from 0.1.0-beta.8, x64 only). `centralu install`
copies the app to `%LOCALAPPDATA%\Programs\Centralu` and adds a Start-menu shortcut — no
admin rights. Quit Centralu before `centralu update` or `npm i -g`: Windows won't replace a
program while it runs, and the launcher says so if that is what stopped it. On Windows you
also need Git for Windows on PATH.

- **The build is unsigned.** If Windows shows "Windows protected your PC", click
  **More info → Run anyway**. An npm install isn't expected to trigger it (the same
  download-tag story as macOS above), but that hasn't been measured on Windows yet.
- **It needs the Microsoft Edge WebView2 Runtime.** Windows 11 has it, and so do most
  updated Windows 10 machines. If yours doesn't, `centralu` says so and links the
  [installer](https://developer.microsoft.com/microsoft-edge/webview2/) instead of
  opening nothing.

## Where it runs

| | |
|---|---|
| **macOS, Apple Silicon** | on npm, and what we use every day |
| **Linux, x86-64 · arm64** | on npm (x86-64 since 0.1.0-beta.2, arm64 since beta.3). Nobody has reported running either yet — you may be first |
| **Windows, x86-64** | on npm from 0.1.0-beta.8. Built and checked in CI; nobody has run it from npm yet ([#14](https://github.com/ijun17/centralu/issues/14)) |
| **Windows on ARM · Intel Macs** | not published |

That Linux row deserves a note. Nobody here has a Linux machine, so the packages on npm
have been built and checked in CI, but never started by a person. Compiling and running
aren't the same claim, and only the first one has been shown — on both architectures.

If you're on Linux, `npm i -g centralu` gets you the AppImage — tell us how it went in
[#14](https://github.com/ijun17/centralu/issues/14). Including if it did nothing at all.

## Licence

[MIT](LICENSE). Issues and pull requests are welcome; please read
[CONTRIBUTING.md](CONTRIBUTING.md) first, as there is a CLA. Everyone here follows the
[Code of Conduct](CODE_OF_CONDUCT.md). Found a security problem? Report it privately, as
[SECURITY.md](SECURITY.md) describes, not in a public issue. What is signed, who approves it and what Centralu
sends over the network: [code signing policy](docs/code-signing-policy.md).

## Documentation

[docs/product-spec.md](docs/product-spec.md) is the spec everything else answers to, and
[AGENTS.md](AGENTS.md) maps the rest: which design document to read before changing what. Some of `docs/` is still in Korean —
[#27](https://github.com/ijun17/centralu/issues/27) tracks the translation.
