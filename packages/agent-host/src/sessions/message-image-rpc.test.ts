import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IMAGE_PREVIEW_MAX_BYTES, type ApprovalDecision, type MessageImage, type NormalizedEvent, type ProjectInfo, type SessionInfo, type ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionHandle } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { testHost } from '../test-host.js'
import { createRpcHandler } from '../rpc.js'
import { itSymlink } from '../link.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { realOs } from '../os/real.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'

const { mkdirSync, symlinkSync, writeFileSync } = realOs().files
const join = (...parts: string[]) => realOs().paths.path.join(...parts)
const pathToFileURL = (path: string) => realOs().paths.toFileUrl(path)

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])

class ScriptHandle implements SessionHandle {
  externalId = 'ext-1'
  constructor(readonly sessionId: string, private emit: EventSink) {}
  send() {}
  say(text: string, done = true) {
    this.emit({ type: 'message_delta', sessionId: this.sessionId, role: 'assistant', text })
    if (done) this.emit({ type: 'turn_complete', sessionId: this.sessionId })
  }
  raw(e: NormalizedEvent) {
    this.emit(e)
  }
  respondApproval(_requestId: string, _decision: ApprovalDecision): boolean {
    return true
  }
  interrupt() {}
  async dispose() {}
}

class ScriptAdapter implements AgentAdapter {
  readonly tool: ToolName = 'claude'
  readonly descriptor = { name: 'claude', label: 'Claude Code', mark: 'C', install: 'x', login: 'x' }
  readonly capabilities = {
    approvals: true, contextUsage: 'exact' as const, resume: true, autoTitle: true, attachments: [],
    verbosities: [], exclusiveWriter: false, backgroundTasks: false,
  }
  handles = new Map<string, ScriptHandle>()
  async detect() {
    return { tool: this.tool, installed: true, loggedIn: true, detail: 'script' }
  }
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    const h = new ScriptHandle(opts.sessionId, emit)
    this.handles.set(opts.sessionId, h)
    return h
  }
}

let root = ''
let elsewhere = ''
let adapter: ScriptAdapter
let rpc: ReturnType<typeof createRpcHandler>
let project: ProjectInfo
let session: SessionInfo

beforeEach(async () => {
  root = tempRoot('cc-reply-image-')
  elsewhere = join(root, 'elsewhere')
  mkdirSync(join(root, 'project', 'out'), { recursive: true })
  mkdirSync(elsewhere)
  adapter = new ScriptAdapter()
  const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
  rpc = createRpcHandler(testHost(new Store(), adapters, () => {}), adapters)
  project = await trustedProject(rpc, join(root, 'project'))
  session = (await rpc('agents.createSession', { projectId: project.id, cwd: project.path, tool: 'claude' })) as SessionInfo
})

afterEach(async () => {
  await removeTree(root)
})

const agent = () => adapter.handles.get(session.id)!
const image = (path: string, sessionId = session.id) => rpc('messages.image', { sessionId, path }) as Promise<MessageImage>

describe('an image a reply names', () => {
  it('is read from outside the project, and comes back with its type and bytes', async () => {
    const file = join(elsewhere, 'grid.png')
    writeFileSync(file, PNG)
    agent().say(`The comparison:\n\n![Origin comparison](${file})`)
    expect(await image(file)).toEqual({ ok: true, mime: 'image/png', data: PNG.toString('base64'), file })
  })

  it('is read relative to the session folder, from a file URL, and while the reply is still streaming', async () => {
    writeFileSync(join(project.path, 'out', 'a.png'), PNG)
    const url = pathToFileURL(join(elsewhere, 'b c.png')).href
    writeFileSync(join(elsewhere, 'b c.png'), PNG)
    agent().say(`![a](out/a.png) and ![b](${url})`)
    expect(await image('out/a.png')).toMatchObject({ ok: true, file: join(project.path, 'out', 'a.png') })
    expect(await image(decodeURIComponent(url))).toMatchObject({ ok: true, file: join(elsewhere, 'b c.png') })

    writeFileSync(join(elsewhere, 'live.png'), PNG)
    agent().say('Still going… ', false)
    agent().say(`![live](${join(elsewhere, 'live.png')})`, false)
    expect(await image(join(elsewhere, 'live.png'))).toMatchObject({ ok: true })
  })

  it("is read from a subagent's reply, which the window shows under its card", async () => {
    const file = join(elsewhere, 'sub.png')
    writeFileSync(file, PNG)
    agent().raw({
      type: 'subagent_event',
      sessionId: session.id,
      parentCallId: 'task-1',
      step: { type: 'message_delta', sessionId: session.id, role: 'assistant', text: `![sub](${file})` },
    })
    expect(await image(file)).toMatchObject({ ok: true })
  })
})

describe('a local file link a reply names (messages.resolveFile)', () => {
  const resolveFile = (path: string, sessionId = session.id) =>
    rpc('messages.resolveFile', { sessionId, path }) as Promise<{ ok: boolean; file?: string; reason?: string; message?: string }>

  it('resolves non-image files, Korean names, folders, #L/:line links, encoded # file:// URLs, streaming, and subagent replies', async () => {
    const dir = join(elsewhere, '새-폴더')
    mkdirSync(dir, { recursive: true })
    const zip = join(dir, '묶음-PNG.zip')
    const txt = join(dir, 'notes.txt')
    const hashFile = join(dir, 'report #1.pdf')
    const shot = join(dir, 'shot.png')
    writeFileSync(zip, 'PK\x03\x04')
    writeFileSync(txt, 'hello')
    writeFileSync(hashFile, '%PDF')
    writeFileSync(shot, PNG)
    const fileUrl = `${pathToFileURL(txt).href}#L10-L20`
    const fileColonUrl = `${pathToFileURL(txt).href}:12`
    const hashFileUrl = pathToFileURL(hashFile).href
    agent().say(
      `[다운로드](${zip}) · [메모](${fileUrl}) · [URL라인](${fileColonUrl}) · [앵커](${txt}#L10-L20) · [라인](${txt}:12:4) · [폴더](${dir}) · [해시](${hashFileUrl}) · [이미지](${shot}:1)`,
    )

    expect(await resolveFile(zip)).toEqual({ ok: true, file: zip })
    expect(await resolveFile(fileUrl)).toEqual({ ok: true, file: txt })
    expect(await resolveFile(fileColonUrl)).toEqual({ ok: true, file: txt })
    expect(await resolveFile(`${txt}#L10-L20`)).toEqual({ ok: true, file: txt })
    expect(await resolveFile(`${txt}:12:4`)).toEqual({ ok: true, file: txt })
    expect(await resolveFile(dir)).toEqual({ ok: true, file: dir })
    expect(await resolveFile(hashFileUrl)).toEqual({ ok: true, file: hashFile })
    expect(await image(`${shot}:1`)).toMatchObject({ ok: true, file: shot })

    const liveFile = join(elsewhere, 'live.zip')
    writeFileSync(liveFile, 'PK')
    agent().say('Streaming… ', false)
    agent().say(`[live](${liveFile})`, false)
    expect(await resolveFile(liveFile)).toEqual({ ok: true, file: liveFile })

    const subFile = join(elsewhere, 'sub.zip')
    writeFileSync(subFile, 'PK')
    agent().raw({
      type: 'subagent_event',
      sessionId: session.id,
      parentCallId: 'task-2',
      step: { type: 'message_delta', sessionId: session.id, role: 'assistant', text: `[sub](${subFile})` },
    })
    expect(await resolveFile(subFile)).toEqual({ ok: true, file: subFile })
  })

  it('refuses unmentioned paths, missing files, off-machine file:// URLs, and filesystem roots', async () => {
    const secret = join(elsewhere, 'secret.zip')
    writeFileSync(secret, 'x')
    const missing = join(elsewhere, 'missing.zip')
    agent().say(`[missing](${missing}) · [remote](file://server/share/a.zip) · [root](/)`)

    expect(await resolveFile(secret)).toMatchObject({ ok: false, reason: 'not_mentioned' })
    expect(await resolveFile(missing)).toMatchObject({ ok: false, reason: 'not_found' })
    expect(await resolveFile('file://server/share/a.zip')).toMatchObject({ ok: false, reason: 'not_found' })
    if (process.platform !== 'win32') {
      expect(await resolveFile('/')).toMatchObject({ ok: false, reason: 'unreadable' })
    }
  })
})

describe('an image the person attached (#3006)', () => {
  const attach = (sessionId: string) => rpc('attachments.save', { sessionId, name: 'shot.png', mime: 'image/png', dataBase64: PNG.toString('base64') }) as Promise<{ path: string }>
  const other = async () => (await rpc('agents.createSession', { projectId: project.id, cwd: project.path, tool: 'claude' })) as SessionInfo

  it('is shown from the session’s own folder, in the archive too, until it is deleted there', async () => {
    const { path } = await attach(session.id)
    expect(await image(path)).toMatchObject({ ok: true, mime: 'image/png', data: PNG.toString('base64') })
    await rpc('agents.deleteSession', { sessionId: session.id })
    expect(await image(path)).toMatchObject({ ok: true, data: PNG.toString('base64') })
    await rpc('trash.purge', { sessionId: session.id })
    await expect(image(path)).rejects.toThrow(/Session not found/)
  })

  it('is shown past the size a reply’s picture may have, up to what can be attached', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(IMAGE_PREVIEW_MAX_BYTES)])
    const { path } = (await rpc('attachments.save', { sessionId: session.id, name: 'big.png', mime: 'image/png', dataBase64: big.toString('base64') })) as { path: string }
    expect(await image(path)).toMatchObject({ ok: true })
  })

  it('is not what another folder’s file of the same name shows', async () => {
    const { path } = await attach(session.id)
    expect(await image(path)).toMatchObject({ ok: true })
    const copy = join(elsewhere, path.split(/[\\/]/).pop()!)
    expect(await image(copy)).toMatchObject({ ok: false, reason: 'not_mentioned' })
    const edited = Buffer.concat([PNG, Buffer.from('edited')])
    writeFileSync(copy, edited)
    agent().say(`![a](${copy})`)
    expect(await image(copy)).toMatchObject({ ok: true, data: edited.toString('base64') })
  })

  itSymlink('is not a file outside the folder that a link in it leads to', async () => {
    const { path } = await attach(session.id)
    expect(await image(path)).toMatchObject({ ok: true })
    writeFileSync(join(elsewhere, 'private.png'), PNG)
    const link = join(path, '..', 'link.png')
    symlinkSync(join(elsewhere, 'private.png'), link)
    expect(await image(link)).toMatchObject({ ok: false, reason: 'not_mentioned' })
  })

  it('is refused to another session, open or archived', async () => {
    const { path } = await attach(session.id)
    expect(await image(path)).toMatchObject({ ok: true })
    const asking = await other()
    expect(await image(path, asking.id)).toMatchObject({ ok: false, reason: 'not_mentioned' })
    await rpc('agents.deleteSession', { sessionId: asking.id })
    await expect(image(path, asking.id)).rejects.toThrow(/Session not found/)
  })
})

describe('a path no reply of this session names', () => {
  it('is refused before it is read, even when it is a real image', async () => {
    const file = join(elsewhere, 'grid.png')
    writeFileSync(file, PNG)
    agent().say('Nothing to show.')
    const got = await image(file)
    expect(got).toMatchObject({ ok: false, reason: 'not_mentioned' })
    expect(got).not.toHaveProperty('file')
  })

  it("is refused when only the person's message names it, or another session's reply", async () => {
    const file = join(elsewhere, 'grid.png')
    writeFileSync(file, PNG)
    await rpc('agents.send', { sessionId: session.id, text: `look at ![x](${file})` })
    expect(await image(file)).toMatchObject({ ok: false, reason: 'not_mentioned' })

    const other = (await rpc('agents.createSession', { projectId: project.id, cwd: project.path, tool: 'claude' })) as SessionInfo
    adapter.handles.get(other.id)!.say(`![x](${file})`)
    expect(await image(file, other.id)).toMatchObject({ ok: true })
    expect(await image(file)).toMatchObject({ ok: false, reason: 'not_mentioned' })
  })

  it('is refused when it is only the tail of a longer path the reply wrote', async () => {
    writeFileSync(join(project.path, 'grid.png'), PNG)
    agent().say(`![x](${join(elsewhere, 'grid.png')})`)
    expect(await image('grid.png')).toMatchObject({ ok: false, reason: 'not_mentioned' })
  })
})

describe('a path a reply names that is not an image to show', () => {
  itSymlink('is refused as not an image by its bytes, and a link to text as well, without its contents', async () => {
    writeFileSync(join(elsewhere, 'notes.png'), 'password=hunter2')
    symlinkSync(join(elsewhere, 'notes.png'), join(elsewhere, 'link.png'))
    agent().say(`![a](${join(elsewhere, 'notes.png')}) ![b](${join(elsewhere, 'link.png')})`)
    for (const path of [join(elsewhere, 'notes.png'), join(elsewhere, 'link.png')]) {
      const got = await image(path)
      expect(got).toMatchObject({ ok: false, reason: 'not_an_image', file: join(elsewhere, 'notes.png') })
      expect(JSON.stringify(got)).not.toContain('hunter2')
    }
  })

  it('is refused as too large past 10 MB', async () => {
    const big = Buffer.alloc(IMAGE_PREVIEW_MAX_BYTES + 1)
    PNG.copy(big)
    writeFileSync(join(elsewhere, 'big.png'), big)
    agent().say(`![big](${join(elsewhere, 'big.png')})`)
    expect(await image(join(elsewhere, 'big.png'))).toMatchObject({ ok: false, reason: 'too_large' })
  })

  it('is refused as not found when nothing is there', async () => {
    agent().say(`![gone](${join(elsewhere, 'gone.png')})`)
    expect(await image(join(elsewhere, 'gone.png'))).toMatchObject({ ok: false, reason: 'not_found' })
  })
})

it('refuses an unknown session as an error, and a path that is empty or absurdly long at the boundary', async () => {
  await expect(image('/x.png', 'sess-nope')).rejects.toThrow(/Session not found/)
  await expect(image('')).rejects.toThrow()
  await expect(image(`/${'a'.repeat(5000)}.png`)).rejects.toThrow()
})
