import { McpServer, serveStdio, centralu } from './runtime/centralu-app-runtime.mjs'
import { tools as boardTools } from './board-tools.mjs'
import { tools as ciTools } from './ci-tools.mjs'
import { tools as closeTools } from './close-tools.mjs'
import { tools as contributeTools } from './contribute-tools.mjs'
import { tools as decisionTools } from './decision-tools.mjs'
import { tools as helpTools } from './help-tools.mjs'
import { tools as outsideTools } from './outside-tools.mjs'
import { startQueue, tools as queueTools } from './queue-tools.mjs'
import { tools as readerTools } from './reader-tools.mjs'
import { tools as sweepTools } from './sweep-tools.mjs'
import { tools as releaseTools } from './release-tools.mjs'
import { UI, VIEW_CSP, tools as viewTools, viewResource } from './view-tools.mjs'
import { tools as wordsTools } from './words-tools.mjs'

const TOOLS = { ...viewTools, ...readerTools, ...ciTools, ...closeTools, ...helpTools, ...queueTools, ...decisionTools, ...contributeTools, ...releaseTools, ...wordsTools, ...boardTools, ...sweepTools, ...outsideTools }

const ORDER = [
  'show',
  'read_item',
  'read_discussion',
  'read_failed_job',
  'save_answer',
  'list_owner_answers',
  'mark_answer_recorded',
  'comment',
  'edit_comment',
  'file_issue',
  'close_issue',
  'open_pr',
  'pre_pr',
  'commit_check',
  'rebase_stack',
  'release_status',
  'release',
  'private_words',
  'edit_private_words',
  'list_items',
  'get_items',
  'set_item_fields',
  'add_item',
  'sweep_board',
  'ci_status',
  'mark_ready',
  'help',
  'queue_merge',
  'integrate',
  'merge_queue',
  'unqueue',
  'waiting_threads',
  'look_outside',
]
const unlisted = Object.keys(TOOLS).filter((name) => !ORDER.includes(name))
if (unlisted.length) throw new Error(`server.mjs: add ${unlisted.join(', ')} to ORDER`)

serveStdio(() => {
  const server = new McpServer({ name: 'project-board', version: '0.3.0' }, { capabilities: { tools: {}, resources: {} } })

  viewResource(server, 'board', UI, new URL('./ui/index.html', import.meta.url), { ui: { csp: VIEW_CSP } })

  for (const name of ORDER) centralu.tool(server, name, TOOLS[name].config, TOOLS[name].handler)

  return server
})

startQueue()
