# Themes and pages: how the look is chosen, and how to write one

A **theme** is a set of values for the screen's tokens (`packages/ui/src/styles/index.css`) for one side, dark or light. A **page** changes how any part of Centralu looks, on top of the theme: sizes, fonts, colors, what is hidden, in which order parts stand. Both are HTML files that the person, an editor or an agent writes. This is new and may still change.

## Choosing

- Settings → Appearance has one list of themes, the presets and then the person's own, and one list of pages. One theme and one page are on together; the page comes after the theme.
- Picking a theme sets the side (`themeMode`) and that side's theme (`themeDark` or `themeLight` in `UiPreferences`); the other side keeps its last theme. `pages` holds the names of the pages that are on, in the order they apply: the last one counts. Settings and the tool put one on at a time.
- Centralu never follows the OS: Dark is the default, and nothing switches it behind the person's back.
- A name without a file shows Centralu's own: that side's preset, or no page.
- No theme of ours colors the signal for decoration: `ink-signal` is reserved for what waits on the person.

## Files

Each theme or page is one file, `<data>/pages/<name>.html`. **The file is the truth**: the settings hold only its name, and no copy of it is kept anywhere that is read after the first frame.

```html
<title>Paper</title>
<meta name="color-scheme" content="light">
<style>
  :root { --color-surface-floor: #fafafa; --color-ink: #1a1a1a }
</style>
```

- `<title>` is the name shown; without it the file's name is. With `<meta name="color-scheme">` the file is a theme for that side; without, it is a page.
- **Write only what changes.** A theme starts from the preset of its side.
- **One reader.** `readPage` (`packages/protocol/src/theme.ts`) takes `<style>`, `<title>` and that `<meta>` out of the text; the host and the window use the same one. Everything else is left out: a file holds no code.
- **Names of parts.** A style names a part of the screen by its element (`session-row`) and what it shows by an attribute (`[state=waiting]`). Every name is in `packages/protocol/src/page-names/`, and a name enters the list only with the test that draws it. Our class names are not for files: they change.
- **Mistakes never stop Centralu.** The browser skips a declaration it cannot use, but takes any text for a variable, so a variable of ours whose value does not fit is taken out when the file is put on (`packages/ui/src/page/takes.ts`), and ours shows. What in a file does nothing is said with its line, in Settings and to the agent that wrote it (`packages/ui/src/page/unused.ts`).
- **Saved is shown.** The host watches the folder while a name that is not one of ours is chosen, and only then, also when the folder is made anew; a save reaches every open window (`pages_changed`).
- A removed file goes to `.removed` in that folder. A page is a file in the folder.
- **From before the files.** At the first start with this build each theme file of the old format and the text settings a person had changed become files in the folder, and the page with the text is put on. The old files and values stay where they are. No file that is there is written over. `pages` is written once all of it is there, and is the sign that it was done; a start that could not finish leaves it to the next one.

## The urgency order

In dark, brightness is urgency; stated so that it also holds in light, **contrast is urgency**. On every surface text is read on, the inks must stand out in this order:

`ink-signal` > `ink` > `ink-muted` > `ink-faint`

Every preset is checked (`packages/ui/src/app/theme.test.ts`). A theme file is the person's and is not checked; the guide an agent reads tells it the order. A session's state is drawn with these inks, with no hue.

## The red of a button that destroys

`--danger-fill` and its hover are set by the presets and are not among the tokens the guide names: the text on them is always white. White reads at 4.5:1 or more on both, in every preset (`presetTests` in `e2e/fixtures/theme.ts`), and the fill stands at 3:1 or more off every reading surface in the high-contrast presets. `danger` stays the ink of a failure or a loss said in words.

## The lines

- Three tokens draw every edge: `line` (the hairline), `line-chrome` (the window chrome's line) and `line-strong` (what has to read). On the floor, the sidebar and a raised surface, `line-strong` is stronger than `line-chrome`, which is stronger than `line`, strictly, and `line` is at least 1.1:1, below which a line is lost.
- The high-contrast presets keep every line and frame edge at 3:1 or more, and every ink at 4.5:1 or more, on every reading surface. `e2e/fixtures/theme.ts` checks every preset.
- `line-panel`, `line-answering` and `line-bubble-mine` are the conversation's frames, each a color the theme sets. `THEME_TOKENS` says which token each of them, and `line-chrome`, is set together with; the guide tells an author.
- No border is a part of a color: a border, divider, ring or outline with an opacity on a color token fails `tooling/styles.test.ts`.

## How it is applied

- `packages/ui/src/app/theme.ts` puts the preset's name on `<html>` and each `<style>` of the theme, then of the page, into `document.adoptedStyleSheets`: they come after every sheet of ours and stand in no layer, so a file wins without `!important`. Nothing is done when the look did not change, and nothing runs while it stands.
- The look last shown is cached and applied before the first frame, and an inline script in `index.html` paints its floor before any stylesheet, so a light theme never opens with a dark flash. The desktop CSP allows that script by its hash; `tooling/first-paint.test.ts` fails when the script or a preset's floor changes without it.
- Code that needs a value a file may set reads it from the page (`textZoom()`, `getComputedStyle`) and reads it again at `cc-themechange`. It is never stored a second time.

## Text: size, fonts and line height

- A file sets them on `:root`: `--text-zoom` (1 is normal, any number), `--body-font`, `--code-font`, `--leading-body` and `--leading-code`. Settings has no controls of its own for them.
- The text size is the root's zoom, so the whole screen scales. A value that is not a number counts as 1.
- The font a file names goes in front of Centralu's own stack and never replaces it, so a missing font or one with no Hangul falls back glyph by glyph. The bundled defaults are Centralu Sans and Centralu Code. A style of ours names `--font-sans` or `--font-mono`, never `--body-font` or `--code-font`.
- The terminal follows the code font. The line height leaves views with fixed rows alone.

## Mini apps

Mini app views get the theme's tokens, the fonts and the line height too, and every change reaches an open view without a reload. A file's other styles stop at the edge of the view.
