# session-tools-2633 (PR A) state — read after compaction
Branch centralu/session-tools-2633, worktree = cwd. Never commit .audit (use `git add -A -- . ':!.audit'`). Typecheck: `pnpm exec tsc --noEmit -p tsconfig.json` FROM ROOT (agent-host has no tsconfig). Vitest from root with root-relative paths.

DONE: tools/*, roles, prompt, mail to-resolution, watches removed (host+UI+e2e), old-name sweep, titles by action + UI ask_project removal, budgets (RESIDENT_BUDGET_CHARS 3300/4700 in tool-cost.ts; runner.test), step 80 (+store-step-80.test), app-builder text -> app guide top, card answering by giver deleted (owner: cards person-only), starter record started_by:<id> (agent-depth.ts starterOf), startIn (trust/depth before card), linked-project start via sessions/project-lookup.ts projectNamed, sessions start never waits (onAsking -> pending), ordinary sessions can start (assistant-seat !hubView), centralu short ids resolved, app tool passes host refusal reason, find shows waiting-on-question/interruption, docs (all agents done), tests migrated (all agents done), tsc 0 errors.

OWNER QUESTIONS SENT (parent forwards; build on recs except A):
 batch1: 1 mail to cross-project started = work (built), 2 ask-sender line on delivered mail (built: frame.ts foot + ask-project.ts askBeforeFinish), 3 untrusted reads (keep table), 4 linked projects -> (a) built, 5 Assistant start no card, 6 coordinator roleAppend dropped.
 batch2: A mail send to non-child = task? HOLD until answer. B-E built (find state text, read-on note, archive 0-commit text, new refusal texts).
 batch3: card notice texts (3) keep.
NEW RULE: any agent-visible text/behavior choice -> ask parent (kind question) with options+rec; final report must list every agent-visible text changed old->new.

NEXT: 
1. Run broad vitest: packages/agent-host/src (chunks: tools sessions mail links adapters dev-services rest), packages/ui, packages/platform, packages/protocol, tooling; fix. app-access tests may assert generic "no app named" text (now host reason).
2. pnpm lint (tooling/lint.ts) and fix; check guards (comments/promises: "#2633 later contract step" for mail_watches table & scope_session_ids/role_append drop needs its own issue -> create follow-up issue via board/gh, replace refs).
3. Failure-case trials with real host (CC_DATA_DIR temp): handoff old id->heir; archived target; Assistant conv hidden; child stops sibling; machine short id; name as id; args string/object; unknown action; linked machine; Claude/Codex/OpenCode/Cursor (unchecked where no sign-in).
4. e2e nearest (chat-fold, CentraluCall/ChatRow related, older-host) chromium then webkit — on Windows `CI=1 pnpm e2e --affected` (chromium only on Windows).
5. merge origin/main, pnpm pre-pr, measurement (scripts/measure-tools.mts old main vs branch, sonnet x3, opencode x1; also "wait for report" line test) — needs real CLI sign-in? brief says no sign-ins; check what measurement can do.
6. opus sub-agent diff review; deep review via start_agent heavy; PR (title<=63, old->new titles table, read-only look at real-shaped rows for step 80); full-tier CI `gh workflow run build.yml --ref <branch>`; report.
Also: dead code candidates: CentraluTools.sendToSession, askProject stub/AskProjectFlow outgoing hub asks, MailAcross.named (?), RoutedCardsHost roleOf/apps unused.

## Session 3 progress (after 2nd compaction)
- OWNER ANSWERS: batch2 A = all mail plain, never task (incl. own child); only `sessions start` task reports. B = find state only working/resting (DONE tools/sessions-tool.ts). C,D fine. E: "Task X stays open" text removed. Batch1 item1 settled by A. Still pending: batch1 2-6, batch3 (linked/card texts), and my Q (Assistant prompt (a) BUILT, mail purpose BUILT, clarification-as-work KEPT).
- Sub-agent (opus) removing sendWork/sendNote/ownTarget + deps + tests + docs, and verifying the open-reply reminder wakes a resting session (item 6). WAIT for it.
- Done this session: app tool host reason stands alone (no Instead), app-access tests; manager-worktree/session-lines tests; tiers.json+tier.test (roles/context/session-tools as trust); guard lists (tool-definitions, tool-profiles, apps.test, os-allowlist tool-matrix, lint-allowlist centralu-tools); tools folder added to COMMENTS_SWEPT; action() typed helper in action-tool.ts (no casts), tools lint clean; follow-up issue #2656 cited everywhere instead of "#2633 later step"; sessions purpose "Work goes to a new session through start: only its task reports back."; Assistant prompt (a); docs tool-profiles quote updated.
- TODO: guard-exceptions comment-share numbers (centralu-mcp 36->39, sdk-query 54->53, tool-summary 37->38, codex/items 38->37) after agent finishes -> rerun tooling/guards-checks; tooling/test-durations refresh (os-layer shard test); scripts/smoke-delegation.mjs uses old tools (update prompts/checks; reader case -> sessions read/find); UI tests running (byq7eq8vs).
- Agent-visible texts changed this session: mail purpose; sessions purpose; Assistant prompt 2 lines; find state words; app refusal (host reason without "Instead: find lists them"); "Task X stays open" removed (agent).
