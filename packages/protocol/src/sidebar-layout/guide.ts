export const LAYOUT_GUIDE = `SIDEBAR LAYOUT FILE
One file draws everything inside the person's sidebar: one <style>, then markup. It has no script, no address and no image. You decide what is shown, its order, sizes, colors and motion. Centralu does the rest in every layout: opening, dragging, renaming, folding, menus, keys, the scrollbar and what a screen reader says. Close an element without content as <name/>. Any element takes class="…".

LISTS
for="…" on <project>, <session> or <miniapp> repeats that element. Inside it, project, session or miniapp is the current one. Inside a session, project is the session's own project.
  projects
  sessions.waiting, .stopped, .working, .paused, .finished   every session with that look, from all projects
  project.sessions   the project's own sessions; the ones they started come through <children/>
  project.miniapps, miniapp.sessions

ELEMENTS
  <div>, <span>   boxes and text of your own
  <scroll>        the part that scrolls; once in a file
  <row>           what is pressed and dragged: opens its project, session or mini app. On a project, press="fold" folds it instead, and <name/> opens it
  <fold>          hidden while its project, session or mini app is folded
  <children/>     in a session: the sessions it started, drawn with the same markup. Put it in a <fold>, with an <arrow/> in the row, to make it fold
In a row, for the thing it stands for:
  <name/>         its name, cut with … and renamed in place
  <mark/>         the agent tool's letter, framed by the session's look; a mini app's icon. 17 px; its tooltip has the state
  <arrow/>        folds and unfolds; takes no room when there is nothing to fold, unless your style gives it a width
  <badges/>       machine, star, merged, pull request, a mini app's status
  <counts/>       a project's sessions that wait, stopped, work or are paused
  <actions/>      the button with its menu, always shown unless your style hides it
Ready parts, placed once each or left out:
  <search/>, <assistant/>, <grid/> (sessions side by side), <report/> (the list of reports): one row each, 29 px
  <add-project/> a small button

TEXT AND CONDITIONS
{project.name} {session.name} {miniapp.name} print a name, {sessions.waiting.count} the length of a list; any list has .count.
if="…" draws an element only when a list is not empty or a fact is true.

FACTS
A <project>, <session> or <miniapp> and its <row> carry them; use them in if="session.selected" and in selectors: row[selected], row[look="waiting"], row[level="2"].
  selected   what is on screen is this, or is folded away inside it
  away       project: its machine is not connected
  look       session, the state sessions prints: waiting (needs the person's answer), stopped (by an error or a limit; the person should look), working, paused (rests while its background work runs), finished (at rest)
  level      session: 1 to 5

STYLE
A selector is an element, a .class or both, with [fact] and :hover, and at most one more of these before it: row:hover actions. Commas are fine; which rule wins is as in CSS. Text of your own is cut with … like a name.
Properties: display (block, flex, contents, none), flex-direction, flex-wrap, flex, align-items, justify-content, gap; width, height and their min- and max-; padding, margin (not negative) and their sides; background-color, border and its sides, border-radius, opacity; color, font-size, font-weight, line-height, letter-spacing, text-align, white-space; transform, transition, animation.
Lengths in px, em or %, times in ms or s. Colors: #hex, color-mix(), or the person's theme, also inside color-mix(): var(--ink), --ink-muted, --ink-faint, --ink-signal, --surface-raised, --surface-selected, --surface-hover, --line. Prefer the theme's, so the layout follows it. --ink-signal is for what waits on the person.
transition takes transform, opacity, color and background-color. @keyframes may change transform and opacity only. An animation takes at least 350ms with 175ms between two steps, so nothing flickers. Centralu stops motion for a person who wants less.
The narrow shape: @container (max-width: 210px) { … }. The sidebar is 180 to 480 px wide.

LIMITS
64 KB; 200 elements and pieces of text, 12 deep, at most 60 of them inside sessions; 200 selectors; 8 @keyframes.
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

export const PRESENT_LAYOUT = `<style>
  .top { padding: 10px 8px 0; }
  search { margin-bottom: 8px; }
  .head { display: flex; align-items: center; margin: 20px 8px 0 17px; padding-bottom: 4px; }
  .head span { flex: 1; color: var(--ink-faint); font-size: 12px; font-weight: 500; }
  scroll { padding: 1px 8px 10px; }
  project[away] { opacity: 0.6; }
  .list { padding-bottom: 10px; }

  row { display: flex; align-items: center; height: 27px; padding: 0 6px 0 18px; border-radius: 4px;
        color: var(--ink-muted); font-size: 13px; transition: background-color 150ms, color 150ms; }
  row:hover { background-color: color-mix(in oklab, var(--surface-selected) 50%, transparent); color: var(--ink); }
  row[selected] { background-color: var(--surface-selected); color: var(--ink); }
  row[level="2"] { padding-left: 38px; }
  row[level="3"] { padding-left: 58px; }
  row[level="4"] { padding-left: 78px; }
  row[level="5"] { padding-left: 98px; }
  .project { height: 29px; padding-left: 2px; color: var(--ink); font-weight: 500; letter-spacing: -0.025em; }

  arrow { width: 28px; }
  mark { margin-right: 8px; }
  badges { margin-left: 6px; }
  counts { margin-left: auto; }
  actions { margin-left: auto; padding-left: 4px; opacity: 0; transition: opacity 150ms; }
  .project actions { margin-left: 4px; }
  row:hover actions { opacity: 1; }
</style>

<div class="top"><search/><assistant/><grid/><report/></div>
<div class="head"><span>Projects</span><add-project/></div>
<scroll>
  <project for="projects">
    <row class="project" press="fold"><arrow/><name/><badges/><counts/><actions/></row>
    <fold>
      <div class="list">
        <session for="project.sessions">
          <row><arrow/><mark/><name/><badges/><actions/></row>
          <fold><children/></fold>
        </session>
        <miniapp for="project.miniapps">
          <row><arrow/><mark/><name/><badges/><actions/></row>
          <fold>
            <session for="miniapp.sessions">
              <row><arrow/><mark/><name/><badges/><actions/></row>
              <fold><children/></fold>
            </session>
          </fold>
        </miniapp>
      </div>
    </fold>
  </project>
</scroll>`
