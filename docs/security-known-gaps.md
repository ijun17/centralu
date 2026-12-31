# Known security gaps

Risks the owner accepted, one per item, each with the date and the issue or pull request where it was decided. The
rules they qualify are in [security.md](security.md). An item leaves this list in the pull request that closes it;
an item is added only with the owner's decision.

## 1. Mini apps

1. **Mini app servers run unconfined.** A trusted mini app's server runs as the person, with their files, network and
   processes; trust is the only gate. 2026-09-25, the M4 apps plan (PR #191).
2. **Mini apps an earlier build imported run as the person's own.** One imported and never enabled now runs unasked.
   2026-12-07, PR #2709.
3. **A trusted mini app's declared `uses` runs with no card.** A mini app that declares an agent starts agents when it
   decides, and a `uses` changed by a pull applies unasked. 2026-11-13, #2237; for every session, 2026-12-06, #2633.
4. **A mini app can start an agent with no session behind it.** A view the person opened, a hook with no session or a
   caller on another computer starts one that works without asking. 2026-11-05, #1988; the hook and the other computer
   2026-12-28, #3382.
5. **`miniapp check` runs a session's own mini app code with no card.** 2026-10-11, #382.
6. **A report's script runs in the full view.** One that loops can freeze the window until it is reloaded.
   2026-12-15, #2919.
7. **The limited credential reads every linked machine's reports.** 2026-12-15, #2919.
8. **A machine linked again under the same name gets the old view origins and their storage.** 2026-10-11, PR #500.

## 2. Agents and the Assistant

1. **Antigravity reads the Assistant's folder.** It reads its instruction files there, and runs the hooks and the MCP
   servers its files there name. Other sessions can write to that folder. 2026-12-09, #2712; 2026-12-29; OpenCode 2 no
   longer does, 2026-12-31, #3397.
2. **No approval stands between a planted instruction and a command.** Every agent works without asking, and the
   Assistant reads mail from every session. 2026-11-05, #1988; restated 2026-12-12, #2813; every session, 2026-12-28,
   #3382.
3. **The Assistant's judgement is the only gate on a session's request.** Mail between sessions is warned about past
   a rate, not limited. 2026-11-21, #2411.
4. **Sessions read every session but an Assistant's.** Coordinators', mini app sessions' and those with no project
   included, here and on linked machines. 2026-11-03, #1941.
5. **A sign-in of the Antigravity copy Centralu once installed is left over as a file** where it was one (Windows, Linux,
   a Mac without a usable Keychain): `tools/antigravity/gemini-home/antigravity-acp/acp_token.json` in the data folder.
   Nothing uses it any more. 2026-10-28, #59; restated 2026-12-29, #3401.
6. **An image anywhere on disk that an agent's reply names is shown in the window.** 2026-10-07, PR #442.
7. **A folder replaced by a link right after it was checked can lead a file operation outside the project.** Only a
   program already running on that machine can do it. 2026-12-23, #2953.

## 3. Credentials and linked machines

1. **Any program of the user on a remote host can pair with `--pair` or `--pair-key`.** It gets full access of its
   own, which the hub's machine row lists with Revoke; it is not prevented. 2026-10-21, #1405.
2. **A reader of a remote host's `serve.json` can answer in that host's place while the host is down.** It then hears
   what a hub sends there. It gets nothing that opens the host: a hub signs and sends no credential. 2026-10-29, #1711;
   restated 2027-01-01, #2960.
3. **A socket holding the limited credential gets the event stream.** It reads every conversation as it happens, to
   be revisited once the Assistant's tooling no longer needs it. 2026-10-21, #1405.
4. **A script with the limited credential can start a session, which works without asking.** The same credential can
   already send a task to one, and refusing the start would break scripts that rely on it. 2026-12-28, #3382.
5. **A child on a linked machine starts with no card.** 2026-12-12, #2813.
6. **Any program of the user can run `centralu serve --window` for a full credential.** The window runs it on Windows,
   where the owner accepted it (2026-10-21, #1405); the launcher checks neither the OS nor its parent, so macOS and
   Linux have the same exposure, not accepted (#1417, open).
7. **A secret given in a mail reply can be read while its file exists.** The agent can open it against the
   instruction, and so can any program of the same user; the file is deleted as any file is, so a backup or a snapshot
   can keep it, and a host rolled back to a build without secrets leaves it until a newer one starts. On Windows only the user profile protects it, as for the store. 2026-12-24, #3014.
8. **A linked machine's sign-in code is shown as that machine gives it.** The hub checks that the page is on the tool's
   own host, but cannot tell whose sign-in the code belongs to. A linked machine is trusted as the owner's own.
   2026-12-25, #3104.

## 4. Development and releases

1. **The dev tab runs the code of its checkout with the window's rights.** An agent that edits that code while the tab
   is open can approve, delete and send in the person's name. The tab has the app's content policy, except that it
   allows inline scripts, which Vite needs. 2026-12-24, #2469.
2. **The dev tab trusts its port.** Centralu offers any program that answers as `pnpm dev:live` on 5173 or 5174, and a
   program that takes the port later can read the tab's key from the same browser while that host runs. It is for
   single-user machines, and `dev:live` says so. 2026-12-24, #2469.
3. **The dev tab's code stands in a process's arguments while the browser starts.** A local program that uses it before
   the page has the window's rights until the page arrives, which ends both. When no page arrives within five minutes,
   it keeps them until Centralu restarts. What it did or started by then stays. 2026-12-24, #2469.
4. **Local content signing has no second reviewer.** The owner dispatches and approves the signing job, and the
   signature gives a locally built tree release trust on any machine that trusts the key. 2026-10-13, #610.
