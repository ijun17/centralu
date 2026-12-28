import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalDetail } from '@cc/protocol'
import type { SessionSummary } from '@cc/core'
import type { Platform } from '@cc/platform/ports'
import type { AppState } from '../../store/store.js'
import { PlatformProvider } from '../../app/PlatformProvider.jsx'

let state: Partial<AppState> = {}
vi.mock('../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector({ ...real.useStore.getState(), ...state })
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})

const { justCame, RowApproval, pathParts, rowsKey, rowView, tooltipText } = await import('./RowApproval.jsx')

const platform = { capabilities: { shortcutKeys: { mod: '⌘', alt: '⌥' } } } as unknown as Platform

beforeEach(() => {
  state = {}
})

const command = (c: string): Extract<ApprovalDetail, { kind: 'command' }> => ({ kind: 'command', command: c, cwd: '/work/site' })

function waiting(detail: ApprovalDetail, over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 's1',
    name: 'Clean up',
    state: 'waiting_approval',
    pendingApproval: { requestId: 'r7', detail },
    pendingQuestions: [],
    worktree: { path: '/work/site', branch: 'b' },
    ...over,
  } as SessionSummary
}

function render(session: SessionSummary | null) {
  state = { sessions: session ? { [session.id]: session } : {} }
  const html = renderToStaticMarkup(
    <PlatformProvider platform={platform}>
      <RowApproval sessionId="s1" onOpen={() => {}} />
    </PlatformProvider>,
  )
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() }
}

const button = (html: string, part: string) => new RegExp(`<button[^>]*data-testid="inbox-${part}-s1"[^>]*>`).exec(html)?.[0] ?? null

describe('RowApproval', () => {
  it.each<[string, ApprovalDetail]>([
    ['Run kill -TERM 40321', command('kill -TERM 40321')],
    ['Type y', { ...command('y'), stdin: true }],
    ['Run network access to docs.example.com', { kind: 'command', command: '', cwd: '/w', network: { host: 'docs.example.com', protocol: 'https' } }],
    ['Edit app.ts src/features/', { kind: 'file_edit', path: '/work/site/src/features/app.ts', diffPreview: '+x', multi: false }],
    ['Delete old.ts', { kind: 'file_edit', path: '/work/site/old.ts', diffPreview: '', multi: false, change: 'delete' }],
    ['Add project Add the folder?', { kind: 'project_add', name: 'site', path: '/w', exists: true, folder: true, git: false, origin: null, text: 'Add the folder?' }],
    ['Start agent Start Codex in &quot;site&quot;', { kind: 'agent_start', project: { id: 'p', name: 'site' }, tool: 'Codex', preset: 'ask', text: 'write the parser' }],
  ])('says %s, and opens the card that answers it', (says, detail) => {
    const { html, text } = render(waiting(detail))
    expect(text).toContain(says)
    expect(button(html, 'approve-open')).toContain('aria-label="Open Clean up to answer its approval"')
    expect(html.match(/<button/g)).toHaveLength(1)
  })

  it('draws nothing once nothing is pending', () => {
    expect(render(waiting(command('ls'), { pendingApproval: null })).html).toBe('')
  })
})

describe('what a row says', () => {
  it('cuts a command to its first line on the row, and keeps it whole in the tooltip', () => {
    const d = command('git commit -m "one\n\ntwo"')
    expect(rowView(d, null)).toMatchObject({ verb: 'Run', line: 'git commit -m "one …' })
    expect(tooltipText(d)).toBe('git commit -m "one\n\ntwo"\n/work/site')
  })

  it('the tooltip carries what the request says beyond its line', () => {
    expect(tooltipText({ kind: 'command', command: '', cwd: '/w', network: { host: 'h.example', protocol: 'https' }, reason: 'fetch' })).toBe(
      '/w\nNetwork access to h.example (https)\nReason: fetch',
    )
    expect(tooltipText({ kind: 'file_edit', path: '/w/a.ts', diffPreview: '-a', multi: false, change: 'delete' })).toBe('/w/a.ts\nDeletes the file\n\n-a')
  })

  it("splits a path into its name and its folder inside the session's folder, on any platform", () => {
    expect(pathParts('/work/site/src/a.ts', '/work/site')).toEqual({ name: 'a.ts', dir: 'src/' })
    expect(pathParts('/work/site/a.ts', '/work/site/')).toEqual({ name: 'a.ts', dir: '' })
    expect(pathParts('src/a.ts', '/work/site')).toEqual({ name: 'a.ts', dir: 'src/' })
    expect(pathParts('C:\\Work\\Site\\src\\a.ts', 'c:\\work\\site')).toEqual({ name: 'a.ts', dir: 'src/' })
    expect(pathParts('/work/site-2/a.ts', '/work/site')).toEqual({ name: 'a.ts', dir: '/work/site-2/' })
    expect(pathParts('../x/a.ts', '/work/site').dir).toBe('../x/')
    expect(pathParts('/etc/hosts', null)).toEqual({ name: 'hosts', dir: '/etc/' })
  })

  it('normalizes a path before comparing it, so one that climbs out of the folder is outside', () => {
    expect(pathParts('/Users/me/proj/src/../../../../etc/zshrc', '/Users/me/proj')).toEqual({ name: 'zshrc', dir: '/etc/' })
    expect(pathParts('/Users/me/proj/src/./a/../b.ts', '/Users/me/proj')).toEqual({ name: 'b.ts', dir: 'src/' })
    expect(pathParts('/Users/me/proj//src///b.ts', '/Users/me/proj/')).toEqual({ name: 'b.ts', dir: 'src/' })
    expect(pathParts('/Users/me/proj/../proj-2/a.ts', '/Users/me/proj')).toEqual({ name: 'a.ts', dir: '/Users/me/proj-2/' })
    expect(pathParts('/Users/me/proj/src/..', '/Users/me/proj').dir).toBe('/Users/me/')
    expect(pathParts('/Users/me/proj/a.ts', '/Users/me/x/../proj').dir).toBe('')
    expect(pathParts('src/../a.ts', '/Users/me/proj')).toEqual({ name: 'a.ts', dir: '' })
    expect(pathParts('src/../../a.ts', '/Users/me/proj')).toEqual({ name: 'a.ts', dir: '../' })
  })

  it('normalizes Windows paths the same way, without case', () => {
    expect(pathParts('C:\\proj\\..\\x', 'C:\\proj')).toEqual({ name: 'x', dir: 'C:/' })
    expect(pathParts('C:\\proj\\src\\..\\..\\Windows\\win.ini', 'c:\\Proj')).toEqual({ name: 'win.ini', dir: 'C:/Windows/' })
    expect(pathParts('c:/PROJ/src/./a.ts', 'C:\\proj')).toEqual({ name: 'a.ts', dir: 'src/' })
    expect(pathParts('D:\\proj\\a.ts', 'C:\\proj').dir).toBe('D:/proj/')
  })

  it("cuts a long diff in the tooltip and says the rest is on the card", () => {
    const diff = Array.from({ length: 40 }, (_, i) => `+line ${i}`).join('\n')
    const t = tooltipText({ kind: 'file_edit', path: 'a.ts', diffPreview: diff, multi: false })
    expect(t.split('\n')).toHaveLength(25)
    expect(t).toContain('a.ts')
    expect(t).toMatch(/… 18 more lines on the card$/)
  })
})

describe('the settle key', () => {
  it('changes when an approval comes, goes or is replaced, or a session is added; not on a state change', () => {
    const a = waiting(command('ls'))
    const base = rowsKey({ s1: a })
    expect(rowsKey({ s1: { ...a, state: 'working' } as SessionSummary })).toBe(base)
    expect(rowsKey({ s1: { ...a, pendingApproval: null } })).not.toBe(base)
    expect(rowsKey({ s1: { ...a, pendingApproval: { requestId: 'r8', detail: command('ls') } } })).not.toBe(base)
    expect(rowsKey({ s1: a, s2: { ...a, id: 's2', pendingApproval: null } })).not.toBe(base)
  })
})

describe('whether the rows an Inbox opens with wait at first (#3164)', () => {
  const came = (waitingSince: number | null, pendingApproval = waiting(command('ls')).pendingApproval) => ({ waitingSince, pendingApproval })

  it('while the newest approval came less than 500 ms before', () => {
    for (const [ago, waits] of [[0, true], [1, true], [499, true], [500, false], [501, false], [60_000, false]] as const) {
      expect(justCame({ s1: came(100_000 - ago), s2: came(1) }, 100_000), `${ago} ms ago`).toBe(waits)
    }
  })

  it('not for a session that waits without an approval, one with no time, or a time from a clock that runs ahead', () => {
    expect(justCame({}, 100_000)).toBe(false)
    expect(justCame({ s1: came(100_000, null), s2: came(null), s3: came(100_001) }, 100_000)).toBe(false)
  })
})
