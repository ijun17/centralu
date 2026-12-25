import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@cc/core'
import type { Platform } from '@cc/platform/ports'
import type { ProjectInfo, StoredMessage } from '@cc/protocol'
import { PlatformProvider } from '../../../app/PlatformProvider.jsx'
import type { AppState, ChatItem } from '../../../store/store.js'

let state: Partial<AppState> = {}
vi.mock('../../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector({ ...real.useStore.getState(), ...state })
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})

const { ChatRow } = await import('./ChatRow.jsx')
const { AttachmentStrip } = await import('../attachments.jsx')
const { attachmentKey, images, keepRowImages } = await import('../../../store/images.js')
const { AskedByRow } = await import('./delegation.jsx')

beforeEach(() => {
  state = {}
})

const session = (id: string, over: Partial<SessionSummary> = {}) =>
  ({ id, projectId: 'p1', name: `Session ${id}`, state: 'idle', ...over }) as SessionSummary
const project = (id: string, name: string) => ({ id, name }) as ProjectInfo
const tool = (over: Partial<Extract<ChatItem, { kind: 'tool' }>> = {}): ChatItem =>
  ({ kind: 'tool', seq: 1, tool: 'Bash', title: 'ls -la', ...over })
const stored = (seq: number, kind: StoredMessage['kind'], payload: unknown, role: StoredMessage['role'] = 'assistant'): StoredMessage =>
  ({ sessionId: 'sub', seq, role, kind, payload, ts: 0 })

const render = (node: React.ReactNode) => {
  const html = renderToStaticMarkup(
    <PlatformProvider platform={{ capabilities: { fileManagerName: 'Finder' } } as Platform}>{node}</PlatformProvider>,
  )
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  return { html, text: text.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') }
}
const row = (item: ChatItem, over: { insideCall?: string; leaving?: boolean } = {}) =>
  render(<ChatRow item={item} projectRoot="/repo" projectId="p1" sessionId="s1" {...over} />)
const testIds = (html: string) => [...html.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1])

describe('ChatRow: what the person sent', () => {
  it('draws a plain message as a solid bubble with no source line', () => {
    const { html, text } = row({ kind: 'user', seq: 1, text: 'Hello there' })
    expect(testIds(html)).toEqual(['msg-user'])
    expect(text).toBe('Hello there')
    expect(html).toContain('border-line-bubble-mine')
    expect(html).not.toContain('border-dashed')
  })

  it('names the session a delegated message came from and gives it a solid, deeper bubble', () => {
    const { html, text } = row({ kind: 'user', seq: 1, text: 'Do the task', from: { sessionId: 'o1', name: 'Manager' } })
    expect(testIds(html)).toEqual(['msg-user', 'msg-user-from'])
    expect(text).toBe('Manager Do the task')
    expect(html).toMatch(/data-testid="msg-user-from">Manager <svg[^>]*align-baseline/)
    expect(html).toContain('border-line bg-surface-raised text-ink')
    expect(html).not.toContain('border-dashed')
    expect(html).toContain('data-relayed')
  })

  it('names the app that wrote a message', () => {
    const { html, text } = row({ kind: 'user', seq: 1, text: 'Open #12', fromApp: { appId: 'board', projectId: 'p1', name: 'Board' } })
    expect(testIds(html)).toEqual(['msg-user', 'msg-user-from-app'])
    expect(text).toBe('Board mini app Open #12')
    expect(html).toContain('bg-surface-raised')
    expect(html).not.toContain('border-dashed')
  })

  it('names the script that wrote a first message, in a deeper bubble: it is not the person’s', () => {
    const { html, text } = row({ kind: 'user', seq: 1, text: 'Triage the build', fromScript: { credential: 'ci runner' } })
    expect(testIds(html)).toEqual(['msg-user', 'msg-user-from-script'])
    expect(text).toBe('script ci runner Triage the build')
    expect(html).toContain('border-line bg-surface-raised text-ink')
    expect(html).not.toContain('border-dashed')
    expect(html).toContain('data-relayed')
  })

  it('draws an image with bytes as a thumbnail, a file and a byteless image as chips', () => {
    images.put(attachmentKey('/tmp/shot.png'), { ok: true, mime: 'image/png', data: 'AAAA' })
    const { html, text } = row({
      kind: 'user',
      seq: 1,
      text: 'See these',
      attachments: [
        { kind: 'image', path: '/tmp/shot.png', name: 'shot.png', mime: 'image/png', data: 'AAAA' },
        { kind: 'file', path: 'notes.txt', name: 'notes.txt' },
        { kind: 'image', path: '/tmp/gone.png', name: 'gone.png', mime: 'image/png' },
      ],
    })
    expect(testIds(html)).toEqual(['msg-user', 'msg-user-attachment', 'msg-user-attachment', 'msg-user-attachment'])
    expect(html).toMatch(/src="blob:[^"]+" alt="shot.png"/)
    expect(text).toBe('DOC notes.txt IMG gone.png See these')
  })

  it('says why a sent image could not be asked for', () => {
    const letGo = images.hold(attachmentKey('/tmp/far.png'), () => {})
    images.put(attachmentKey('/tmp/far.png'), { ok: false, reason: 'failed', message: 'Studio is not reachable right now' })
    const { html } = row({ kind: 'user', seq: 1, storedSeq: 1, text: '', attachments: [{ kind: 'image', path: '/tmp/far.png', name: 'far.png', readable: true }] })
    letGo()
    expect(html).toContain('Could not ask for this image: Studio is not reachable right now')
  })

  it('draws no empty bubble for a message that only sent an image', () => {
    const { html } = row({ kind: 'user', seq: 1, text: '', attachments: [{ kind: 'image', path: '/tmp/a.png', name: 'a.png', mime: 'image/png', data: 'AAAA' }] })
    expect(html).not.toContain('bg-surface-hover')
  })
})

describe('ChatRow: what the agent said', () => {
  it('renders a reply as markdown', () => {
    const { html, text } = row({ kind: 'assistant', seq: 2, text: 'Done with **all** of it' })
    expect(testIds(html)[0]).toBe('msg-assistant')
    expect(html).toContain('<strong>all</strong>')
    expect(html).toContain('cc-md max-w-[80ch] text-ink/90')
    expect(html).not.toContain('text-ink-muted')
    expect(text).toBe('Done with all of it')
  })

  it('renders a reasoning summary dimmed, through markdown too', () => {
    const { html, text } = row({ kind: 'reasoning', seq: 2, text: '**Planning** the change' })
    expect(testIds(html)[0]).toBe('msg-reasoning')
    expect(html).toContain('cc-md max-w-[80ch] text-ink-muted [&amp;_strong]:text-ink-muted')
    expect(html).not.toContain('text-ink/90')
    expect(text).toBe('Planning the change')
  })

  it('shows an image the agent produced, and says why when it cannot', () => {
    keepRowImages('s1', [{ kind: 'image', seq: 3, payload: { mime: 'image/png', data: 'AAAA' } }])
    const shown = row({ kind: 'image', seq: 3, storedSeq: 3, readable: true, path: '/tmp/out.png' })
    expect(testIds(shown.html)).toEqual(['msg-image'])
    expect(shown.html).toMatch(/src="blob:/)
    expect(shown.html).toContain('alt="/tmp/out.png"')

    const missing = row({ kind: 'image', seq: 3, path: '/tmp/out.png', note: 'over the 500MB cap' })
    expect(testIds(missing.html)).toEqual(['msg-image-missing'])
    expect(missing.text).toBe('Viewed an image: out.png — could not be read (over the 500MB cap)')
    expect(missing.html).toContain('title="/tmp/out.png"')

    expect(row({ kind: 'image', seq: 3, path: String.raw`C:\Users\a\shot.png`, note: 'the file is gone' }).text).toBe(
      'Viewed an image: shot.png — could not be read (the file is gone)',
    )
    const reloaded = row({ kind: 'image', seq: 3, path: '/data/attachments/ab12.png', name: '/work/shots/out.png', note: 'the saved copy was cleared (total-size cap)' })
    expect(reloaded.text).toBe('Viewed an image: out.png — could not be read (the saved copy was cleared (total-size cap))')
    expect(reloaded.html).toContain('title="/work/shots/out.png"')
    expect(row({ kind: 'image', seq: 3, note: 'too large (12MB)' }).text).toBe('An image from the agent — could not be shown (too large (12MB))')
  })

  it('draws the headings of a reasoning row stored run together as lines of their own', () => {
    const { html } = row({ kind: 'reasoning', seq: 2, text: '**Checking projects child process****흰 화면의 초기화 로그를 확인합니다.**' })
    expect(html).not.toContain('****')
    expect(html.match(/<strong>/g)).toHaveLength(2)
    expect(html).toMatch(/<\/strong><\/p>\s*<p><strong>/)
  })
})

describe('ChatRow: approvals and marks', () => {
  it('draws nothing for an approval still pending, and the decision once made', () => {
    expect(row({ kind: 'approval', seq: 4, requestId: 'r1', summary: 'rm -rf build' }).html).toBe('')
    const denied = row({ kind: 'approval', seq: 4, requestId: 'r1', summary: 'rm -rf build', decision: 'deny' })
    expect(testIds(denied.html)).toEqual(['msg-approval-log'])
    expect(denied.text).toBe('Denied · rm -rf build')
    expect(row({ kind: 'approval', seq: 4, requestId: 'r1', summary: 'git push', decision: 'allow' }).text).toBe('Allowed · git push')
  })

  it('draws a divider label, and a notice through NoticeMark, folded whoever it is for', () => {
    const divider = row({ kind: 'mark', seq: 5, text: 'conversation compacted here', mark: 'compaction' })
    expect(testIds(divider.html)).toEqual(['msg-mark'])
    expect(divider.text).toBe('conversation compacted here')
    expect(divider.html).toContain('data-mark="compaction"')
    expect(divider.html).toMatch(/rounded-full border[^"]*border-line/)
    const failed = row({ kind: 'mark', seq: 5, text: 'conversation compacted here', mark: 'failed' })
    expect(failed.html).toContain('data-mark="failed"')
    expect(failed.html).toMatch(/rounded-field border border-dashed/)
    expect(failed.html).not.toContain('rounded-full')
    expect(divider.html).not.toContain('<svg')
    expect(failed.html).toContain('<svg')

    const notice = row({ kind: 'mark', seq: 5, text: 'ignored', mark: 'notice', notice: { head: 'Codex · config warning', audience: 'you', body: 'the key is unknown', from: 'Codex' } })
    expect(testIds(notice.html)).toEqual(['msg-mark', 'mark-toggle', 'notice-head', 'notice-audience'])
    expect(notice.html).toContain('aria-expanded="false"')
    const unmarked = row({ kind: 'mark', seq: 5, text: 'ignored', mark: 'notice', notice: { head: 'Claude Code · background task', body: 'a shell still runs', from: 'Claude Code' } })
    expect(testIds(unmarked.html)).toEqual(['msg-mark', 'mark-toggle', 'notice-head'])
    expect(unmarked.html).toContain('aria-expanded="false"')
    expect(notice.text).not.toContain('ignored')
    expect(notice.text).toContain('Codex · config warning')
    const theirs = row({ kind: 'mark', seq: 5, text: 'ignored', mark: 'notice', notice: { head: 'Codex · deprecation', audience: 'centralu', body: 'loads history the old way', from: 'Codex' } })
    expect(testIds(theirs.html)).toEqual(['msg-mark', 'mark-toggle', 'notice-head', 'notice-audience'])
    expect(theirs.html).toContain('aria-expanded="false"')
    const own = row({ kind: 'mark', seq: 5, text: 'ignored', mark: 'notice', notice: { head: 'Centralu · next step after compaction', audience: 'centralu', body: 'Centralu sent the agent its next step after the compaction', from: 'Centralu' } })
    expect(testIds(own.html)).toEqual(['msg-mark', 'mark-toggle', 'notice-head'])
    expect(own.html).toContain('aria-expanded="false"')
    expect(own.text).toContain('Centralu · next step after compaction')
    expect(own.text).not.toContain('for Centralu')
    expect(notice.html).not.toContain('readout')
    expect(divider.html).not.toContain('readout')

    const mail = row({ kind: 'mark', seq: 6, text: '1 message from Centralu', mark: 'notice', notice: { head: '', body: '1 message from Centralu', from: 'Centralu', mail: true } })
    expect(testIds(mail.html)).toEqual(['msg-mark', 'notice-summary'])
    expect(mail.text).toBe('1 message from Centralu')
    expect(mail.html).toMatch(/rounded-full border[^"]*border-line/)
    expect(mail.html).not.toContain('aria-expanded')

    const reading = row({ kind: 'mark', seq: 7, text: '1 message from Centralu', mark: 'notice', notice: { head: '', body: '1 message from Centralu', from: 'Centralu', mail: true, delivered: [{ messageId: 'm1' }] } })
    expect(testIds(reading.html)).toEqual(['msg-mark', 'notice-summary'])
  })

  it("a refused model's line is the tool's words alone: the stop note offers another model (#2360)", () => {
    const refused = row({ kind: 'mark', seq: 5, text: 'Codex refused the model gpt-5.5.', mark: 'failed', pickModel: true })
    expect(testIds(refused.html)).toEqual(['msg-mark'])
    expect(refused.text).toBe('Codex refused the model gpt-5.5.')
  })
})

describe('ChatRow: tool cards', () => {
  it("shows the tool and its title in the header, collapsed, with none of its output", () => {
    const { html, text } = row(tool({ result: 'one\ntwo\nthree\nfour\nfive\n\n' }))
    expect(testIds(html)).toEqual(['tool-card', 'tool-card-toggle', 'tool-card-title'])
    expect(html).toContain('aria-expanded="false"')
    expect(text).toBe('Bash ls -la')
    expect(html).not.toContain('max-h-[3lh] overflow-hidden')
  })

  it('keeps a failure visible in the header while collapsed, and dashes the card', () => {
    const { html, text } = row(tool({ result: 'No such file', ok: false }))
    expect(text).toBe('Bash ls -la failed')
    expect(html).toContain('border-dashed')
  })

  it('shows no live output on a closed card, only a running dot until the result is in', () => {
    const running = row(tool({ live: 'a\nb\nc\nd\n' }))
    expect(testIds(running.html)).toEqual(['tool-card', 'tool-card-toggle', 'tool-card-title'])
    expect(running.text).toBe('Bash ls -la')
    expect(running.html).toContain('aria-label="running"')
    const finished = row(tool({ live: 'a\nb\nc\nd\n', result: 'done' }))
    expect(testIds(finished.html)).toEqual(['tool-card', 'tool-card-toggle', 'tool-card-title'])
    expect(finished.html).not.toContain('aria-label="running"')
  })

  it('draws what a call printed before it failed as finished output, not as a log still growing', () => {
    const open = (item: ChatItem) => render(<ChatRow item={item} projectRoot="/repo" projectId="p1" sessionId="s1" hit />)
    expect(testIds(open(tool({ live: 'a\nb' })).html)).toContain('tool-card-live')
    const failed = testIds(open(tool({ live: 'a\nb', ok: false })).html)
    expect(failed).toContain('tool-card-output')
    expect(failed).not.toContain('tool-card-live')
  })

  it('draws a running card with no output as the header alone', () => {
    const { html, text } = row(tool())
    expect(testIds(html)).toEqual(['tool-card', 'tool-card-toggle', 'tool-card-title'])
    expect(text).toBe('Bash ls -la')
  })

  it.each([
    ['Bash', 'npm run build', []],
    ['Read', 'Read: /repo/src/a.ts', ['/repo/src/a.ts']],
    ['Edit', 'Edit: /repo/src/a.ts', ['/repo/src/a.ts']],
    ['Grep', 'Grep: boundaries', []],
    ['WebSearch', 'playwright release notes', []],
    ['mcp__browser__open', 'https://example.com', []],
    ['run_terminal_command', 'git status', []],
  ])('names what a closed %s card is about beside the tool', (name, title, paths) => {
    const { html, text } = row(tool({ tool: name, title, paths }))
    expect(html).toContain('aria-expanded="false"')
    expect(text).toBe(`${name} ${title}`)
  })

  it('says the name once when the title is only the tool name', () => {
    expect(row(tool({ tool: 'TodoWrite', title: 'TodoWrite' })).text).toBe('TodoWrite')
  })

  it('draws the file a call names as a link in the title, apart from the toggle (a button holds no button)', () => {
    const { html, text } = row(tool({ tool: 'Read', title: 'Read: /repo/src/a.ts', paths: ['/repo/src/a.ts'] }))
    expect(testIds(html)).toEqual(['tool-card', 'tool-card-toggle', 'tool-card-title', 'file-link'])
    expect(text).toBe('Read Read: /repo/src/a.ts')
    expect(html).toMatch(/<button[^>]*data-testid="file-link"[^>]*>\/repo\/src\/a\.ts<\/button>/)
    expect(html).not.toMatch(/data-testid="tool-card-toggle"[^>]*>(?:(?!<\/button>).)*file-link/s)
  })

  it('keeps a title whose file is outside the project, or that names none, as one toggle button', () => {
    const outside = row(tool({ tool: 'Read', title: 'Read: /etc/hosts.conf', paths: ['/etc/hosts.conf'] }))
    expect(testIds(outside.html)).toEqual(['tool-card', 'tool-card-toggle', 'tool-card-title'])
    expect(outside.text).toBe('Read Read: /etc/hosts.conf')
    expect(testIds(row(tool({ tool: 'Read', title: 'Read: /repo/src/a.ts' })).html)).toEqual(['tool-card', 'tool-card-toggle', 'tool-card-title'])
  })

  it('shows a short title once in an opened card, and a long one in full under Input as well', () => {
    const open = (title: string) => render(<ChatRow item={tool({ tool: 'Read', title, paths: [title.slice('Read: '.length)] })} projectRoot="/repo" projectId="p1" sessionId="s1" hit />)
    expect(open('Read: /repo/src/a.ts').text).toBe('Read Read: /repo/src/a.ts')
    const long = `Read: /repo/packages/${'deep/'.repeat(12)}a.ts`
    expect(open(long).text).toBe(`Read ${long} Input ${long}`)
    expect(testIds(open(long).html).filter((id) => id === 'file-link')).toHaveLength(1)
  })

  it('puts a closed steps drawer under a card that launched a subagent, and under no other', () => {
    const launch = row(tool({ tool: 'Agent', title: 'Explore the repo', callId: 'c1' }))
    expect(testIds(launch.html)).toEqual(['tool-card', 'tool-card-toggle', 'tool-card-title', 'subagent-steps', 'subagent-steps-toggle'])
    expect(launch.text).toBe("Agent Explore the repo Subagent's steps")
    expect(testIds(row(tool({ callId: 'c1' })).html)).not.toContain('subagent-steps')
  })

  it('draws the open drawer with the subagent steps as conversation rows, nested', () => {
    state = {
      subagentSteps: {
        s1: {
          c1: {
            open: true,
            more: true,
            loading: false,
            error: null,
            rows: [
              stored(1, 'text', { text: 'Looking' }),
              stored(2, 'tool_call', { callId: 'sub-1', summary: { tool: 'Read', title: 'README.md' } }),
              stored(3, 'tool_result', { callId: 'sub-1', summary: '# Title', ok: true }),
            ],
          },
        },
      },
    }
    const { html, text } = row(tool({ tool: 'Task', title: 'Explore', callId: 'c1' }))
    expect(testIds(html)).toEqual([
      'tool-card', 'tool-card-toggle', 'tool-card-title', 'subagent-steps', 'subagent-steps-toggle', 'subagent-steps-list',
      'msg-assistant', 'markdown', 'tool-card', 'tool-card-toggle', 'tool-card-title', 'subagent-steps-more',
    ])
    expect(text).toBe("Task Explore Subagent's steps Looking Read README.md Show more steps")
  })

  it('says when a subagent left no steps, and when they could not be read', () => {
    state = { subagentSteps: { s1: { c1: { open: true, more: false, loading: false, error: null, rows: [] } } } }
    const empty = row(tool({ tool: 'Agent', title: 'x', callId: 'c1' }))
    expect(testIds(empty.html)).toContain('subagent-steps-empty')
    expect(empty.text).toContain('No steps are kept for this agent: it ran before Centralu kept them, or its steps were deleted from the session archive.')

    state = { subagentSteps: { s1: { c1: { open: true, more: false, loading: false, error: 'host went away', rows: [] } } } }
    const failed = row(tool({ tool: 'Agent', title: 'x', callId: 'c1' }))
    expect(testIds(failed.html)).toContain('subagent-steps-error')
    expect(failed.text).toContain('Could not read the steps: host went away Retry')
    expect(testIds(failed.html)).not.toContain('subagent-steps-empty')
  })

  it('says the steps were archived, all of them or the earlier ones, and where they come back from', () => {
    state = { subagentSteps: { s1: { c1: { open: true, more: false, loading: false, error: null, rows: [], trashed: 12 } } } }
    const all = row(tool({ tool: 'Agent', title: 'x', callId: 'c1' }))
    expect(testIds(all.html)).toContain('subagent-steps-trashed')
    expect(testIds(all.html)).not.toContain('subagent-steps-empty')
    expect(all.text).toContain('The steps were archived. Settings → Archive restores them.')

    state = { subagentSteps: { s1: { c1: { open: true, more: false, loading: false, error: null, rows: [stored(13, 'text', { text: 'Later' })], trashed: 1 } } } }
    const some = row(tool({ tool: 'Agent', title: 'x', callId: 'c1' }))
    expect(some.text).toContain('Later 1 earlier step was archived. Settings → Archive restores it.')

    state = { subagentSteps: { s1: { c1: { open: true, more: false, loading: false, error: null, rows: [], trashed: 1 } } } }
    expect(row(tool({ tool: 'Agent', title: 'x', callId: 'c1' })).text).toContain('The step was archived. Settings → Archive restores it.')
    state = { subagentSteps: { s1: { c1: { open: true, more: false, loading: false, error: null, rows: [stored(1500, 'text', { text: 'Later' })], trashed: 1499 } } } }
    expect(row(tool({ tool: 'Agent', title: 'x', callId: 'c1' })).text).toContain('1.5k earlier steps were archived. Settings → Archive restores them.')

    state = { subagentSteps: { s1: { c1: { open: true, more: false, loading: false, error: null, rows: [], trashed: 0 } } } }
    expect(testIds(row(tool({ tool: 'Agent', title: 'x', callId: 'c1' })).html)).not.toContain('subagent-steps-trashed')
  })
})

describe('ChatRow: rows that point elsewhere', () => {
  it('draws a worktree proposal as a line naming the branch', () => {
    const { html, text } = row(tool({ tool: 'mcp__centralu__propose_worktree_session', title: 'feat/rows' }))
    expect(testIds(html)).toEqual(['worktree-proposal'])
    expect(text).toBe("Branch feat/rows proposed. New session in this project's ⋯ menu opens the prefilled dialog.")
  })

  it('says a worktree session was proposed when the title is only the tool name', () => {
    const { text } = row(tool({ tool: 'propose_worktree_session', title: 'propose_worktree_session' }))
    expect(text).toBe("A worktree session was proposed. New session in this project's ⋯ menu opens the prefilled dialog.")
  })
})

describe('AskedByRow', () => {
  const noop = () => undefined
  it('says the caller is gone rather than disappearing, and cannot be pressed', () => {
    const { html, text } = render(<AskedByRow callerId="gone" projectId="p1" onDone={noop} />)
    expect(testIds(html)).toEqual(['asked-by-back'])
    expect(text).toBe('The session that asked is gone')
    expect(html).toContain('disabled')
  })

  it('names the session when it is of the same project, and adds the project otherwise', () => {
    state = { projects: { p2: project('p2', 'Docs') }, sessions: { c1: session('c1', { projectId: 'p1' }), c2: session('c2', { projectId: 'p2' }) } }
    expect(render(<AskedByRow callerId="c1" projectId="p1" onDone={noop} />).text).toBe('Go back to Session c1')
    expect(render(<AskedByRow callerId="c2" projectId="p1" onDone={noop} />).text).toBe('Go back to Session c2 in Docs')
  })
})

describe('AttachmentStrip', () => {
  const strip = (attachments: Parameters<typeof AttachmentStrip>[0]['attachments'], uploading = 0) =>
    render(<AttachmentStrip attachments={attachments} uploading={uploading} onRemove={() => {}} />)

  it('counts what is still being attached', () => {
    expect(strip([], 1).text).toBe('Attaching a file…')
    expect(strip([], 3).text).toBe('Attaching 3 files…')
    expect(testIds(strip([], 1).html)).toEqual(['attachment-list', 'attachment-uploading'])
  })

  it('draws a file as a chip and an image as a thumbnail, each with its remove button', () => {
    images.put(attachmentKey('/tmp/shot.png'), { ok: true, mime: 'image/png', data: 'AAAA' })
    const { html, text } = strip([
      { kind: 'file', path: 'notes.txt', name: 'notes.txt' },
      { kind: 'image', path: '/tmp/shot.png', name: 'shot.png', mime: 'image/png', data: 'AAAA' },
    ])
    expect(testIds(html)).toEqual(['attachment-list', 'attachment-item', 'attachment-chip', 'attachment-item', 'attachment-thumb'])
    expect(text).toBe('DOC notes.txt')
    expect(html).toContain('aria-label="Remove attachment notes.txt"')
    expect(html).toContain('aria-label="Remove attachment shot.png"')
    expect(html).toMatch(/src="blob:[^"]+" alt="shot.png"/)
  })
})

describe("ChatRow: Centralu's own tool calls (#730)", () => {
  it('draws a sessions start with the Centralu mark, what it did and its job, and opens the session its answer names', () => {
    const id = 'c1a2b3c4-0000-4000-8000-000000000001'
    state = { sessions: { [id]: session(id, { name: 'Parser' }) } }
    const { html, text } = row(
      tool({
        tool: 'mcp__centralu__sessions',
        title: 'write the parser (codex, heavy)',
        centralu: { tool: 'sessions', label: 'Started a session' },
        result: 'Started "Parser" (c1a2b3c4). Its report comes to you by mail; meanwhile do other work or end your turn.',
        ok: true,
      }),
    )
    expect(html).toContain('data-centralu-call="centralu"')
    expect(html).toContain('data-mark="centralu"')
    expect(html).toContain('bg-surface-hover/15')
    expect(html).toContain('border-line-strong')
    expect(testIds(html)).toEqual(['tool-card', 'tool-card-toggle', 'centralu-call-mark', 'centralu-call-label', 'tool-card-title', 'centralu-call-open'])
    expect(text).toBe('Started a session write the parser (codex, heavy) Parser →')
    expect(text).not.toContain('mcp__centralu__sessions')
    expect(html).toContain('title="Open Parser"')
  })

  it('says why a failed call failed in the host\'s first sentence, and lets the label give way (#1544)', () => {
    state = { sessions: { c1: session('c1', { name: 'Parser' }) } }
    const { html, text } = row(tool({
      tool: 'mcp__centralu__agent_session',
      title: 'Good. Merge it',
      centralu: { tool: 'agent_session', label: 'Sent more to an agent', sessionId: 'c1' },
      result: 'The session "Parser" is busy with a turn that is not yours (working). Nothing was sent.\nSecond line.',
      ok: false,
    }))
    expect(html).toContain('aria-expanded="false"')
    expect(text).toBe('Sent more to an agent Failed Good. Merge it The session "Parser" is busy with a turn that is not yours (working). Parser →')
    expect(html).toMatch(/min-w-0 truncate[^"]*"[^>]*data-testid="centralu-call-label"/)
  })

  it('reads a Claude name an older host stored without the mark, and gives no link to the session it is in', () => {
    const { html, text } = row(tool({ tool: 'mcp__centralu__read_session', title: 'mcp__centralu__read_session', centralu: undefined }))
    expect(html).toContain('data-centralu-call="centralu"')
    expect(text).toBe('Read session running…')
    state = { sessions: { s1: session('s1') } }
    const self = row(tool({ tool: 'mcp__centralu__agent_session', title: 'Checked on an agent', centralu: { tool: 'agent_session', label: 'Checked on an agent', sessionId: 's1' } }))
    expect(self.text).toBe('Checked on an agent running…')
    expect(testIds(self.html)).not.toContain('centralu-call-open')
  })

  it("draws an app's tool with the app's window icon and name, and Codex's title without the server and tool", () => {
    state = { externalApps: [{ appId: 'board', name: 'Project board' }] as AppState['externalApps'] }
    const call = { tool: 'list_items', title: 'app-board: list_items {"status":"Ready"}', centralu: { tool: 'list_items', app: 'board' } }
    const { html, text } = row(tool(call))
    expect(html).toContain('data-centralu-call="app"')
    expect(html).toContain('data-mark="app"')
    expect(text).toBe('Project board: list items running… {"status":"Ready"}')
    expect(row(tool({ ...call, result: 'No item has that status. Ask for list_columns.', ok: false })).text).toBe('Project board: list items Failed {"status":"Ready"} No item has that status.')
  })

  describe('the title in an opened card', () => {
    const opened = (over: Partial<Extract<ChatItem, { kind: 'tool' }>>) =>
      render(<ChatRow item={tool(over)} projectRoot="/repo" projectId="p1" sessionId="s1" hit />)
    const times = (text: string, part: string) => text.split(part).length - 1
    const args = `{"status":"Ready","words":"${'boundary '.repeat(8)}"}`
    const miniappCall = (title: string) => ({ tool: 'list_items', title: `app-board: list_items ${title}`, centralu: { tool: 'list_items', app: 'board' }, ok: true, result: 'No item.' })
    const mail = { tool: 'mcp__centralu__mail', title: `Merge the release and ${'then '.repeat(10)}tell me`, centralu: { tool: 'mail', label: 'Sent mail' }, ok: true }

    it('shows long mini app arguments whole under Input, and only cut in the row while closed', () => {
      const closed = row(tool(miniappCall(args)))
      expect(closed.html).toMatch(/class="[^"]*\btruncate\b[^"]*"[^>]*data-testid="tool-card-title"/)
      expect(testIds(closed.html)).not.toContain('tool-card-input')
      const { html, text } = opened(miniappCall(args))
      expect(testIds(html)).toContain('tool-card-input')
      expect(text).toBe(`board: list items ${args} Input ${args} No item.`)
    })

    it('goes by the length of the title the row shows, not of the name Codex puts before it', () => {
      const atLimit = 'x'.repeat(60)
      expect(times(opened(miniappCall(atLimit)).text, atLimit)).toBe(1)
      expect(testIds(opened(miniappCall(`${atLimit}x`)).html)).toContain('tool-card-input')
      expect(testIds(opened(miniappCall('a\nb')).html)).toContain('tool-card-input')
    })

    it('shows a Centralu call under Input beside its answer, unless the answer holds the same words', () => {
      const sent = opened({ ...mail, result: 'Sent to "Parser" as m_1, a note.' })
      expect(sent.text).toBe(`Sent mail ${mail.title} Input ${mail.title} Sent to "Parser" as m_1, a note.`)
      const repeated = opened({ ...mail, result: `Sent: ${mail.title}` })
      expect(testIds(repeated.html)).not.toContain('tool-card-input')
      expect(repeated.text).toBe(`Sent mail ${mail.title} Sent: ${mail.title}`)
    })

    it('keeps Input when the answer is drawn as fields, which cut the same words', () => {
      expect(testIds(opened({ ...mail, result: JSON.stringify({ text: mail.title }) }).html)).toContain('tool-card-input')
    })
  })

  it("links a session from the answer only for a start; a list's first id is no one's, nor one two sessions share", () => {
    const [a, b] = ['c1a2b3c4-0000-4000-8000-000000000001', 'c1a2b3c4-0000-4000-8000-000000000002']
    state = { sessions: { [a]: session(a), [b]: session(b) } }
    const call = { tool: 'mcp__centralu__sessions', title: 'parser', centralu: { tool: 'sessions', label: 'Found sessions' } }
    const listing = row(tool({ ...call, result: 'Sessions:\n- "a" (c1a2b3c4) · finished\n- "b" (c1a2b3c4) · working' }))
    expect(testIds(listing.html)).not.toContain('centralu-call-open')
    const shared = row(tool({ ...call, centralu: { tool: 'sessions', label: 'Started a session' }, result: 'Started "a" (c1a2b3c4). Its report comes to you by mail.' }))
    expect(testIds(shared.html)).not.toContain('centralu-call-open')
  })

  it('gives no link to a session that is gone', () => {
    state = { sessions: {} }
    const gone = row(tool({ tool: 'mcp__centralu__sessions', title: 'job', centralu: { tool: 'sessions', label: 'Started a session' }, result: 'Started "job" (dead0000). Its report comes to you by mail.' }))
    expect(testIds(gone.html)).not.toContain('centralu-call-open')
  })

  it("reads an unmarked mcp__app-<x>__ name as an app's only for an app this window knows", () => {
    const stray = row(tool({ tool: 'mcp__app-notes__add', title: 'mcp__app-notes__add' }))
    expect(stray.html).not.toContain('data-centralu-call')
    state = { externalApps: [{ appId: 'notes', name: 'Notes' }] as AppState['externalApps'] }
    const known = row(tool({ tool: 'mcp__app-notes__add', title: 'mcp__app-notes__add' }))
    expect(known.html).toContain('data-centralu-call="app"')
    expect(known.text).toBe('Notes: add running…')
  })

  it('leaves an ordinary MCP call and a built-in tool as they were', () => {
    for (const item of [tool({ tool: 'mcp__playwright__browser_click', title: 'mcp__playwright__browser_click' }), tool({ tool: 'Bash', title: 'ls' })]) {
      const { html } = row(item)
      expect(html).not.toContain('data-centralu-call')
      expect(testIds(html)).not.toContain('centralu-call-mark')
      expect(html).not.toContain('bg-surface-hover/15')
    }
  })
})
