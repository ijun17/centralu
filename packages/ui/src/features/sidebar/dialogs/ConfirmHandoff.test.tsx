import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '../../../store/store.js'

/*
 * The handoff dialog as it first opens (#1477). renderToStaticMarkup draws the initial state, which is what the defaults
 * are: `useStore` reads a seeded state (as in SessionListRow.test.tsx) and the modal's portal is replaced by its children.
 */
let tools = [
  { name: 'claude', label: 'Claude Code', mark: 'C', install: '', deletesConversation: true },
  { name: 'codex', label: 'Codex', mark: 'X', install: '', deletesConversation: true },
  { name: 'antigravity', label: 'Antigravity', mark: 'A', install: '', deletesConversation: false },
]
vi.mock('../../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector({ ...real.useStore.getState(), tools } as unknown as AppState)
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})
vi.mock('../../../components/Modal.jsx', () => ({ Modal: ({ children }: { children: ReactNode }) => <div>{children}</div> }))

const { ConfirmHandoff, KeepNote, heirOf } = await import('./ConfirmHandoff.jsx')

const render = (over: Partial<Parameters<typeof ConfirmHandoff>[0]> = {}) =>
  renderToStaticMarkup(
    <ConfirmHandoff name="Fix login" tool="claude" dead={false} backgroundTasks={0} working={false} onConfirm={() => {}} onCancel={() => {}} {...over} />,
  )

/** The archive box's own tag, so a `checked` elsewhere cannot pass for it */
const archiveBox = (html: string) => /<input[^>]*type="checkbox"[^>]*>/.exec(html)![0]

describe('the handoff dialog defaults (#1477)', () => {
  it('starts with the archive box on, and says the original is archived', () => {
    const html = render()
    expect(archiveBox(html)).toContain('checked')
    expect(html).toContain('data-testid="handoff-warning"')
    expect(html).toContain('this session is archived')
    expect(html).not.toContain('handoff-keep-note')
  })

  it('wears the ordinary palette: archiving can be undone, so the button and the box are not danger', () => {
    const html = render()
    const button = /<button[^>]*data-testid="confirm-handoff-yes"[^>]*>/.exec(html)![0]
    expect(button).not.toContain('danger')
    expect(html).not.toContain('bg-danger-bg')
    // Only the sentence about deleting it for good, later and elsewhere, is marked
    expect(html.match(/text-danger/g)).toHaveLength(1)
  })

  it('picks a tool this build runs for a session whose own tool it does not, as for a dead session', () => {
    const picked = (html: string) => /<[^>]*aria-checked="true"[^>]*data-testid="handoff-tool-([^"]+)"|data-testid="handoff-tool-([^"]+)"[^>]*aria-checked="true"/.exec(html)
    const of = (html: string) => { const m = picked(html); return m?.[1] ?? m?.[2] }
    expect(of(render({ tool: 'gone' }))).toBe('claude')
    expect(of(render({ tool: 'claude' }))).toBe('claude')
    expect(of(render({ tool: 'claude', dead: true }))).toBe('codex')
  })

  it.each(['antigravity', 'gone'])('drops the clause about the conversation file for %s, which has no delete for it, or is not run here', (tool) => {
    const html = render({ tool })
    expect(html).toContain('this session is archived. Until it is deleted for good there, Settings → Archive reads it.')
    expect(html).not.toContain('conversation file')
    expect(html).not.toContain('text-danger')
  })

  it('offers Hand off while a tool this build runs is listed, and none while none is', () => {
    const button = (html: string) => /<button[^>]*data-testid="confirm-handoff-yes"[^>]*>/.exec(html)![0]
    expect(button(render({ tool: 'gone' }))).not.toMatch(/\sdisabled=""/)
    const listed = tools
    tools = []
    try {
      expect(button(render({ tool: 'gone' }))).toMatch(/\sdisabled=""/)
    } finally {
      tools = listed
    }
  })

  it('hands off to a listed tool whatever the list became after the pick', () => {
    const named = (...n: string[]) => n.map((name) => ({ name }))
    expect(heirOf(named('claude', 'codex'), 'codex', 'claude')).toBe('codex')
    // The pick left the list: another listed tool, else the session's own, the one listed
    expect(heirOf(named('claude', 'grok'), 'codex', 'claude')).toBe('grok')
    expect(heirOf(named('claude'), 'codex', 'claude')).toBe('claude')
    expect(heirOf([], 'codex', 'claude')).toBeNull()
  })

  it('starts on for a dead session too, with the note from the record', () => {
    const html = render({ dead: true })
    expect(archiveBox(html)).toContain('checked')
    expect(html).toContain('data-testid="handoff-warning"')
  })

  it('says nothing of the kept original while it is archived, and what archiving stops when work is running', () => {
    expect(render({ backgroundTasks: 2 })).not.toContain('handoff-background-note')
    expect(render()).not.toContain('handoff-stops-note')
    expect(render({ working: true })).toContain('It is working now: the note holds what is stored so far, and archiving ends its turn.')
    expect(render({ backgroundTasks: 1 })).toContain('Archiving stops it and its 1 background task.')
    expect(render({ working: true, backgroundTasks: 2 })).toContain('ends its turn, and its 2 background tasks.')
  })
})

describe('the note for a kept original (#1477)', () => {
  it('says nothing more when no background task runs', () => {
    const html = renderToStaticMarkup(<KeepNote backgroundTasks={0} />)
    expect(html).toContain('This session stays')
    expect(html).not.toContain('handoff-background-note')
  })

  it('counts the running background tasks and says they wake the session', () => {
    expect(renderToStaticMarkup(<KeepNote backgroundTasks={1} />)).toContain('It still has 1 background task running; when it ends, this session wakes for a turn.')
    expect(renderToStaticMarkup(<KeepNote backgroundTasks={3} />)).toContain('It still has 3 background tasks running; when one ends, this session wakes for a turn.')
  })
})
