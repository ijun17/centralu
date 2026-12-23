import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { realOs } from '../../os/real.js'
import { ExternalApps, MANIFEST_FILE } from './runtime.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

const os = realOs()
const join = os.paths.path.join

let root = ''
let dataRoot = ''
let projectsHome = ''
let projects: { id: string; path: string; trusted: boolean }[] = []
let made: string[] = []
let rt: ExternalApps

const makeProject = async (name: string, fill: (path: string) => void) => {
  const path = join(projectsHome, name)
  if (os.files.existsSync(path)) throw new Error(`Something named "${name}" is already in ${projectsHome} — choose another name.`)
  os.files.mkdirSync(path)
  fill(path)
  made.push(name)
  const project = { id: `p-${name}`, path, trusted: true }
  projects.push(project)
  return project
}

beforeEach(() => {
  root = tempRoot('cc-root-app-')
  dataRoot = join(root, 'data')
  projectsHome = join(root, 'Centralu')
  os.files.mkdirSync(dataRoot)
  os.files.mkdirSync(projectsHome)
  projects = []
  made = []
  rt = new ExternalApps({ projects: () => projects, dataRoot, reservedIds: [] })
  rt.refresh()
})

afterEach(async () => {
  await rt.dispose()
  await removeTree(root)
})

const server = { command: os.env.execPath, args: ['server.mjs'] }

describe('an approved MCP server becomes a root app in the default projects folder (#2885)', () => {
  it('is a new project holding only its manifest, discovered at once, with nothing in the data folder', async () => {
    const app = await rt.installRootApp({ id: 'db', name: 'db', description: 'a server', server }, makeProject)
    expect(app).toMatchObject({ appId: 'db', projectId: 'p-db', root: true, dir: join(projectsHome, 'db') })
    expect(os.files.readdirSync(join(projectsHome, 'db'))).toEqual([MANIFEST_FILE])
    expect(JSON.parse(os.files.readFileSync(join(projectsHome, 'db', MANIFEST_FILE), 'utf8'))).toMatchObject({ id: 'db', server })
    expect(os.files.existsSync(join(dataRoot, 'apps'))).toBe(false)
  })

  it('the same server approved again is the same app; another server under its name is refused by the project folder already there', async () => {
    await rt.installRootApp({ id: 'db', name: 'db', description: 'a server', server }, makeProject)
    expect(await rt.installRootApp({ id: 'db', name: 'db', description: 'again', server }, makeProject)).toMatchObject({ projectId: 'p-db' })
    await expect(rt.installRootApp({ id: 'db', name: 'db', description: 'd', server: { command: 'npx', args: ['other'] } }, makeProject)).rejects.toThrow('Something named "db" is already in')
    expect(made).toEqual(['db'])
  })

  it('is refused over a folder already in the projects folder, which is left as it was', async () => {
    os.files.mkdirSync(join(projectsHome, 'db'))
    await expect(rt.installRootApp({ id: 'db', name: 'db', description: 'a server', server }, makeProject)).rejects.toThrow('Something named "db" is already in')
    expect(os.files.readdirSync(join(projectsHome, 'db'))).toEqual([])
    expect(projects).toEqual([])
  })
})
