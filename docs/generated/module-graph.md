# Imports between the host's modules

Generated from `tooling/modules.js` by `pnpm docs:modules`; do not edit by hand. The module rules are in
[architecture.md](../architecture.md) §2. A test fails while this file is stale, and when a row has grown past main's.

## Imports

| From | To | Imports |
|---|---|---|
| apps | base/agents | 7 |
| apps | base/kernel | 21 |
| apps | base/lifecycle | 12 |
| apps | base/link | 7 |
| apps | base/os | 16 |
| apps | base/store | 8 |
| apps | base/transport | 1 |
| apps | machines | 1 |
| apps | mail | 3 |
| apps | projects | 2 |
| apps | projects/workspace | 2 |
| apps | sessions | 2 |
| apps | sessions/archive | 1 |
| apps | sessions/assistant | 1 |
| apps | sessions/cards | 1 |
| apps | window | 2 |
| assembly | apps | 17 |
| assembly | base/agents | 3 |
| assembly | base/kernel | 2 |
| assembly | base/lifecycle | 26 |
| assembly | base/link | 6 |
| assembly | base/os | 4 |
| assembly | base/store | 3 |
| assembly | base/transport | 3 |
| assembly | machines | 2 |
| assembly | mail | 6 |
| assembly | mcp | 12 |
| assembly | preferences | 4 |
| assembly | projects | 5 |
| assembly | projects/workspace | 3 |
| assembly | sessions | 26 |
| assembly | sessions/archive | 3 |
| assembly | sessions/assistant | 2 |
| assembly | sessions/cards | 4 |
| assembly | sessions/children | 4 |
| assembly | sessions/context | 5 |
| assembly | sessions/handoff | 3 |
| assembly | sessions/remote | 3 |
| assembly | sessions/worktree | 2 |
| assembly | terminal | 4 |
| assembly | updates | 12 |
| assembly | usage | 3 |
| assembly | window | 3 |
| base/agents | apps | 8 |
| base/agents | base/kernel | 55 |
| base/agents | base/lifecycle | 21 |
| base/agents | base/os | 44 |
| base/agents | base/transport | 5 |
| base/agents | mcp | 6 |
| base/agents | projects/workspace | 1 |
| base/kernel | apps | 1 |
| base/kernel | base/agents | 2 |
| base/kernel | base/lifecycle | 1 |
| base/kernel | base/os | 2 |
| base/lifecycle | base/agents | 2 |
| base/lifecycle | base/kernel | 4 |
| base/lifecycle | base/os | 28 |
| base/lifecycle | base/store | 3 |
| base/lifecycle | base/transport | 1 |
| base/lifecycle | updates | 1 |
| base/link | apps | 2 |
| base/link | base/agents | 2 |
| base/link | base/kernel | 18 |
| base/link | base/lifecycle | 5 |
| base/link | base/os | 6 |
| base/link | base/store | 6 |
| base/link | base/transport | 2 |
| base/link | machines | 4 |
| base/link | mail | 1 |
| base/link | preferences | 1 |
| base/link | projects | 1 |
| base/link | sessions | 1 |
| base/os | base/agents | 1 |
| base/os | base/kernel | 1 |
| base/os | base/lifecycle | 2 |
| base/store | base/kernel | 21 |
| base/store | base/os | 5 |
| base/store | sessions/worktree | 1 |
| base/transport | base/kernel | 4 |
| base/transport | base/lifecycle | 4 |
| base/transport | window | 1 |
| machines | base/agents | 1 |
| machines | base/kernel | 7 |
| machines | base/lifecycle | 4 |
| machines | base/link | 20 |
| machines | base/os | 2 |
| machines | base/store | 2 |
| machines | mail | 1 |
| machines | projects/workspace | 1 |
| machines | sessions/cards | 1 |
| machines | sessions/children | 1 |
| mail | apps | 2 |
| mail | assembly | 1 |
| mail | base/agents | 3 |
| mail | base/kernel | 27 |
| mail | base/link | 3 |
| mail | base/store | 18 |
| mail | sessions | 6 |
| mail | sessions/children | 1 |
| mail | sessions/context | 1 |
| mail | sessions/handoff | 3 |
| mcp | apps | 31 |
| mcp | base/agents | 10 |
| mcp | base/kernel | 90 |
| mcp | base/lifecycle | 4 |
| mcp | base/link | 1 |
| mcp | base/store | 1 |
| mcp | machines | 2 |
| mcp | mail | 14 |
| mcp | preferences | 3 |
| mcp | projects | 8 |
| mcp | sessions | 9 |
| mcp | sessions/archive | 7 |
| mcp | sessions/assistant | 1 |
| mcp | sessions/cards | 1 |
| mcp | sessions/children | 5 |
| mcp | sessions/context | 2 |
| mcp | sessions/worktree | 1 |
| mcp | updates | 1 |
| mcp | usage | 1 |
| preferences | base/agents | 2 |
| preferences | base/kernel | 3 |
| preferences | base/link | 1 |
| preferences | base/os | 2 |
| preferences | base/store | 1 |
| preferences | sessions | 1 |
| preferences | sessions/archive | 1 |
| preferences | sessions/cards | 1 |
| preferences | sessions/children | 1 |
| preferences | window | 1 |
| projects | apps | 2 |
| projects | base/agents | 3 |
| projects | base/kernel | 12 |
| projects | base/lifecycle | 1 |
| projects | base/link | 1 |
| projects | base/os | 7 |
| projects | base/store | 2 |
| projects | projects/workspace | 11 |
| projects | sessions | 1 |
| projects | sessions/archive | 1 |
| projects | sessions/assistant | 1 |
| projects | sessions/cards | 1 |
| projects | sessions/children | 3 |
| projects | window | 1 |
| projects/workspace | base/agents | 2 |
| projects/workspace | base/kernel | 8 |
| projects/workspace | base/lifecycle | 4 |
| projects/workspace | base/os | 22 |
| projects/workspace | projects | 1 |
| sessions | apps | 11 |
| sessions | base/agents | 25 |
| sessions | base/kernel | 19 |
| sessions | base/lifecycle | 15 |
| sessions | base/link | 1 |
| sessions | base/os | 4 |
| sessions | base/store | 12 |
| sessions | mail | 9 |
| sessions | preferences | 1 |
| sessions | projects | 4 |
| sessions | projects/workspace | 9 |
| sessions | sessions/archive | 8 |
| sessions | sessions/assistant | 3 |
| sessions | sessions/cards | 9 |
| sessions | sessions/children | 25 |
| sessions | sessions/context | 6 |
| sessions | sessions/handoff | 4 |
| sessions | sessions/worktree | 6 |
| sessions | updates | 4 |
| sessions | usage | 4 |
| sessions/archive | apps | 2 |
| sessions/archive | base/agents | 4 |
| sessions/archive | base/kernel | 10 |
| sessions/archive | base/os | 1 |
| sessions/archive | base/store | 2 |
| sessions/archive | projects/workspace | 3 |
| sessions/archive | sessions | 6 |
| sessions/archive | sessions/assistant | 1 |
| sessions/archive | sessions/cards | 3 |
| sessions/archive | sessions/children | 2 |
| sessions/archive | sessions/context | 1 |
| sessions/archive | sessions/handoff | 2 |
| sessions/archive | sessions/worktree | 4 |
| sessions/archive | window | 2 |
| sessions/assistant | apps | 3 |
| sessions/assistant | base/agents | 3 |
| sessions/assistant | base/kernel | 1 |
| sessions/assistant | base/lifecycle | 1 |
| sessions/assistant | base/store | 4 |
| sessions/assistant | machines | 1 |
| sessions/assistant | preferences | 1 |
| sessions/assistant | projects | 3 |
| sessions/assistant | sessions | 5 |
| sessions/assistant | sessions/archive | 3 |
| sessions/assistant | sessions/children | 3 |
| sessions/assistant | sessions/handoff | 1 |
| sessions/cards | base/agents | 1 |
| sessions/cards | base/kernel | 2 |
| sessions/cards | base/lifecycle | 1 |
| sessions/cards | base/store | 2 |
| sessions/cards | sessions/children | 1 |
| sessions/children | apps | 1 |
| sessions/children | base/agents | 2 |
| sessions/children | base/kernel | 2 |
| sessions/children | base/os | 1 |
| sessions/children | base/store | 1 |
| sessions/children | mail | 1 |
| sessions/children | projects | 1 |
| sessions/children | sessions | 5 |
| sessions/children | sessions/assistant | 1 |
| sessions/children | sessions/cards | 1 |
| sessions/children | sessions/context | 1 |
| sessions/children | sessions/remote | 1 |
| sessions/children | sessions/worktree | 1 |
| sessions/context | base/kernel | 1 |
| sessions/context | base/lifecycle | 3 |
| sessions/context | base/store | 2 |
| sessions/handoff | base/agents | 2 |
| sessions/handoff | base/kernel | 5 |
| sessions/handoff | base/lifecycle | 2 |
| sessions/handoff | base/store | 3 |
| sessions/handoff | mail | 2 |
| sessions/handoff | sessions | 6 |
| sessions/handoff | sessions/archive | 1 |
| sessions/handoff | sessions/cards | 1 |
| sessions/handoff | sessions/children | 2 |
| sessions/remote | base/agents | 5 |
| sessions/remote | base/kernel | 6 |
| sessions/remote | base/lifecycle | 1 |
| sessions/remote | base/link | 3 |
| sessions/remote | base/store | 1 |
| sessions/remote | machines | 1 |
| sessions/remote | projects | 3 |
| sessions/remote | sessions | 13 |
| sessions/remote | sessions/archive | 2 |
| sessions/remote | sessions/children | 5 |
| sessions/worktree | base/agents | 1 |
| sessions/worktree | base/kernel | 3 |
| sessions/worktree | base/lifecycle | 5 |
| sessions/worktree | base/os | 6 |
| sessions/worktree | base/store | 1 |
| sessions/worktree | projects/workspace | 6 |
| sessions/worktree | sessions | 2 |
| sessions/worktree | sessions/archive | 1 |
| sessions/worktree | sessions/children | 1 |
| terminal | base/kernel | 3 |
| terminal | base/lifecycle | 2 |
| terminal | base/os | 9 |
| terminal | updates | 2 |
| updates | base/agents | 2 |
| updates | base/kernel | 4 |
| updates | base/lifecycle | 4 |
| updates | base/os | 6 |
| updates | base/store | 1 |
| updates | base/transport | 3 |
| updates | sessions/children | 1 |
| usage | base/agents | 2 |
| usage | base/store | 3 |
| window | apps | 5 |
| window | assembly | 1 |
| window | base/agents | 2 |
| window | base/kernel | 7 |
| window | base/lifecycle | 2 |
| window | base/link | 1 |
| window | base/transport | 5 |
| window | mail | 3 |
| window | mcp | 2 |
| window | preferences | 2 |
| window | projects/workspace | 2 |
| window | sessions | 1 |
| window | sessions/archive | 1 |
| window | sessions/cards | 1 |
| window | terminal | 3 |
| window | updates | 3 |

## Findings

| Rule | From | To | Imports |
|---|---|---|---|
| base-blind-to-modules | base/agents | apps | 8 |
| base-blind-to-modules | base/agents | mcp | 6 |
| base-blind-to-modules | base/agents | projects/workspace | 1 |
| base-blind-to-modules | base/kernel | apps | 1 |
| base-blind-to-modules | base/lifecycle | updates | 1 |
| base-blind-to-modules | base/link | apps | 2 |
| base-blind-to-modules | base/link | machines | 4 |
| base-blind-to-modules | base/link | mail | 1 |
| base-blind-to-modules | base/link | preferences | 1 |
| base-blind-to-modules | base/link | projects | 1 |
| base-blind-to-modules | base/link | sessions | 1 |
| base-blind-to-modules | base/transport | window | 1 |
| module-front-door | (none) | apps | 21 |
| module-front-door | (none) | base/kernel | 5 |
| module-front-door | (none) | machines | 1 |
| module-front-door | (none) | mcp | 9 |
| module-front-door | (none) | projects | 1 |
| module-front-door | (none) | projects/workspace | 13 |
| module-front-door | (none) | terminal | 4 |
| module-front-door | (none) | updates | 4 |
| module-front-door | (none) | window | 9 |
| module-front-door | apps | assembly | 1 |
| module-front-door | apps | base/kernel | 23 |
| module-front-door | apps | machines | 1 |
| module-front-door | apps | mail | 2 |
| module-front-door | apps | mcp | 4 |
| module-front-door | apps | projects | 2 |
| module-front-door | apps | projects/workspace | 2 |
| module-front-door | apps | sessions | 2 |
| module-front-door | apps | sessions/archive | 1 |
| module-front-door | apps | sessions/assistant | 1 |
| module-front-door | apps | sessions/cards | 1 |
| module-front-door | apps | window | 5 |
| module-front-door | assembly | apps | 17 |
| module-front-door | assembly | base/kernel | 2 |
| module-front-door | assembly | machines | 2 |
| module-front-door | assembly | mail | 5 |
| module-front-door | assembly | mcp | 12 |
| module-front-door | assembly | preferences | 4 |
| module-front-door | assembly | projects | 5 |
| module-front-door | assembly | projects/workspace | 3 |
| module-front-door | assembly | sessions | 27 |
| module-front-door | assembly | sessions/archive | 3 |
| module-front-door | assembly | sessions/assistant | 2 |
| module-front-door | assembly | sessions/cards | 4 |
| module-front-door | assembly | sessions/children | 4 |
| module-front-door | assembly | sessions/context | 4 |
| module-front-door | assembly | sessions/handoff | 3 |
| module-front-door | assembly | sessions/remote | 3 |
| module-front-door | assembly | sessions/worktree | 2 |
| module-front-door | assembly | terminal | 4 |
| module-front-door | assembly | updates | 12 |
| module-front-door | assembly | usage | 3 |
| module-front-door | assembly | window | 5 |
| module-front-door | base/agents | apps | 24 |
| module-front-door | base/agents | base/kernel | 58 |
| module-front-door | base/agents | mail | 1 |
| module-front-door | base/agents | mcp | 21 |
| module-front-door | base/agents | projects/workspace | 1 |
| module-front-door | base/agents | sessions | 3 |
| module-front-door | base/agents | sessions/cards | 1 |
| module-front-door | base/agents | updates | 1 |
| module-front-door | base/agents | window | 1 |
| module-front-door | base/kernel | apps | 1 |
| module-front-door | base/kernel | mail | 1 |
| module-front-door | base/kernel | mcp | 1 |
| module-front-door | base/lifecycle | base/kernel | 5 |
| module-front-door | base/lifecycle | mail | 1 |
| module-front-door | base/lifecycle | projects/workspace | 1 |
| module-front-door | base/lifecycle | sessions/handoff | 1 |
| module-front-door | base/lifecycle | sessions/worktree | 1 |
| module-front-door | base/lifecycle | terminal | 3 |
| module-front-door | base/lifecycle | updates | 4 |
| module-front-door | base/link | apps | 11 |
| module-front-door | base/link | base/kernel | 29 |
| module-front-door | base/link | machines | 14 |
| module-front-door | base/link | mail | 16 |
| module-front-door | base/link | mcp | 1 |
| module-front-door | base/link | preferences | 2 |
| module-front-door | base/link | projects | 2 |
| module-front-door | base/link | sessions | 16 |
| module-front-door | base/link | sessions/remote | 2 |
| module-front-door | base/link | updates | 3 |
| module-front-door | base/link | window | 4 |
| module-front-door | base/os | base/kernel | 1 |
| module-front-door | base/store | base/kernel | 21 |
| module-front-door | base/store | sessions/worktree | 1 |
| module-front-door | base/transport | base/kernel | 4 |
| module-front-door | base/transport | mail | 1 |
| module-front-door | base/transport | window | 3 |
| module-front-door | machines | base/kernel | 7 |
| module-front-door | machines | mail | 1 |
| module-front-door | machines | projects/workspace | 1 |
| module-front-door | machines | sessions/cards | 1 |
| module-front-door | machines | sessions/children | 1 |
| module-front-door | mail | apps | 3 |
| module-front-door | mail | assembly | 1 |
| module-front-door | mail | base/kernel | 39 |
| module-front-door | mail | mcp | 2 |
| module-front-door | mail | sessions | 8 |
| module-front-door | mail | sessions/children | 1 |
| module-front-door | mail | sessions/context | 1 |
| module-front-door | mail | sessions/handoff | 3 |
| module-front-door | mcp | apps | 32 |
| module-front-door | mcp | base/kernel | 96 |
| module-front-door | mcp | machines | 2 |
| module-front-door | mcp | mail | 10 |
| module-front-door | mcp | preferences | 3 |
| module-front-door | mcp | projects | 8 |
| module-front-door | mcp | sessions | 11 |
| module-front-door | mcp | sessions/archive | 7 |
| module-front-door | mcp | sessions/assistant | 1 |
| module-front-door | mcp | sessions/cards | 1 |
| module-front-door | mcp | sessions/children | 6 |
| module-front-door | mcp | sessions/context | 1 |
| module-front-door | mcp | sessions/worktree | 1 |
| module-front-door | mcp | updates | 1 |
| module-front-door | mcp | usage | 1 |
| module-front-door | preferences | assembly | 1 |
| module-front-door | preferences | base/kernel | 3 |
| module-front-door | preferences | mcp | 1 |
| module-front-door | preferences | sessions | 2 |
| module-front-door | preferences | sessions/archive | 1 |
| module-front-door | preferences | sessions/cards | 1 |
| module-front-door | preferences | sessions/children | 1 |
| module-front-door | preferences | window | 2 |
| module-front-door | projects | apps | 2 |
| module-front-door | projects | base/kernel | 12 |
| module-front-door | projects | mcp | 1 |
| module-front-door | projects | projects/workspace | 11 |
| module-front-door | projects | sessions | 1 |
| module-front-door | projects | sessions/archive | 1 |
| module-front-door | projects | sessions/assistant | 1 |
| module-front-door | projects | sessions/cards | 1 |
| module-front-door | projects | sessions/children | 3 |
| module-front-door | projects | window | 1 |
| module-front-door | projects/workspace | base/kernel | 8 |
| module-front-door | sessions | apps | 58 |
| module-front-door | sessions | assembly | 30 |
| module-front-door | sessions | base/kernel | 27 |
| module-front-door | sessions | machines | 1 |
| module-front-door | sessions | mail | 26 |
| module-front-door | sessions | mcp | 26 |
| module-front-door | sessions | preferences | 2 |
| module-front-door | sessions | projects | 5 |
| module-front-door | sessions | projects/workspace | 11 |
| module-front-door | sessions | sessions/archive | 9 |
| module-front-door | sessions | sessions/assistant | 5 |
| module-front-door | sessions | sessions/cards | 10 |
| module-front-door | sessions | sessions/children | 26 |
| module-front-door | sessions | sessions/context | 7 |
| module-front-door | sessions | sessions/handoff | 6 |
| module-front-door | sessions | sessions/remote | 2 |
| module-front-door | sessions | sessions/worktree | 7 |
| module-front-door | sessions | updates | 19 |
| module-front-door | sessions | usage | 4 |
| module-front-door | sessions | window | 47 |
| module-front-door | sessions/archive | apps | 2 |
| module-front-door | sessions/archive | base/kernel | 10 |
| module-front-door | sessions/archive | projects/workspace | 3 |
| module-front-door | sessions/archive | sessions/assistant | 1 |
| module-front-door | sessions/archive | sessions/cards | 3 |
| module-front-door | sessions/archive | sessions/children | 2 |
| module-front-door | sessions/archive | sessions/context | 1 |
| module-front-door | sessions/archive | sessions/handoff | 2 |
| module-front-door | sessions/archive | sessions/worktree | 5 |
| module-front-door | sessions/archive | window | 2 |
| module-front-door | sessions/assistant | apps | 4 |
| module-front-door | sessions/assistant | base/kernel | 1 |
| module-front-door | sessions/assistant | machines | 1 |
| module-front-door | sessions/assistant | mcp | 3 |
| module-front-door | sessions/assistant | preferences | 1 |
| module-front-door | sessions/assistant | projects | 3 |
| module-front-door | sessions/assistant | sessions/archive | 3 |
| module-front-door | sessions/assistant | sessions/children | 4 |
| module-front-door | sessions/assistant | sessions/handoff | 1 |
| module-front-door | sessions/assistant | window | 1 |
| module-front-door | sessions/cards | base/kernel | 2 |
| module-front-door | sessions/cards | sessions/children | 1 |
| module-front-door | sessions/children | apps | 1 |
| module-front-door | sessions/children | base/kernel | 2 |
| module-front-door | sessions/children | mail | 1 |
| module-front-door | sessions/children | mcp | 1 |
| module-front-door | sessions/children | projects | 1 |
| module-front-door | sessions/children | sessions/assistant | 2 |
| module-front-door | sessions/children | sessions/cards | 1 |
| module-front-door | sessions/children | sessions/context | 1 |
| module-front-door | sessions/children | sessions/remote | 1 |
| module-front-door | sessions/children | sessions/worktree | 1 |
| module-front-door | sessions/children | window | 1 |
| module-front-door | sessions/context | assembly | 4 |
| module-front-door | sessions/context | base/kernel | 1 |
| module-front-door | sessions/context | mcp | 2 |
| module-front-door | sessions/handoff | base/kernel | 6 |
| module-front-door | sessions/handoff | mail | 2 |
| module-front-door | sessions/handoff | mcp | 1 |
| module-front-door | sessions/handoff | sessions/archive | 1 |
| module-front-door | sessions/handoff | sessions/cards | 2 |
| module-front-door | sessions/handoff | sessions/children | 2 |
| module-front-door | sessions/handoff | updates | 2 |
| module-front-door | sessions/remote | base/kernel | 8 |
| module-front-door | sessions/remote | machines | 1 |
| module-front-door | sessions/remote | mcp | 7 |
| module-front-door | sessions/remote | projects | 4 |
| module-front-door | sessions/remote | sessions/archive | 2 |
| module-front-door | sessions/remote | sessions/children | 8 |
| module-front-door | sessions/worktree | base/kernel | 3 |
| module-front-door | sessions/worktree | mcp | 3 |
| module-front-door | sessions/worktree | projects | 1 |
| module-front-door | sessions/worktree | projects/workspace | 7 |
| module-front-door | sessions/worktree | sessions/archive | 1 |
| module-front-door | sessions/worktree | sessions/children | 1 |
| module-front-door | terminal | base/kernel | 3 |
| module-front-door | terminal | updates | 2 |
| module-front-door | terminal | window | 1 |
| module-front-door | updates | base/kernel | 4 |
| module-front-door | updates | sessions/children | 1 |
| module-front-door | updates | terminal | 2 |
| module-front-door | usage | mcp | 1 |
| module-front-door | window | apps | 5 |
| module-front-door | window | assembly | 1 |
| module-front-door | window | base/kernel | 7 |
| module-front-door | window | mail | 3 |
| module-front-door | window | mcp | 2 |
| module-front-door | window | preferences | 2 |
| module-front-door | window | projects/workspace | 2 |
| module-front-door | window | sessions | 1 |
| module-front-door | window | sessions/archive | 1 |
| module-front-door | window | sessions/cards | 1 |
| module-front-door | window | terminal | 3 |
| module-front-door | window | updates | 3 |
| store-blind-to-modules | base/store | sessions/worktree | 1 |
| store-through-repositories | apps | base/store | 3 |
| store-through-repositories | machines | base/store | 2 |
| store-through-repositories | mail | base/store | 2 |
| store-through-repositories | preferences | base/store | 1 |
| store-through-repositories | sessions | base/store | 5 |
| store-through-repositories | sessions/assistant | base/store | 3 |
| store-through-repositories | sessions/cards | base/store | 1 |
| store-through-repositories | sessions/context | base/store | 1 |
| store-through-repositories | sessions/remote | base/store | 1 |
| store-through-repositories | updates | base/store | 1 |
| store-through-repositories | usage | base/store | 2 |
| sub-module-siblings | sessions/archive | sessions/assistant | 1 |
| sub-module-siblings | sessions/archive | sessions/cards | 3 |
| sub-module-siblings | sessions/archive | sessions/children | 2 |
| sub-module-siblings | sessions/archive | sessions/context | 1 |
| sub-module-siblings | sessions/archive | sessions/handoff | 2 |
| sub-module-siblings | sessions/archive | sessions/worktree | 5 |
| sub-module-siblings | sessions/assistant | sessions/archive | 3 |
| sub-module-siblings | sessions/assistant | sessions/children | 4 |
| sub-module-siblings | sessions/assistant | sessions/handoff | 1 |
| sub-module-siblings | sessions/cards | sessions/children | 1 |
| sub-module-siblings | sessions/children | sessions/assistant | 2 |
| sub-module-siblings | sessions/children | sessions/cards | 1 |
| sub-module-siblings | sessions/children | sessions/context | 1 |
| sub-module-siblings | sessions/children | sessions/remote | 1 |
| sub-module-siblings | sessions/children | sessions/worktree | 1 |
| sub-module-siblings | sessions/handoff | sessions/archive | 1 |
| sub-module-siblings | sessions/handoff | sessions/cards | 2 |
| sub-module-siblings | sessions/handoff | sessions/children | 2 |
| sub-module-siblings | sessions/remote | sessions/archive | 2 |
| sub-module-siblings | sessions/remote | sessions/children | 8 |
| sub-module-siblings | sessions/worktree | sessions/archive | 1 |
| sub-module-siblings | sessions/worktree | sessions/children | 1 |

## Cycles

The imports between modules that reach one another. Each module's port.ts is a node of its own: two modules using each
other's port is no cycle.

| From | To | Imports |
|---|---|---|
| apps | base/agents | 7 |
| apps | base/kernel | 21 |
| apps | base/lifecycle | 12 |
| apps | base/link | 7 |
| apps | base/os | 16 |
| apps | base/store | 8 |
| apps | base/transport | 1 |
| apps | machines | 1 |
| apps | mail | 2 |
| apps | mail port | 1 |
| apps | projects | 4 |
| apps | sessions | 5 |
| apps | window | 2 |
| assembly | apps | 17 |
| assembly | base/agents | 3 |
| assembly | base/kernel | 2 |
| assembly | base/lifecycle | 26 |
| assembly | base/link | 6 |
| assembly | base/os | 4 |
| assembly | base/store | 3 |
| assembly | base/transport | 3 |
| assembly | machines | 2 |
| assembly | mail | 5 |
| assembly | mail port | 1 |
| assembly | mcp | 12 |
| assembly | preferences | 4 |
| assembly | projects | 8 |
| assembly | sessions | 52 |
| assembly | terminal | 4 |
| assembly | updates | 12 |
| assembly | usage | 3 |
| assembly | window | 3 |
| base/agents | apps | 8 |
| base/agents | base/kernel | 55 |
| base/agents | base/lifecycle | 21 |
| base/agents | base/os | 44 |
| base/agents | base/transport | 5 |
| base/agents | mcp | 6 |
| base/agents | projects | 1 |
| base/kernel | apps | 1 |
| base/kernel | base/agents | 2 |
| base/kernel | base/lifecycle | 1 |
| base/kernel | base/os | 2 |
| base/lifecycle | base/agents | 2 |
| base/lifecycle | base/kernel | 4 |
| base/lifecycle | base/os | 28 |
| base/lifecycle | base/store | 3 |
| base/lifecycle | base/transport | 1 |
| base/lifecycle | updates | 1 |
| base/link | apps | 2 |
| base/link | base/agents | 2 |
| base/link | base/kernel | 18 |
| base/link | base/lifecycle | 5 |
| base/link | base/os | 6 |
| base/link | base/store | 6 |
| base/link | base/transport | 2 |
| base/link | machines | 4 |
| base/link | mail | 1 |
| base/link | preferences | 1 |
| base/link | projects | 1 |
| base/link | sessions | 1 |
| base/os | base/agents | 1 |
| base/os | base/kernel | 1 |
| base/os | base/lifecycle | 2 |
| base/store | base/kernel | 21 |
| base/store | base/os | 5 |
| base/store | sessions | 1 |
| base/transport | base/kernel | 4 |
| base/transport | base/lifecycle | 4 |
| base/transport | window | 1 |
| machines | base/agents | 1 |
| machines | base/kernel | 7 |
| machines | base/lifecycle | 4 |
| machines | base/link | 20 |
| machines | base/os | 2 |
| machines | base/store | 2 |
| machines | mail | 1 |
| machines | projects | 1 |
| machines | sessions | 2 |
| mail | apps | 2 |
| mail | assembly | 1 |
| mail | base/agents | 3 |
| mail | base/kernel | 26 |
| mail | base/link | 3 |
| mail | base/store | 17 |
| mail | mail port | 14 |
| mail | sessions | 11 |
| mail port | base/kernel | 1 |
| mail port | base/store | 1 |
| mcp | apps | 31 |
| mcp | base/agents | 10 |
| mcp | base/kernel | 90 |
| mcp | base/lifecycle | 4 |
| mcp | base/link | 1 |
| mcp | base/store | 1 |
| mcp | machines | 2 |
| mcp | mail | 8 |
| mcp | mail port | 6 |
| mcp | preferences | 3 |
| mcp | projects | 8 |
| mcp | sessions | 26 |
| mcp | updates | 1 |
| mcp | usage | 1 |
| preferences | base/agents | 2 |
| preferences | base/kernel | 3 |
| preferences | base/link | 1 |
| preferences | base/os | 2 |
| preferences | base/store | 1 |
| preferences | sessions | 4 |
| preferences | window | 1 |
| projects | apps | 2 |
| projects | base/agents | 5 |
| projects | base/kernel | 20 |
| projects | base/lifecycle | 5 |
| projects | base/link | 1 |
| projects | base/os | 29 |
| projects | base/store | 2 |
| projects | sessions | 7 |
| projects | window | 1 |
| sessions | apps | 17 |
| sessions | base/agents | 43 |
| sessions | base/kernel | 49 |
| sessions | base/lifecycle | 28 |
| sessions | base/link | 4 |
| sessions | base/os | 12 |
| sessions | base/store | 28 |
| sessions | machines | 2 |
| sessions | mail | 12 |
| sessions | preferences | 2 |
| sessions | projects | 29 |
| sessions | updates | 4 |
| sessions | usage | 4 |
| sessions | window | 2 |
| terminal | base/kernel | 3 |
| terminal | base/lifecycle | 2 |
| terminal | base/os | 9 |
| terminal | updates | 2 |
| updates | base/agents | 2 |
| updates | base/kernel | 4 |
| updates | base/lifecycle | 4 |
| updates | base/os | 6 |
| updates | base/store | 1 |
| updates | base/transport | 3 |
| updates | sessions | 1 |
| usage | base/agents | 2 |
| usage | base/store | 3 |
| window | apps | 5 |
| window | assembly | 1 |
| window | base/agents | 2 |
| window | base/kernel | 7 |
| window | base/lifecycle | 2 |
| window | base/link | 1 |
| window | base/transport | 5 |
| window | mail | 3 |
| window | mcp | 2 |
| window | preferences | 2 |
| window | projects | 2 |
| window | sessions | 3 |
| window | terminal | 3 |
| window | updates | 3 |
