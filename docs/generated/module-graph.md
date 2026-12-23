# Imports between the host's modules

Generated from `tooling/modules.js` by `pnpm docs:modules`; do not edit by hand. The module rules are in
[architecture.md](../architecture.md) §2. A test fails while this file is stale, on an import or cycle row between two
modules main has none of, and on a finding new or grown past main's.
The window layer owns each method's declared rights; the judging is the transport's.

## Imports

| From | To | Imports |
|---|---|---|
| assembly | base/agents | 3 |
| assembly | base/kernel | 4 |
| assembly | base/lifecycle | 22 |
| assembly | base/link | 1 |
| assembly | base/os | 5 |
| assembly | base/store | 3 |
| assembly | base/transport | 5 |
| assembly | machines | 1 |
| assembly | mail | 1 |
| assembly | mcp | 3 |
| assembly | miniapps/hooks | 1 |
| assembly | miniapps/main | 1 |
| assembly | preferences | 1 |
| assembly | projects | 1 |
| assembly | sessions | 2 |
| assembly | terminal | 2 |
| assembly | updates | 1 |
| assembly | usage | 1 |
| assembly | window | 1 |
| base/agents | base/kernel | 59 |
| base/agents | base/lifecycle | 22 |
| base/agents | base/os | 48 |
| base/agents | base/transport | 4 |
| base/kernel | base/agents | 2 |
| base/kernel | base/lifecycle | 1 |
| base/kernel | base/os | 2 |
| base/lifecycle | base/agents | 2 |
| base/lifecycle | base/kernel | 5 |
| base/lifecycle | base/os | 34 |
| base/lifecycle | base/store | 3 |
| base/lifecycle | base/transport | 1 |
| base/link | base/kernel | 25 |
| base/link | base/lifecycle | 3 |
| base/link | base/os | 6 |
| base/link | base/store | 4 |
| base/link | base/transport | 2 |
| base/os | base/agents | 2 |
| base/os | base/kernel | 8 |
| base/os | base/lifecycle | 6 |
| base/store | base/kernel | 34 |
| base/store | base/os | 5 |
| base/transport | base/kernel | 7 |
| base/transport | base/lifecycle | 4 |
| machines | base/kernel | 11 |
| machines | base/lifecycle | 5 |
| machines | base/link | 36 |
| machines | base/os | 2 |
| machines | base/store | 1 |
| machines | base/transport | 2 |
| machines | mail | 2 |
| machines | miniapps/main | 1 |
| machines | preferences | 2 |
| machines | sessions | 2 |
| machines | sessions/remote | 1 |
| machines | window | 1 |
| mail | base/agents | 3 |
| mail | base/kernel | 38 |
| mail | base/link | 7 |
| mail | base/store | 20 |
| mail | base/transport | 1 |
| mail | miniapps/main | 2 |
| mail | projects | 1 |
| mail | sessions | 2 |
| mail | sessions/context | 1 |
| mail | sessions/remote | 1 |
| mail | window | 1 |
| mcp | base/agents | 22 |
| mcp | base/kernel | 106 |
| mcp | base/lifecycle | 5 |
| mcp | base/link | 1 |
| mcp | base/store | 1 |
| mcp | base/transport | 2 |
| mcp | machines | 2 |
| mcp | mail | 8 |
| mcp | miniapps/main | 7 |
| mcp | preferences | 4 |
| mcp | projects | 7 |
| mcp | sessions | 12 |
| mcp | sessions/archive | 7 |
| mcp | sessions/assistant | 3 |
| mcp | sessions/context | 1 |
| mcp | sessions/handoff | 2 |
| mcp | updates | 2 |
| mcp | usage | 1 |
| miniapps/hooks | base/lifecycle | 1 |
| miniapps/hooks | miniapps/main | 1 |
| miniapps/hooks | miniapps/used-in | 1 |
| miniapps/hooks | sessions | 3 |
| miniapps/main | base/agents | 10 |
| miniapps/main | base/kernel | 37 |
| miniapps/main | base/lifecycle | 10 |
| miniapps/main | base/link | 18 |
| miniapps/main | base/os | 26 |
| miniapps/main | base/store | 7 |
| miniapps/main | base/transport | 6 |
| miniapps/main | mail | 3 |
| miniapps/main | miniapps/resources | 7 |
| miniapps/main | miniapps/used-in | 4 |
| miniapps/main | projects | 5 |
| miniapps/main | projects/workspace | 2 |
| miniapps/main | sessions | 2 |
| miniapps/main | window | 2 |
| miniapps/resources | miniapps/used-in | 2 |
| miniapps/used-in | base/kernel | 2 |
| miniapps/used-in | base/store | 1 |
| preferences | base/agents | 1 |
| preferences | base/kernel | 6 |
| preferences | base/link | 2 |
| preferences | base/os | 2 |
| preferences | base/store | 1 |
| preferences | base/transport | 1 |
| preferences | machines | 1 |
| preferences | sessions | 1 |
| preferences | window | 2 |
| projects | base/kernel | 19 |
| projects | base/lifecycle | 3 |
| projects | base/link | 1 |
| projects | base/os | 20 |
| projects | base/store | 1 |
| projects | miniapps/main | 1 |
| projects | projects/workspace | 5 |
| projects | sessions | 4 |
| projects | sessions/cards | 1 |
| projects | terminal | 1 |
| projects | window | 3 |
| projects/workspace | base/agents | 1 |
| projects/workspace | base/kernel | 2 |
| projects/workspace | base/link | 1 |
| projects/workspace | base/os | 10 |
| projects/workspace | base/store | 1 |
| projects/workspace | projects | 1 |
| projects/workspace | window | 1 |
| sessions | base/agents | 27 |
| sessions | base/kernel | 40 |
| sessions | base/lifecycle | 19 |
| sessions | base/link | 4 |
| sessions | base/os | 13 |
| sessions | base/store | 4 |
| sessions | base/transport | 4 |
| sessions | mail | 3 |
| sessions | miniapps/main | 4 |
| sessions | preferences | 1 |
| sessions | projects | 2 |
| sessions | projects/workspace | 1 |
| sessions | sessions/archive | 7 |
| sessions | sessions/assistant | 7 |
| sessions | sessions/cards | 10 |
| sessions | sessions/children | 5 |
| sessions | sessions/context | 10 |
| sessions | sessions/handoff | 7 |
| sessions | sessions/remote | 6 |
| sessions | sessions/worktree | 7 |
| sessions | updates | 4 |
| sessions | usage | 1 |
| sessions | window | 3 |
| sessions/archive | base/kernel | 11 |
| sessions/archive | base/lifecycle | 1 |
| sessions/archive | base/link | 1 |
| sessions/archive | base/os | 4 |
| sessions/archive | base/store | 1 |
| sessions/archive | miniapps/main | 1 |
| sessions/archive | sessions | 20 |
| sessions/archive | window | 5 |
| sessions/assistant | base/agents | 1 |
| sessions/assistant | base/kernel | 3 |
| sessions/assistant | base/lifecycle | 1 |
| sessions/assistant | base/link | 1 |
| sessions/assistant | base/store | 1 |
| sessions/assistant | mcp | 2 |
| sessions/assistant | miniapps/main | 1 |
| sessions/assistant | sessions | 14 |
| sessions/assistant | window | 1 |
| sessions/cards | base/kernel | 2 |
| sessions/cards | base/lifecycle | 1 |
| sessions/cards | base/link | 1 |
| sessions/cards | sessions | 6 |
| sessions/cards | window | 1 |
| sessions/children | base/kernel | 1 |
| sessions/children | base/lifecycle | 1 |
| sessions/children | base/os | 3 |
| sessions/children | sessions | 21 |
| sessions/context | base/kernel | 4 |
| sessions/context | base/lifecycle | 3 |
| sessions/context | base/link | 1 |
| sessions/context | base/store | 1 |
| sessions/context | sessions | 9 |
| sessions/context | window | 1 |
| sessions/handoff | base/agents | 1 |
| sessions/handoff | base/kernel | 4 |
| sessions/handoff | base/lifecycle | 3 |
| sessions/handoff | base/link | 1 |
| sessions/handoff | mail | 1 |
| sessions/handoff | sessions | 24 |
| sessions/handoff | window | 1 |
| sessions/remote | base/kernel | 13 |
| sessions/remote | base/lifecycle | 1 |
| sessions/remote | base/link | 3 |
| sessions/remote | projects | 2 |
| sessions/remote | sessions | 31 |
| sessions/remote | window | 1 |
| sessions/worktree | base/kernel | 3 |
| sessions/worktree | base/lifecycle | 5 |
| sessions/worktree | base/link | 1 |
| sessions/worktree | base/os | 9 |
| sessions/worktree | sessions | 10 |
| sessions/worktree | window | 1 |
| terminal | base/kernel | 4 |
| terminal | base/lifecycle | 2 |
| terminal | base/link | 1 |
| terminal | base/os | 14 |
| terminal | projects | 1 |
| terminal | updates | 2 |
| terminal | window | 1 |
| updates | base/agents | 6 |
| updates | base/kernel | 11 |
| updates | base/lifecycle | 8 |
| updates | base/link | 1 |
| updates | base/os | 13 |
| updates | base/store | 2 |
| updates | base/transport | 1 |
| updates | machines | 1 |
| updates | sessions | 1 |
| updates | sessions/cards | 1 |
| updates | window | 1 |
| usage | base/agents | 3 |
| usage | base/kernel | 5 |
| usage | base/link | 1 |
| usage | base/store | 4 |
| usage | sessions | 1 |
| usage | window | 1 |
| window | base/agents | 6 |
| window | base/kernel | 8 |
| window | base/lifecycle | 9 |
| window | base/link | 7 |
| window | base/os | 1 |
| window | base/store | 1 |
| window | base/transport | 11 |
| window | machines | 2 |
| window | mail | 2 |
| window | mcp | 1 |
| window | miniapps/main | 2 |
| window | miniapps/used-in | 1 |
| window | preferences | 3 |
| window | projects | 2 |
| window | sessions | 4 |
| window | sessions/archive | 1 |
| window | sessions/cards | 1 |
| window | terminal | 2 |
| window | updates | 2 |
| window | usage | 2 |

## Findings

| Rule | From | To | Imports |
|---|---|---|---|
| module-front-door | (none) | window | 8 |
| module-front-door | assembly | mcp | 3 |
| module-front-door | assembly | window | 1 |
| module-front-door | base/agents | mcp | 19 |
| module-front-door | base/agents | window | 1 |
| module-front-door | base/kernel | mcp | 1 |
| module-front-door | base/link | window | 7 |
| module-front-door | base/transport | mcp | 2 |
| module-front-door | base/transport | window | 5 |
| module-front-door | machines | window | 1 |
| module-front-door | mail | mcp | 2 |
| module-front-door | mail | window | 1 |
| module-front-door | miniapps/main | assembly | 1 |
| module-front-door | miniapps/main | mcp | 4 |
| module-front-door | miniapps/main | window | 6 |
| module-front-door | preferences | mcp | 1 |
| module-front-door | preferences | window | 3 |
| module-front-door | projects | mcp | 1 |
| module-front-door | projects | window | 3 |
| module-front-door | projects/workspace | window | 1 |
| module-front-door | sessions | mcp | 24 |
| module-front-door | sessions | window | 53 |
| module-front-door | sessions/archive | window | 5 |
| module-front-door | sessions/assistant | mcp | 3 |
| module-front-door | sessions/assistant | window | 2 |
| module-front-door | sessions/cards | window | 1 |
| module-front-door | sessions/context | mcp | 2 |
| module-front-door | sessions/context | window | 2 |
| module-front-door | sessions/handoff | mcp | 1 |
| module-front-door | sessions/handoff | window | 1 |
| module-front-door | sessions/remote | mcp | 7 |
| module-front-door | sessions/remote | window | 1 |
| module-front-door | sessions/worktree | mcp | 3 |
| module-front-door | sessions/worktree | window | 2 |
| module-front-door | terminal | window | 2 |
| module-front-door | updates | window | 1 |
| module-front-door | usage | mcp | 1 |
| module-front-door | usage | window | 1 |
| module-front-door | window | mcp | 3 |

## Cycles

The imports between modules that reach one another. Each module's port.ts is a node of its own: two modules using each
other's port is no cycle.

| From | To | Imports |
|---|---|---|
| base/agents | base/kernel | 59 |
| base/agents | base/lifecycle | 22 |
| base/agents | base/os | 48 |
| base/agents | base/transport | 4 |
| base/kernel | base/agents | 2 |
| base/kernel | base/lifecycle | 1 |
| base/kernel | base/os | 2 |
| base/lifecycle | base/agents | 2 |
| base/lifecycle | base/kernel | 5 |
| base/lifecycle | base/os | 34 |
| base/lifecycle | base/store | 3 |
| base/lifecycle | base/transport | 1 |
| base/os | base/agents | 2 |
| base/os | base/kernel | 8 |
| base/os | base/lifecycle | 6 |
| base/store | base/kernel | 34 |
| base/store | base/os | 5 |
| base/transport | base/kernel | 7 |
| base/transport | base/lifecycle | 4 |
| machines | machines port | 2 |
| machines | mail port | 2 |
| machines | miniapps/main port | 1 |
| machines | preferences port | 2 |
| machines | sessions | 1 |
| machines | sessions port | 2 |
| machines | window | 1 |
| machines port | machines | 4 |
| mail | mail port | 18 |
| mail | miniapps/main port | 2 |
| mail | projects port | 1 |
| mail | sessions port | 2 |
| mail | sessions/context port | 1 |
| mail | sessions/remote port | 1 |
| mail | window | 1 |
| mail port | mail | 16 |
| mcp | machines port | 2 |
| mcp | mail port | 8 |
| mcp | miniapps/main port | 7 |
| mcp | preferences port | 4 |
| mcp | projects port | 7 |
| mcp | sessions | 6 |
| mcp | sessions port | 12 |
| mcp | sessions/archive port | 1 |
| mcp | sessions/assistant port | 3 |
| mcp | sessions/context port | 1 |
| mcp | sessions/handoff port | 2 |
| mcp | updates port | 2 |
| mcp | usage | 1 |
| miniapps/main | mail port | 3 |
| miniapps/main | miniapps/main port | 3 |
| miniapps/main | projects port | 5 |
| miniapps/main | projects/workspace port | 2 |
| miniapps/main | sessions port | 2 |
| miniapps/main | window | 2 |
| miniapps/main port | miniapps/main | 26 |
| miniapps/resources | miniapps/resources port | 3 |
| miniapps/resources port | miniapps/resources | 5 |
| miniapps/used-in | miniapps/used-in port | 2 |
| miniapps/used-in port | miniapps/used-in | 1 |
| preferences | machines port | 1 |
| preferences | preferences port | 1 |
| preferences | sessions port | 1 |
| preferences | window | 2 |
| preferences port | preferences | 5 |
| projects | miniapps/main port | 1 |
| projects | projects port | 3 |
| projects | projects/workspace port | 3 |
| projects | sessions | 1 |
| projects | sessions port | 4 |
| projects | terminal | 1 |
| projects | window | 4 |
| projects port | projects | 9 |
| projects port | projects/workspace port | 1 |
| projects/workspace port | projects | 2 |
| sessions | mail port | 4 |
| sessions | mcp | 2 |
| sessions | miniapps/main port | 6 |
| sessions | preferences port | 1 |
| sessions | projects port | 4 |
| sessions | projects/workspace port | 1 |
| sessions | sessions port | 23 |
| sessions | sessions/archive port | 6 |
| sessions | sessions/assistant port | 7 |
| sessions | sessions/cards port | 10 |
| sessions | sessions/children port | 5 |
| sessions | sessions/context port | 10 |
| sessions | sessions/handoff port | 8 |
| sessions | sessions/remote port | 6 |
| sessions | sessions/worktree port | 6 |
| sessions | updates port | 4 |
| sessions | usage port | 1 |
| sessions | window | 13 |
| sessions port | sessions | 24 |
| sessions/archive port | sessions | 7 |
| sessions/archive port | window | 1 |
| sessions/assistant port | sessions | 3 |
| sessions/cards port | sessions | 4 |
| sessions/children port | sessions | 5 |
| sessions/context port | sessions | 10 |
| sessions/handoff port | sessions | 6 |
| sessions/remote port | sessions | 8 |
| sessions/worktree port | sessions | 3 |
| terminal | projects port | 1 |
| terminal | terminal port | 1 |
| terminal | updates port | 2 |
| terminal | window | 1 |
| terminal port | terminal | 5 |
| updates | machines port | 1 |
| updates | sessions | 1 |
| updates | sessions port | 1 |
| updates | updates port | 1 |
| updates | window | 1 |
| updates port | updates | 8 |
| usage | sessions port | 1 |
| usage | usage port | 2 |
| usage | window | 1 |
| usage port | usage | 3 |
| window | machines | 1 |
| window | machines port | 1 |
| window | mail | 1 |
| window | mail port | 1 |
| window | mcp | 1 |
| window | miniapps/main | 1 |
| window | miniapps/main port | 1 |
| window | preferences | 1 |
| window | preferences port | 2 |
| window | projects | 1 |
| window | projects port | 1 |
| window | sessions | 3 |
| window | sessions port | 3 |
| window | terminal | 2 |
| window | updates | 1 |
| window | updates port | 1 |
| window | usage | 1 |
| window | usage port | 1 |
