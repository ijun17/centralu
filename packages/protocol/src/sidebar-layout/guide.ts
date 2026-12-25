export const LAYOUT_GUIDE = `SIDEBAR LAYOUT FILE
One file draws everything inside the person's sidebar: one <style>, then markup. It has no script, no address and no image. You decide what is shown, its order, sizes, colors and motion. Centralu does the rest in every layout: opening, dragging, renaming, folding, menus, keys, the scrollbar, what a screen reader says, and what stands there while projects load, where there are none and while a session starts. Close an element without content as <name/>. Any element takes class="…".

LISTS
for="…" on <project>, <session> or <miniapp> repeats that element. Inside it, project, session or miniapp is the current one. Inside a session, project is the session's own project.
  projects
  sessions.waiting, .stopped, .working, .paused, .finished   every session with that look, from all projects; not inside another list
  project.sessions   the project's own sessions; the ones they started come through <children/>
  project.miniapps, miniapp.sessions

ELEMENTS
  <div>, <span>   boxes and text of your own
  <scroll>        the part that scrolls; once in a file
  <row>           what is pressed and dragged: opens its project, session or mini app. On a project, press="fold" folds it instead, and <name/> opens it
  <fold>          hidden while its project, session or mini app is folded
  <children/>     in a session: the sessions it started, drawn with the same markup. Put it in a <fold>, with an <arrow/> in the row, to make it fold. Not in the sessions.… lists: they have every session already
In a row, for the thing it stands for:
  <name/>         its name, cut with … and renamed in place
  <mark/>         the agent tool's letter, framed by the session's look; a mini app's icon. 17 px; its tooltip has the state
  <arrow/>        folds and unfolds; takes no room when there is nothing to fold, unless your style gives it a width
  <badges/>       machine, star, merged, pull request, a mini app's status
  <counts/>       a project's sessions that wait, stopped, work or are paused
  <actions/>      the button with its menu, always shown unless your style hides it; while a worktree is proposed for a project, its button shows whatever its own style and if say, as long as the elements around it show
Ready parts, placed once each outside every list, or left out:
  <search/>, <assistant/>, <grid/> (sessions side by side), <report/> (the list of reports): one row each, 29 px
  <add-project/> a small button

TEXT AND CONDITIONS
{project.name} {session.name} {miniapp.name} print a name, {sessions.waiting.count} the length of a list; any list has .count.
if="…" draws an element only when a list is not empty (if="sessions.waiting") or .selected, .folded or .away is true (if="project.folded").

FACTS
A <project>, <session> or <miniapp> and its <row> carry them, for selectors: row[selected], row[look="waiting"], row[level="2"].
  selected   what is on screen is this, or is folded away inside it
  folded     its sessions or rows are folded away
  away       project: its machine is not connected
  look       session, the state sessions prints: waiting (needs the person's answer), stopped (by an error or a limit; the person should look), working, paused (rests while its background work runs), finished (at rest)
  level      session: 1 to 5

STYLE
A selector is an element, a .class or both, with [fact] and :hover, and at most one more of these before it: row:hover actions. Commas are fine; which rule wins is as in CSS. Text of your own is cut with … like a name.
Properties: display (block, flex, contents, none), flex-direction, flex-wrap, flex, align-items, justify-content, gap; width, height and their min- and max-; padding, margin (not negative) and their sides; background-color, border and its sides, border-radius, opacity; color, font-size, font-weight, line-height, letter-spacing, text-align, white-space; transform, transition, animation.
Lengths in px, em or %, up to 1000, times in ms or s. px alone: font-size (up to 100) and border, written width style color. line-height takes a number or px, letter-spacing px or em. transform takes translate, translateX, translateY and scale (a number). Colors: #hex, color-mix(), or the person's theme, also inside color-mix(): var(--ink), --ink-muted, --ink-faint, --ink-signal, --surface-raised, --surface-selected, --surface-hover, --line. Prefer the theme's, so the layout follows it. --ink-signal is for what waits on the person.
transition takes transform, opacity, color and background-color. @keyframes may change transform and opacity only. An element has one animation, of at least 350ms with 175ms between two steps, so it does not flicker. It plays on what the file draws once, as a heading, and on the row on screen; on every other row, and on an element with a list in it, as <children/> and <assistant/>, it stands still. Centralu stops all motion for a person who wants less.
The narrow shape: @container (max-width: 210px) { … }. The sidebar is 180 to 480 px wide.

LIMITS
64 KB; 200 elements and pieces of text, 12 deep, at most 40 of them in all <session> elements together, themselves included; 200 selectors.
A fault answers with its line and reason, and the last good layout stays. Leaving out sessions.waiting or sessions.stopped where no other list shows them is allowed, with a warning.

EXAMPLE
<style>
  row { display: flex; align-items: center; gap: 8px; height: 28px; padding: 0 8px; color: var(--ink-muted); }
  row[selected] { background-color: var(--surface-selected); color: var(--ink); }
</style>
<search/>
<scroll>
  <project for="projects">
    <row press="fold"><arrow/><name/><actions/></row>
    <fold>
      <session for="project.sessions"><row><mark/><name/><actions/></row><children/></session>
    </fold>
  </project>
</scroll>
<assistant/>`
