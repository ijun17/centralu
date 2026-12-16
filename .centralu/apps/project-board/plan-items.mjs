import { itemState } from './rules.mjs'

const TASK = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/
const NUMBERED = /^\s*(\d+)[.)]\s+(.*)$/
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const FENCE = /^\s*(`{3,}|~{3,})/
const TABLE_ROW = /^\s*\|/
const TABLE_RULE = /^\s*\|[\s:|-]+\|\s*$/
const WORK_TABLE = /^(?:#|no\.?|steps?|units?|prs?|pull requests?|items?|phases?|parts?)$/i
const WORK = /pull requests?|\bPRs?\b|\bsteps\b|work units?|follow-?ups?|\blater\b|\bphases\b|what is left|\bproposals?\b|\bto ?do\b|\bfix(?:es)?\b|\bplan\b|\bchanges\b|\bscope\b|what to do/i
const CHOICE = /pick one|\boptions?\b|alternatives|\beither\b|to reproduce|\brepro\b/i

const firstCell = (row) => row.replace(TABLE_ROW, '').split('|')[0].replace(/[*_`]/g, '').trim()

function fenceAfter(fence, line) {
  const f = FENCE.exec(line)
  if (!f || (fence && (f[1][0] !== fence[0] || f[1].length < fence.length))) return fence
  return fence ? null : f[1]
}

export function planItems(markdown, source = 'the body') {
  const items = []
  let heading = ''
  let fence = null
  let last = null
  let prev = ''
  let workTable = false
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '').split('\n')
  for (const line of lines) {
    const next = fenceAfter(fence, line)
    if (fence || next) {
      fence = next
      last = null
      continue
    }
    const h = HEADING.exec(line)
    if (h) {
      heading = h[2]
      last = null
      continue
    }
    if (!TABLE_ROW.test(line)) workTable = false
    else if (TABLE_RULE.test(line) && TABLE_ROW.test(prev)) workTable = WORK_TABLE.test(firstCell(prev))
    prev = line
    const task = TASK.exec(line)
    const work = WORK.test(heading) && !CHOICE.test(heading)
    const numbered = !task && work ? NUMBERED.exec(line) : null
    const row = !task && !numbered && work && workTable && /^\d/.test(firstCell(line)) ? line : null
    if (task || numbered || row) {
      last = { text: (task?.[2] ?? numbered?.[0] ?? row).trim(), ticked: task ? task[1] !== ' ' : false, where: heading ? `${source}, "${heading}"` : source }
      items.push(last)
    } else if (last && /^\s+\S/.test(line) && !/^\s*[-*+]\s/.test(line)) last.text += ` ${line.trim()}`
    else last = null
  }
  return items.map(({ ticked, ...i }) => ({ ...i, state: itemState(i.text, ticked) }))
}
