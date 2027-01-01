# UX writing: the words on screen

The rules for every string on screen. How the screen looks is [design-system.md](design-system.md).

## 1. Rules

### 1.1 Say only what the person can act on or would want to know

A state that needs nothing from the person is not announced: a line that stands on screen takes attention from what does need it. Sleep is not shown; waking, and a wake that failed, are.

### 1.2 Sentence case

Labels, headings, menu items and tooltips capitalize the first word and proper names only: "New session".

### 1.3 A button says what it does, as a verb

The label is the action, in as few words as say it fully, and names the consequence when it is not the obvious one. An icon button's label is its tooltip and its accessible name, with the shortcut or a consequence that is not obvious in parentheses: "Close terminal (the shell exits)".

### 1.4 "…" when another step follows

A label ends in "…" (the single character, never "...") when pressing it opens a dialog or asks for more before anything happens. The same character ends a label that changes while work is in progress: "Deleting…".

### 1.5 An error says what happened, why, and what to do

"Could not <verb> <what>: <reason>", with a way to try again where there is one. A list that could not be read says so (`LoadFailed`) and is never drawn as empty.

### 1.6 An empty state says there is nothing, and how to get something

"No projects yet." then "Start with Add project below." Short where the next step is plain: "No results".

### 1.7 Counts and times

Digits, pluralized by the count: "3 background tasks running". More of the same is "· N more", and parts of one line are joined by " · ". Formats come from `app/format.ts`, in English whatever the system's language. A duration inside a sentence is in full words ("within 20 seconds", the host's `durationText`); compact units are for a label or a log line.

### 1.8 Tool, machine and product names

A tool is named as its maker names it, from the adapter's label ("Claude Code", never "Claude" alone for the tool). A linked machine is named by the name the person gave it. The product is "Centralu", never "the app", used where the person needs to know who did something.

What runs inside Centralu is a "mini app", never "app" alone: "Mini apps" at the start of a label, "mini app" inside a sentence. A named one goes by its name, with "mini app" beside it where the name alone could be taken for something else: `the mini app "Memory"`. "App" stays for another product's: "the Claude desktop app". What an agent reads follows [agent-interface.md](agent-interface.md).

### 1.9 No internal words on screen unless the person needs them

Words for how Centralu is built (host, keeper, swap, sidecar, RPC, adapter, manifest, bridge, MCP, a tool's name such as `update_centralu`) stay off the screen; say what the person sees.

### 1.10 Tooltips are short

A phrase that names what a control does, or adds the one thing the label could not hold.
The tooltip of a mark that stands for a fact says the reason and the way out in at most three short sentences.

### 1.11 A confirmation asks, says what follows, and repeats the verb

"Archive this session?" then "Archive". In place, Cancel comes first, then the action. What is lost is said in the danger ink.

### 1.12 One state, one wording

A state the person has to recognize reads the same everywhere it is shown: the sidebar's tooltip and the note above the composer (`turnStopLabel`). The Inbox, the capsule's peek and the desktop notification say it as one sentence that starts with the session's name (`inboxLine`).

### 1.13 Voice

"you" and "your" where the person is the subject: "Needs your answer". No "please", no exclamation marks, no "we".

### 1.14 One event, one message

An event leaves one line, never a second that repeats it. A process Centralu restarted by itself is never silent: the conversation gets one line saying so. A line about Centralu's own housekeeping is marked for Centralu and starts folded. UNGUARDED.

## 2. When a string is added

A new string follows sections 1 and 3, and copies the nearest existing string that does.

## 3. Decided

| Question | Decision | Example |
|---|---|---|
| Tone | Plain and brief: say what is and what to do, no warmth, no jokes | "Nothing waiting" |
| Addressing the person | "you" where the person is the subject, impersonal elsewhere | "Nothing restarts until you apply it." |
| How much an error explains | What failed, a plain reason and the next step; the raw reason behind "Details". Never "Something went wrong" | "Could not read this mini app's runs: its record file is missing. Details" |
| Periods | None on a label, a tooltip or a single-line hint; one when there are two sentences or more | "Switch branch" |
| Spelling and formats | American throughout | "Customize…", "3:42 PM" |
| This computer | "This computer" everywhere | "Usage on this computer" |
| Trash and archive | "the Trash" for the OS's; "archive" for Centralu's, never "trash" (`guard/archive-wording`) | "Chat history stays in Centralu's session archive" |
| Labels that open a place | A toggle that opens a panel may be its noun; an action is a verb | "Runs" (toggle); "Open in VS Code" (action) |
| One word per state | The state label on marks and cards; a sentence with the session's name in the capsule's peek | "Awaiting approval"; "api asks for approval" |
| Mini app or app | "Mini app" for what runs inside Centralu, "Centralu" for Centralu itself; "app" only for another product's | "No mini apps yet." |
| Language | English only; Korean appears only in what the person and the agents write | |
| Internal words | Never on screen; say what the person sees | "Centralu is reconnecting — nothing can start until it is back" |
