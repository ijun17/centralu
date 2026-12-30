# Installing Centralu

## 1. Install Node

Centralu needs [Node](https://nodejs.org) 22.14 or newer. If it is missing or too old, Centralu says so when it starts.

## 2. Install a coding agent

One is enough. The first screen shows which ones Centralu found and how to install the others.

| Agent | Install | Sign in |
|---|---|---|
| Claude Code | `npm i -g @anthropic-ai/claude-code` | Run `claude` |
| Codex | `npm i -g @openai/codex` | Run `codex` |
| OpenCode (2.6.7 or newer) | `npm i -g @opencode/cli` | In OpenCode |
| Grok Build | macOS and Linux: `curl -fsSL https://x.ai/cli/install.sh \| bash`<br>Windows: `irm https://x.ai/cli/install.ps1 \| iex` | Run `grok login` |
| Antigravity (CLI 1.6.2 or newer) | macOS and Linux: `curl -fsSL https://antigravity.google/cli/install.sh \| bash`<br>Windows: `irm https://antigravity.google/cli/install.ps1 \| iex` | Run `agy login` |

If you have OpenCode 1, remove it before you install OpenCode 2: `npm uninstall -g opencode-ai`. Your conversations come
along. What you do in OpenCode 2 does not come back to version 1.

The Grok Build script also puts its own `grok` and `agent` commands into `~/.local/bin` or `/usr/local/bin`. If you
already have a command named `agent` there, such as the Cursor CLI's, it is replaced.

## 3. Install Centralu

```bash
npm i -g centralu    # install
centralu             # run
centralu install     # add it to your applications
```

`centralu install` is a separate step so that nothing is added to your applications without your asking.
`centralu uninstall` removes it again and keeps your conversations.

To update, run `centralu update`, or leave "Automatic updates" on in Settings.

## macOS

Apple silicon only. `centralu install` adds Centralu to `/Applications`.

Install it with npm, as above. macOS checks apps that a browser downloaded and would stop this one, because it is not
notarized by Apple. An app installed with npm opens normally.

## Windows

x64 only. `centralu install` copies Centralu to `%LOCALAPPDATA%\Programs\Centralu` and adds a Start menu shortcut. It
needs no administrator rights.

- **Git:** [Git for Windows](https://git-scm.com/download/win) has to be on your PATH.
- **WebView2:** Windows 11 has the Microsoft Edge WebView2 Runtime, and so do most Windows 10 computers. If yours does
  not, Centralu gives you the link to
  [the installer](https://developer.microsoft.com/microsoft-edge/webview2/).
- **Updating by hand:** quit Centralu before `npm i -g centralu`. Windows does not replace a program that is running.
- **"Windows protected your PC":** Centralu is not signed yet. If you see this message, choose **More info**, then
  **Run anyway**.

## Linux

x64 and arm64. `centralu install` adds a menu entry. The desktop window is built and checked automatically, but we have
not used it ourselves. If something does not work, [open an issue](https://github.com/ijun17/centralu/issues).
