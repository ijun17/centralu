export type LayoutName = 'centralu' | 'ground' | 'by-state' | 'dense'

export const LAYOUTS: Record<LayoutName, { shows: string; text: string }> = {
  centralu: {
    shows: "Centralu's own look",
    text: `<style>
  .top { padding: 10px 8px 0; }
  search { margin-bottom: 8px; }
  .head { display: flex; align-items: center; margin: 20px 14px 0 17px; padding-bottom: 4px; }
  .head span { flex: 1; color: var(--ink-faint); font-size: 12px; font-weight: 500; }
  scroll { padding: 1px 8px 10px; }
  project[away] { opacity: 0.6; }

  row { display: flex; align-items: center; height: 27px; margin-left: 24px; padding: 0 6px; border-radius: 6px;
        color: var(--ink-muted); font-size: 13px; transition: background-color 150ms, color 150ms; }
  row[level="2"] { margin-left: 44px; }
  row[level="3"] { margin-left: 64px; }
  row[level="4"] { margin-left: 84px; }
  row[level="5"] { margin-left: 104px; }
  row:hover { background-color: color-mix(in oklab, var(--surface-selected) 50%, transparent); color: var(--ink); }
  row[selected] { background-color: var(--surface-selected); color: var(--ink); }

  mark { margin-right: 8px; }
  badges { flex: 1 0 auto; margin-left: 6px; }
  .app badges { justify-content: flex-end; }
  actions { width: 22px; justify-content: center; opacity: 0; transition: opacity 150ms; }
  row:hover actions { opacity: 1; }

  .project { height: 29px; margin-left: 0; padding-left: 2px; color: var(--ink); font-weight: 500; letter-spacing: -0.025em; }
  .project arrow { width: 28px; }
  .project counts { margin: 0 2.5px 0 8px; }
  .rows { padding-bottom: 10px; }

  @container (max-width: 210px) {
    row[level="2"] { margin-left: 32px; }
    row[level="3"] { margin-left: 40px; }
    row[level="4"] { margin-left: 48px; }
    row[level="5"] { margin-left: 56px; }
  }
</style>

<div class="top"><search/><assistant/><grid/><report/></div>
<div class="head"><span>Projects</span><add-project/></div>
<scroll>
  <project for="projects">
    <row class="project" press="fold"><arrow/><name/><badges/><counts/><actions/></row>
    <fold>
      <div class="rows">
        <session for="project.sessions">
          <row><mark/><name/><badges/><arrow/><actions/></row>
          <fold><children/></fold>
        </session>
        <miniapp for="project.miniapps">
          <row class="app"><mark/><name/><badges/><arrow/><actions/></row>
          <fold>
            <session for="miniapp.sessions">
              <row><mark/><name/><badges/><arrow/><actions/></row>
              <fold><children/></fold>
            </session>
          </fold>
        </miniapp>
      </div>
    </fold>
  </project>
</scroll>`,
  },
  ground: {
    shows: "Centralu's own look, with a soft ground behind each open project",
    text: `<style>
  .top { padding: 10px 8px 0; }
  search { margin-bottom: 8px; }
  .head { display: flex; align-items: center; margin: 20px 14px 0 17px; padding-bottom: 4px; }
  .head span { flex: 1; color: var(--ink-faint); font-size: 12px; font-weight: 500; }
  scroll { padding: 1px 5px 10px; }
  project[away] { opacity: 0.6; }

  row { display: flex; align-items: center; height: 27px; margin-left: 24px; padding: 0 6px; border-radius: 6px;
        color: var(--ink-muted); font-size: 13px; transition: background-color 150ms, color 150ms; }
  row[level="2"] { margin-left: 44px; }
  row[level="3"] { margin-left: 64px; }
  row[level="4"] { margin-left: 84px; }
  row[level="5"] { margin-left: 104px; }
  row:hover { background-color: color-mix(in oklab, var(--surface-selected) 70%, transparent); color: var(--ink); }
  row[selected] { background-color: var(--surface-selected); color: var(--ink); }

  mark { margin-right: 8px; }
  badges { flex: 1 0 auto; margin-left: 6px; }
  .app badges { justify-content: flex-end; }
  actions { width: 22px; justify-content: center; opacity: 0; transition: opacity 150ms; }
  row:hover actions { opacity: 1; }

  .project { height: 29px; margin-left: 0; padding-left: 2px; color: var(--ink); font-weight: 500; letter-spacing: -0.025em; }
  .project arrow { width: 28px; }
  .project counts { margin: 0 2.5px 0 8px; }

  .ground { padding: 0 3px; border-radius: 9px; background-color: color-mix(in oklab, var(--surface-raised) 82%, var(--surface-hover)); transition: background-color 150ms; }
  project[folded] .ground { background-color: transparent; }
  .rows { padding-bottom: 5px; }
  .gap { height: 8px; }

  @container (max-width: 210px) {
    row[level="2"] { margin-left: 32px; }
    row[level="3"] { margin-left: 40px; }
    row[level="4"] { margin-left: 48px; }
    row[level="5"] { margin-left: 56px; }
  }
</style>

<div class="top"><search/><assistant/><grid/><report/></div>
<div class="head"><span>Projects</span><add-project/></div>
<scroll>
  <project for="projects">
    <div class="ground">
      <row class="project" press="fold"><arrow/><name/><badges/><counts/><actions/></row>
      <fold>
        <div class="rows">
          <session for="project.sessions">
            <row><mark/><name/><badges/><arrow/><actions/></row>
            <fold><children/></fold>
          </session>
          <miniapp for="project.miniapps">
            <row class="app"><mark/><name/><badges/><arrow/><actions/></row>
            <fold>
              <session for="miniapp.sessions">
                <row><mark/><name/><badges/><arrow/><actions/></row>
                <fold><children/></fold>
              </session>
            </fold>
          </miniapp>
        </div>
      </fold>
    </div>
    <fold><div class="gap"/></fold>
  </project>
</scroll>`,
  },
  'by-state': {
    shows: 'sessions by state, the waiting ones first and largest',
    text: `<style>
  .top { padding: 10px 8px 0; }
  .title { display: flex; align-items: center; gap: 6px; padding: 16px 14px 4px; color: var(--ink-faint); font-size: 11px; }
  .loud { color: var(--ink); font-weight: 600; }

  row { display: flex; align-items: center; gap: 8px; margin: 0 8px; padding: 3px 6px; border-radius: 6px;
        color: var(--ink-muted); font-size: 12px; transition: background-color 150ms; }
  row:hover { background-color: var(--surface-hover); }
  row[selected] { background-color: var(--surface-selected); color: var(--ink); }
  row[look="waiting"] { margin-bottom: 4px; padding: 8px 8px; border-left: 3px solid var(--ink-signal);
                      background-color: var(--surface-raised); color: var(--ink); font-size: 14px; }
  row[look="stopped"] { margin-bottom: 4px; padding: 6px 8px; border-left: 3px dashed var(--ink-signal); color: var(--ink); }

  .text { flex: 1; min-width: 0; }
  .where { color: var(--ink-faint); font-size: 11px; }
  .dot { width: 6px; height: 6px; border-radius: 3px; background-color: var(--ink-signal); animation: beat 1600ms ease-in-out infinite; }
  @keyframes beat { from { transform: scale(1); opacity: 1; } 50% { transform: scale(0.5); opacity: 0.4; } to { transform: scale(1); opacity: 1; } }
  actions { opacity: 0; }
  row:hover actions { opacity: 1; }
  @container (max-width: 210px) { .where { display: none; } }
</style>

<div class="top"><search/></div>
<scroll>
  <div class="title loud" if="sessions.waiting"><span>Waiting for you</span><span>{sessions.waiting.count}</span><div class="dot"/></div>
  <session for="sessions.waiting">
    <row><mark/><div class="text"><name/><div class="where">{project.name}</div></div><actions/></row>
  </session>
  <div class="title loud" if="sessions.stopped"><span>Stopped</span><span>{sessions.stopped.count}</span></div>
  <session for="sessions.stopped">
    <row><mark/><div class="text"><name/><div class="where">{project.name}</div></div><actions/></row>
  </session>
  <div class="title" if="sessions.working"><span>Working</span><span>{sessions.working.count}</span></div>
  <session for="sessions.working">
    <row><mark/><div class="text"><name/></div><actions/></row>
  </session>
  <div class="title" if="sessions.paused"><span>Waiting on background work</span></div>
  <session for="sessions.paused">
    <row><mark/><div class="text"><name/></div><actions/></row>
  </session>
  <div class="title" if="sessions.finished"><span>At rest</span><span>{sessions.finished.count}</span></div>
  <session for="sessions.finished">
    <row><div class="text"><name/></div><span class="where">{project.name}</span><actions/></row>
  </session>
  <div class="title"><span>Projects</span><add-project/></div>
  <project for="projects">
    <row><div class="text"><name/></div><badges/><actions/></row>
    <miniapp for="project.miniapps"><row><mark/><div class="text"><name/></div><badges/><actions/></row></miniapp>
  </project>
  <div class="top"><assistant/><grid/><report/></div>
</scroll>`,
  },
  dense: {
    shows: 'one line of marks for each project',
    text: `<style>
  .top { padding: 6px 4px; border-bottom: 1px solid var(--line); }
  row { display: flex; align-items: center; gap: 6px; border-radius: 4px; color: var(--ink-muted); font-size: 12px; }
  row:hover { background-color: var(--surface-hover); }
  row[selected] { background-color: var(--surface-selected); color: var(--ink); }

  .loud row { height: 24px; padding: 0 8px; color: var(--ink); }
  .line { display: flex; gap: 6px; padding: 2px 6px; border-bottom: 1px solid var(--line); }
  .line actions { display: none; }
  .line name { width: 72px; font-size: 11px; line-height: 21px; }
  .tiles { display: flex; flex-wrap: wrap; flex: 1; gap: 1px; min-width: 0; }
  .tiles row { padding: 2px; }
  session, miniapp, children { display: contents; }
  @container (max-width: 210px) { .line { display: block; } }
</style>

<div class="top"><assistant/></div>
<scroll>
  <div class="loud">
    <session for="sessions.waiting"><row><mark/><name/></row></session>
    <session for="sessions.stopped"><row><mark/><name/></row></session>
  </div>
  <project for="projects">
    <div class="line">
      <row><name/><actions/></row>
      <div class="tiles">
        <session for="project.sessions"><row><mark/></row><children/></session>
        <miniapp for="project.miniapps">
          <row><mark/></row>
          <session for="miniapp.sessions"><row><mark/></row><children/></session>
        </miniapp>
      </div>
    </div>
  </project>
</scroll>
<div class="top"><add-project/></div>`,
  },
}

const named = () => Object.entries(LAYOUTS)
export const layoutNamed = (name: string): string | undefined => named().find(([known]) => known === name)?.[1].text
export const nameOfLayout = (text: string): string | undefined => named().find(([, layout]) => layout.text === text)?.[0]
export const layoutsToChoose = (): string => named().map(([name, { shows }]) => `${name} (${shows})`).join('; ')
