# Usability: how the screen is judged

What makes a screen in Centralu good enough, how a task's cost is measured, and what a pull request that changes
the screen has to show.

## Goal

**The fewest operations and decisions for a task, usable from the first day by people who are not developers.** A
task has to be findable by looking, and cheap once found. Speed for someone who already knows the keys comes after
that, never instead of it.

## Principles

| Principle | Rule |
|---|---|
| **Judge the discoverable path** | A task is judged by the path whose every step is visible on screen ([Discoverable paths first](#discoverable-paths-first)). A shortcut is an expert extra, reported apart and never the evidence that a task is cheap |
| **The field that takes the next keystroke has the keyboard** | After creating a session, switching to one, or opening a form whose next step is typing, the caret is already in the field. A missing focus costs a hand move and a click every time, and tests that use `fill()` do not see it |
| **Keys never misfire during IME composition** | Enter that finishes a Korean, Japanese or Chinese syllable, and Esc that cancels one, belong to the input method. Every handler acting on Enter, Esc, arrows or Tab where text can be typed goes through `composingKey` (`packages/ui/src/app/keys.ts`) |
| **A key acts only on what the person had before them** | A letter meant for a text box is never a shortcut: a handler of single keys asks `isTyping` (`packages/ui/src/app/keys.ts`), which also covers a box that left while it was typed in. An answer key pressed less than half a second after something that took another's place by itself was drawn does nothing (`useAnswerGuard`), and neither does one for any request in the Inbox just after its lines changed, or as it opens with a request that came less than half a second before (`useRowsSettled`) |
| **Hover explanations stay readable during an answer** | A custom tooltip stays open while streamed messages and usage updates arrive. A scroll dismisses it only when the scrolled element contains its anchor, or the window scrolls; one on what has the focus moves along instead, since the focus itself scrolls there |
| **Entry points where the person already is** | Put an action on the row or panel it changes rather than in a distant menu, and keep it visible rather than shown only on hover (Fitts's law) |
| **Fewer choices per step** | A sensible default that needs no dialog beats a dialog of defaults; a menu with fewer items beats one with more (Hick–Hyman law) |

## Discoverable paths first

Every path of a task is tagged with its **access**:

- `discoverable`: everything the path needs is visible (buttons, menus, rows, a hint printed on screen), used by mouse
  or by keyboard on what the screen shows (Tab, Enter on a focused control, typing into the field with the caret).
  Only these paths count toward the headline numbers, the budgets and the baseline.
- `shortcut`: needs something the screen does not show (⌘K, a chord, a single-letter key). Reported in the expert
  section only.

Every task has a discoverable path, or a pending entry saying it has none: that gap is the finding. Write the shortcut
path beside it when one exists.

## Process

A pull request that adds or changes something on screen:

1. **Adds or updates its task scenarios** (`e2e/ux/*.task.ts`): the discoverable path, and the shortcut path beside it
   when one exists. A task a person does often gets one.
2. **Attaches discoverable before/after numbers** from `pnpm ux:report --compare <before> <after>` in the PR's
   **Usability** field, or says `n/a` when nothing on screen changed.
3. **Follows [Budgets](#budgets)** for every budget the numbers move.

## `pnpm ux`

| Need | Run |
|---|---|
| The suite, with the table and `test-results/ux-report.json` | `pnpm ux` |
| One task | `pnpm ux -g <task id>` |
| Compare with the baseline as it runs | `UX_BASELINE=e2e/ux/baseline.json pnpm ux` |
| A report as a table, or two side by side | `pnpm ux:report <report.json>`, `pnpm ux:report --compare <before.json> <after.json>` |

A task is priced by the Keystroke-Level Model with Fitts's law for every pointing; the operators, their values and the
placement of mental steps are in `e2e/ux/klm.ts`. Waits are counted and timed but not added to a task's time.
`pnpm ux` runs in the desktop app's engine for the platform (`e2e/ux/engine.ts`; `E2E_BROWSER` picks one) and takes
the machine's e2e lock. The baseline is WebKit on Linux, so a comparison from Windows crosses engines. CI's `ux tasks`
job runs it on every full run and fails a task over its budget.

## Writing a task

- A task is a `uxTask` in `e2e/ux/*.task.ts` with a start state, a `run` and a checked `goal`.
- Everything in `run` goes through the recorder `u` (`e2e/ux/recorder.ts`), never `page` or a locator directly, or it
  goes uncounted.
- What the recorder cannot tell by looking, the task says: a click's `role` (`command` or `argument`), a string's kind
  (`constant` or `variable`), a step that `continues` the one before it.
- A task the suite cannot run yet, or one with no discoverable path, is a `uxPending` with what it waits on. The pull
  request that lands the feature replaces it with a `uxTask`.
- Only a discoverable path takes a `budget`; the types refuse one on a shortcut path (`e2e/ux/task.ts`).

## Budgets

A discoverable path declares upper bounds (`operators`, any of `K P B H M`, `seconds`, `travelPx`); a run over any of
them fails CI's `ux tasks` job.

1. If a change makes a task cost more on purpose, raise the budget in the same pull request and say why in its
   description.
2. If a change makes a task cheaper, lower the budget so the gain is kept.
3. When the numbers move, update `e2e/ux/baseline.json` from the CI run's `ux-report` artifact.

## Memory budget

What Centralu itself holds in memory, the person's agents and installed mini apps aside, is part of what it costs.
`pnpm perf:memory` fails a run when a step's median is over its budget. The budgets, steps, run count and viewport are
`MEMORY_BUDGET` in `e2e/memory-budget.ts`; a run with other steps, runs or viewport, or with `--no-blur`, prints its
numbers and is not judged. The settled budget is the owner's to set.
