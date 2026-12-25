import { describe, expect, it } from 'vitest'
import { memoryOs, type MemoryOs } from '../os/memory.js'
import { nodeOfTheShell } from './login-shell.js'

const NVM = '/home/person/.nvm/v24/bin'
const SHIMS = '/home/person/.shims'

function withNode(path: string, says: string, os = memoryOs({ as: 'posix' })): MemoryOs {
  os.programs.add(path, (ctx) => {
    ctx.stdout.write(says)
  })
  return os
}

const ask = (os: MemoryOs, shell: string[], family: 'posix' | 'windows' = 'posix') =>
  nodeOfTheShell(shell, os, (folders) => folders.split(':').map((f) => `${f}/node`).find((p) => os.files.existsSync(p)) ?? null, family)

const itself = (path: string, version = 'v24.9.0') => JSON.stringify({ path, version })

describe('the Node a login shell finds, told to what starts the host', () => {
  it('is the one this host runs on when it is the same file, by whatever name the shell knows it', async () => {
    const os = memoryOs({ as: 'posix' })
    withNode(os.env.execPath, 'never asked', os)
    os.files.mkdirSync('/opt/links', { recursive: true })
    os.files.symlinkSync(os.env.execPath, '/opt/links/node')
    expect(await ask(os, ['/opt/none', '/opt/links'])).toEqual({ path: os.env.execPath, version: process.version })
  })

  it('is another Node that says it is itself the file it was started as', async () => {
    const os = withNode(`${NVM}/node`, itself(`${NVM}/node`))
    withNode(os.env.execPath, '', os)
    expect(await ask(os, [NVM, '/usr/local/bin'])).toEqual({ path: `${NVM}/node`, version: 'v24.9.0' })
  })

  it('is none when the shell finds a script that picks a Node by folder, one that answers something else, or nothing', async () => {
    const os = withNode(`${SHIMS}/node`, itself(`${NVM}/node`))
    withNode(`${NVM}/node`, '', os)
    withNode(os.env.execPath, '', os)
    withNode('/opt/other/node', 'no version set\n', os)
    expect(await ask(os, [SHIMS, NVM])).toBeNull()
    expect(await ask(os, ['/opt/other'])).toBeNull()
    expect(await ask(os, ['/opt/none'])).toBeNull()
  })

  it('is unknown when the shell gave no folders, and its own on Windows, where no shell is asked', async () => {
    const os = withNode('/usr/local/bin/node', '')
    expect(await ask(os, [])).toBeUndefined()
    expect(await ask(os, [], 'windows')).toEqual({ path: os.env.execPath, version: process.version })
  })
})
