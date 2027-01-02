# Documentation

Which document to read before a change is in [AGENTS.md](../AGENTS.md) ("Before you change …"). The documents:
[README.md](../README.md), [install.md](install.md), [CONTRIBUTING.md](../CONTRIBUTING.md), [AGENTS.md](../AGENTS.md),
[SECURITY.md](../SECURITY.md); in this folder [security.md](security.md), [security-known-gaps.md](security-known-gaps.md),
[compatibility.md](compatibility.md), [programs.md](programs.md), [own-agents.md](own-agents.md), [architecture.md](architecture.md),
[domain-model.md](domain-model.md), [design-system.md](design-system.md), [ux-writing.md](ux-writing.md), [themes.md](themes.md),
[usability.md](usability.md), [agent-interface.md](agent-interface.md), [releasing.md](releasing.md),
[code-signing-policy.md](code-signing-policy.md), [commit-conventions.md](commit-conventions.md) and
[theme.schema.json](theme.schema.json).

## Writing these

- A document holds rules and procedures only: a rule in one or two sentences, a procedure as numbered steps. No values
  the code holds, no history, no explanation of how code works, no plans, no measurements.
- **One fact, one home.** Link to the document that holds a fact instead of repeating it.
- A rule a test or lint enforces names its guard. A rule carries its reasoning only where it is not obvious.
- Change a document **in the same pull request as the code.** If the document and the code disagree, the document is
  wrong.
- English only, American spelling, plain short sentences.
- A reference to a section (`<doc>.md §n`, `<doc>.md "Heading"`, a link with an anchor) must name one that exists:
  `tooling/doc-refs.test.ts` fails otherwise. Before cutting a section, search the repository for references to it.

## Generated documents

Written by a script from the code; a test fails when one is behind. Edit the source, never the file:
[generated/schema.md](generated/schema.md) (`pnpm docs:schema`), [generated/method-rights.md](generated/method-rights.md)
(`pnpm docs:rights`), [generated/module-graph.md](generated/module-graph.md) (`pnpm docs:modules`), [reuse-index.md](reuse-index.md)
(`pnpm quality --reuse-index`) and [design-system/catalog.md](design-system/catalog.md) (`pnpm docs:design`).
