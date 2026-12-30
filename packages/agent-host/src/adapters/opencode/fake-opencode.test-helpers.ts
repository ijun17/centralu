import { realOs } from '../../os/real.js'
import type { ToolLaunch } from '../../tool-launch.js'
import { ownPid } from '../fake-agent-cli.test-helpers.js'

const { files, env } = realOs()

const OFFERED = [
  { id: 'openai', methods: [{ id: 'chatgpt-browser' }, { id: 'chatgpt-headless' }, {}] },
  { id: 'github-copilot', methods: [{ id: 'device' }] },
  { id: 'xai', methods: [{ id: 'device' }, {}] },
]

const PAGES: Record<string, { url: string; instructions: string }> = {
  openai: { url: 'https://auth.openai.com/codex/device', instructions: 'Enter code: KFOO-XFHE9' },
  'github-copilot': { url: 'https://github.com/login/device', instructions: 'Enter code: 1BCB-B18C' },
  xai: { url: 'https://accounts.x.ai/oauth2/device?user_code=K7XV-H399', instructions: 'Open https://accounts.x.ai/oauth2/device on any device and enter code: K7XV-H399' },
}

const script = (dir: string, offered: object, pages: object) => `
const fs = require('node:fs')
const at = (name) => ${JSON.stringify(`${dir}/`)} + name
const said = (name, otherwise) => fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8') : otherwise
const args = process.argv.slice(1)
fs.appendFileSync(at('ran'), args.join(' ') + '\\n')
if (args[0] !== 'serve') { console.log(args[0] === '--version' ? 'opencode v' + said('version') : '{}'); process.exit(0) }
fs.appendFileSync(at('pids'), process.pid + '\\n')
if (fs.existsSync(at('broken'))) process.exit(1)
const allowed = 'Basic ' + Buffer.from('opencode:' + process.env.OPENCODE_PASSWORD).toString('base64')
let listed = 0
const server = require('node:http').createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  const say = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
  if (!process.env.OPENCODE_PASSWORD || req.headers.authorization !== allowed) return say(401, {})
  const gone = said('gone', '').split(' ')
  if (gone.includes(req.url)) return res.writeHead(404).end()
  if (req.url === '/api/credential') return say(200, { data: JSON.parse(said('credentials', '[]')) })
  if (req.url === '/api/experimental/migration/v1') return said('import') === 'dies' ? process.exit(1) : say(200, { status: said('import', 'completed') })
  if (req.url === '/api/integration') return say(200, { data: ${JSON.stringify(offered)}.slice(0, listed++) })
  const [, , , id, , , attempt] = req.url.split('/')
  if (attempt) return say(200, { data: JSON.parse(said('end', '{"status":"pending"}')) })
  fs.writeFileSync(at('asked'), JSON.stringify([id, JSON.parse(body)]))
  say(200, { data: { attemptID: 'attempt-1', ...${JSON.stringify(pages)}[id] } })
})
process.stdin.on('end', () => process.exit(0)).resume()
server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ url: 'http://127.0.0.1:' + server.address().port })))
`

export type FakeOpenCode = ReturnType<typeof fakeOpenCode>

export function fakeOpenCode(dir: string, { offered = OFFERED, pages = PAGES }: { offered?: object; pages?: object } = {}) {
  const launch: ToolLaunch = { command: env.execPath, args: ['-e', script(dir, offered, pages), '--'] }
  const lines = (name: string) => (files.existsSync(`${dir}/${name}`) ? files.readFileSync(`${dir}/${name}`, 'utf8').split('\n').filter(Boolean) : [])
  return {
    launch,
    say: (name: 'version' | 'credentials' | 'import' | 'broken' | 'end' | 'gone', text: string) => files.writeFileSync(`${dir}/${name}`, text),
    ran: () => lines('ran'),
    asked: (): unknown => JSON.parse(files.readFileSync(`${dir}/asked`, 'utf8')),
    servers: () => lines('pids').map((pid) => ownPid(Number(pid))),
  }
}
