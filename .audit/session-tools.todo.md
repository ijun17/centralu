# session-tools-2633 (PR A) todo
Playbook: figure-it-out (large cross-cutting) — brief's steps win.
- [x] read brief + design + map current code
- [~] shared parts: action-tool, answer, find, roles, system-prompt, session-ref (SessionRefs: short ids, names->candidates, label)
- [ ] tools: mail {read,send,reply,handled}, sessions {find,read,start,stop,archive,compact}, app {find,call,guide,check}, centralu (commands via spec)
- [ ] runner + wiring: claude centralu-mcp, rpc assistant.tools/tool, assistant-slot; strip $schema
- [ ] permissions via role table; delete readsSession-by-name, profileAllows, seatHas, profile checks; own-child rule (#2234)
- [ ] system prompt: claude append, codex dev, antigravity, opencode/cursor first message; MCP instructions empty; compaction notice
- [ ] tool-titles by action (+ old->new table); UI ask_project special-case removal
- [ ] budgets on generated text
- [ ] delete old tools/profiles/seats/instructions/app-builder prompt/watch + mailbox.md §18
- [ ] store step 80
- [ ] answers: old names -> call()
- [ ] tests migrated; new tests fail with fix reverted
- [ ] docs: tool-profiles.md (rewrite), tool-cost.md, mailbox.md, domain-model.md, feature maps, folder-structure, reuse-index
- [ ] lint/tsc, vitest near, e2e nearest, pre-pr, full-tier CI
- [ ] measurement (old main vs branch, sonnet x3, opencode x1)
- [ ] opus sub-agent diff review; deep review session; PR; report
- docs mentioning watches: design-system.md l91, mailbox.md §18 (delete), feature-maps/mail-delivery.md, domain-model.md, generated/method-rights.md, stored-shapes.md, store-migrations.md, tool-cost.md, README.md; project-board AGENTS.md line 141 (.centralu/apps/project-board) mentions mail watch
- mail_watches table left; step 80 should DELETE its rows? decided: leave table; contract later (needs issue)
