# Themes: how the look is chosen, and how to write a theme

A **theme** is a set of values for the screen's tokens (`packages/ui/src/styles/index.css`). A **custom theme** is a JSON file anyone can write: a person, an editor or an agent. The Assistant writes and removes theme files with `set_preferences`, through the same host code as Settings. The same settings set the text ([below](#text-size-fonts-and-line-height)).

## Choosing

- Settings → Appearance → Theme is one list of every theme, the presets and then the person's own files; picking one is the whole choice. It sets the side (`themeMode`) and that side's theme (`themeDark` or `themeLight` in `UiPreferences`); the other side keeps its last theme.
- Centralu never follows the OS: Dark is the default, and nothing switches it behind the person's back.
- An id that names nothing falls back to that side's preset.
- No theme colors the signal for decoration: `ink-signal` is reserved for what waits on the person.

## Theme files

Each custom theme is one file, `<data>/themes/<id>.json`; the id is the file name, in lowercase letters, digits and hyphens.

```json
{
  "$schema": "./theme.schema.json",
  "name": "Paper",
  "base": "light",
  "tokens": {
    "surface-floor": "#fafafa",
    "ink": "#1a1a1a",
    "shadow-modal": "0 24px 60px -12px rgb(0 0 0 / 0.25)"
  }
}
```

- `name` is shown in Settings. `base` is `dark` or `light`: the side the theme is for, whose preset fills in every token the file leaves out. **A partial file is normal**: write only what you want to change.
- `tokens`: keys are token names without the `--color-` prefix; shadows and scrollbar sizes keep their own prefix (`shadow-modal`, `scrollbar-size`). A value is any CSS the browser accepts for that kind of token.
- **The schema.** The host writes `theme.schema.json` next to the themes, and every file Centralu creates points at it. The same schema, with every token and its description, is [`theme.schema.json`](theme.schema.json).
- **Mistakes never stop Centralu.** An unknown key or token, or a value the browser rejects, is listed next to the theme in Settings and skipped. A file that does not parse is listed as broken, and the screen keeps the last version of it that did. A token Centralu stopped using is skipped without a word (`RETIRED_THEME_TOKENS`).
- **Live.** The host watches the folder and announces every change (`themes_changed`), so saving the file in an editor changes the open window.
- Every write is atomic (a temporary file, then a rename), so a reader of the folder never sees half a file.

## The urgency order

In dark, brightness is urgency; stated so that it also holds in light, **contrast is urgency**. On every surface text is read on, the inks must stand out in this order:

`ink-signal` > `ink` > `ink-muted` > `ink-faint`

Every preset is checked (`packages/ui/src/app/theme.test.ts`). For a custom theme Settings measures the order and warns next to it when it breaks: a warning, not a refusal, as a theme is the person's. A session's state is drawn with these inks, with no hue.

## The red of a button that destroys

`--danger-fill` and its hover are set by the presets and are not tokens of a theme file: the text on them is always white, so a fill a file could choose might hide what the button does. White reads at 4.5:1 or more on both, in every preset (`presetTests` in `e2e/fixtures/theme.ts`), and the fill stands at 3:1 or more off every reading surface in the high-contrast presets. `danger` stays the ink of a failure or a loss said in words, and a file sets it freely.

## The lines

- Three tokens draw every edge: `line` (the hairline), `line-chrome` (the window chrome's line) and `line-strong` (what has to read). On the floor, the sidebar and a raised surface, `line-strong` is stronger than `line-chrome`, which is stronger than `line`, strictly, and `line` is at least 1.1:1, below which a line is lost.
- The high-contrast presets keep every line and frame edge at 3:1 or more, and every ink at 4.5:1 or more, on every reading surface. `e2e/fixtures/theme.ts` checks every preset.
- `line-panel`, `line-answering` and `line-bubble-mine` are the conversation's frames, each a color the theme sets. A file that leaves one out, or leaves out `line-chrome`, gets the token `THEME_TOKENS` says it follows.
- No border is a part of a color: a border, divider, ring or outline with an opacity on a color token fails `tooling/styles.test.ts`.

## How it is applied

`packages/ui/src/app/theme.ts` writes the theme on `<html>`. The resolved choice is cached and applied before the first frame, and an inline script in `index.html` paints the theme's floor before any stylesheet, so a light theme never opens with a dark flash. The desktop CSP allows that script by its hash; `tooling/first-paint.test.ts` fails when the script or a preset's floor changes without it.

## Text: size, fonts and line height

- Settings → Appearance sets the text size, the body and code fonts and the line height, applied as tokens on `<html>` (`packages/ui/src/app/typography.ts`).
- The text size is the root's zoom, so the whole screen scales.
- A picked font goes in front of Centralu's own stack and never replaces it, so a missing font or one with no Hangul falls back glyph by glyph. The bundled defaults are Centralu Sans and Centralu Code.
- A default writes nothing on the root, so the stylesheet's own values show.
- The terminal follows the code font. The line height leaves views with fixed rows alone.

## Mini apps

Mini app views get the theme, the fonts and the line height too, and every change reaches an open view without a reload.
