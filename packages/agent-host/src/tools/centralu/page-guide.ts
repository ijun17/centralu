import { THEME_TOKENS } from '@cc/protocol'
import { PAGE_NAMES } from '@cc/protocol/page-names'
import { call } from '../../kernel/call-shape.js'

const AREAS = Object.entries(PAGE_NAMES)

export const GUIDE_AREAS = ['page', 'theme', ...Object.keys(PAGE_NAMES)] as const

const shown = (args: Record<string, string>): string => call('preferences', 'get_preferences', args)

const PAGE = (folder: string): string => `How to change how Centralu looks (new, and may still change)

Write one HTML file into ${folder}, such as "Big names.html", with your file tools. Put it on with ${call('preferences', 'set_preferences', { page: 'Big names' })}. From then on every save shows at once. After an edit, ${shown({ page: 'Big names' })} says what in it does nothing.

This Centralu reads <style>, <title> and <meta name="color-scheme">. Everything else, also <script>, is left out.

    <title>Big names</title>
    <style>
    :root { --text-zoom: 1.1; --body-font: Inter; --leading-body: 1.8 }
    session-name { font-size: 15px }
    session-row[state=waiting] { background: gold; color: black }
    </style>

Text, on :root: --text-zoom is the size of everything (1 is normal, any number), --body-font and --code-font name a font (Centralu's own stay behind it), --leading-body and --leading-code are the line heights (1.65 and 1.5).

Every part of the screen is an element with a name, and what it shows stands in its attributes. Style the name, not our classes: they change. For a part inside another write session-row session-name, not session-row > session-name, and do not count children: what stands between two names may change. Your CSS wins over ours without !important. Hide a part with display: none, reorder parts that stand side by side with order.
state is waiting, working, paused, stopped or finished; selected, folded and starred are there or not.

The names, an area at a time (${shown({ guide: 'sidebar' })}): ${AREAS.map(([area]) => area).join(', ')}.

Colors: ${shown({ guide: 'theme' })}. A file with <meta name="color-scheme" content="dark"> (or light) is a theme instead of a page. One theme and one page are on together, the page after the theme, so text size and layout belong in a page: they stay when the person switches the theme.`

const THEME = (): string => `A theme

A file with <meta name="color-scheme" content="dark"> (or light) stands in the list of themes; set_preferences theme puts it on. It starts from our Dark or Light, so write only what changes:

    <title>Evening</title>
    <meta name="color-scheme" content="dark">
    <style>:root { --color-surface-floor: #101820; --color-ink: #e8eef4 }</style>

The inks must stand out in this order on every surface: ink-signal (something waits for the person), ink, ink-muted, ink-faint.

${THEME_TOKENS.map((t) => `${t.cssVar}: ${t.group}, ${t.label}${t.follows ? ` (goes with --color-${t.follows}: set both)` : ''}`).join('\n')}`

const AREA = (names: Record<string, readonly string[]>): string =>
  ['Names, with their attributes:', ...Object.entries(names).map(([name, facts]) => (facts.length ? `${name} [${facts.join(', ')}]` : name))].join('\n')

export function pageGuide(area: (typeof GUIDE_AREAS)[number], folder: string): string {
  const names = AREAS.find(([name]) => name === area)?.[1]
  return names ? AREA(names) : area === 'theme' ? THEME() : PAGE(folder)
}
