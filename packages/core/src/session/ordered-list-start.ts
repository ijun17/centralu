const LIST_START = /^ {0,3}(\d{1,9})[.)][ \t]+\S/
const ANY_LIST_START = /^ {0,3}\d{1,9}[.)][ \t]+\S/m
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/
const NOT_PROSE = /^(?:[>|<]|#{1,6}(?:[ \t]|$)|(?:[-*_=][ \t]*)+$)/
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/

export function startNumberedLists(text: string): string {
  if (!ANY_LIST_START.test(text)) return text
  let fence = ''
  let changed = false
  let prev = ''
  let prevFence = false
  let inList = false
  const out: string[] = []
  for (const line of text.split('\n')) {
    const [, mark = '', info = ''] = FENCE.exec(line) ?? []
    const closes = fence !== '' && mark[0] === fence[0] && mark.length >= fence.length && info.trim() === ''
    const opens = mark !== '' && !(mark[0] === '`' && info.includes('`'))
    const isFence = fence !== '' || opens
    if (fence) {
      if (closes) fence = ''
    } else if (opens) {
      fence = mark
    }
    if (isFence) {
      inList = false
    } else {
      let blockStart = prev.trim() === ''
      const start = LIST_START.exec(line)
      if (!blockStart && start && start[1] !== '1' && /^\S/.test(prev) && !prevFence && !inList && !NOT_PROSE.test(prev)) {
        out.push('')
        changed = true
        blockStart = true
      }
      if (blockStart) inList = LIST_ITEM.test(line)
    }
    out.push(line)
    prev = line
    prevFence = isFence
  }
  return changed ? out.join('\n') : text
}
