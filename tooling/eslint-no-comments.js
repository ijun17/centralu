const MESSAGE = 'a comment: say it with a name, or with a test that fails without the handling and whose title says why (#2866)'

const DIRECTIVES = [/^\/\s*<reference\s+(?:types|path|lib)=["'][^"']+["']\s*\/>\s*$/, /^\s*@vite-ignore\s*$/]

const isDirective = (comment) => comment.type === 'Shebang' || DIRECTIVES.some((re) => re.test(comment.value))

const OPENERS = new Set(['{', '(', '['])
const CLOSERS = new Set(['}', ')', ']'])

function lineStart(text, at) {
  const i = text.lastIndexOf('\n', at - 1)
  return i + 1
}

function lineEnd(text, at) {
  const i = text.indexOf('\n', at)
  return i < 0 ? text.length : i
}

const blank = (text, from, to) => /^[ \t\r]*$/.test(text.slice(from, to))

function ownLineGroups(source, comments) {
  const groups = []
  for (const c of comments) {
    const before = source.getTokenBefore(c, { includeComments: true })
    const after = source.getTokenAfter(c, { includeComments: true })
    const own = (!before || before.loc.end.line < c.loc.start.line) && (!after || after.loc.start.line > c.loc.end.line)
    const last = groups.at(-1)
    if (own && last?.own && last.end.loc.end.line + 1 >= c.loc.start.line && last.end === before) last.end = c
    else groups.push({ own, start: c, end: c })
  }
  return groups
}

function jsxContainer(source, comment) {
  const node = source.getNodeByRangeIndex(comment.range[0])
  if (node?.type === 'JSXEmptyExpression') return source.getNodeByRangeIndex(node.range[0] - 1)
  if (node?.type === 'JSXExpressionContainer' && node.expression.type === 'JSXEmptyExpression') return node
  return null
}

function textAround(container) {
  const siblings = container.parent?.children ?? []
  const at = siblings.indexOf(container)
  const visible = (node) => node?.type === 'JSXText' && node.value.trim() !== ''
  return visible(siblings[at - 1]) && visible(siblings[at + 1])
}

function removalOf(source, group) {
  const text = source.text
  const jsx = group.start === group.end ? jsxContainer(source, group.start) : null
  const inJsx = jsx?.type === 'JSXExpressionContainer'
  const [from, to] = inJsx ? jsx.range : [group.start.range[0], group.end.range[1]]
  const startOfLine = lineStart(text, from)
  const endOfLine = lineEnd(text, to)
  const alone = blank(text, startOfLine, from) && blank(text, to, endOfLine)
  if (inJsx && alone && textAround(jsx)) return null
  if (!inJsx && text.slice(from, to).includes('\n') && !blank(text, to, endOfLine)) {
    let s = from
    while (s > 0 && /[ \t]/.test(text[s - 1])) s--
    let e = to
    while (e < endOfLine && /[ \t]/.test(text[e])) e++
    return [s, e, blank(text, startOfLine, from) ? '' : '\n']
  }
  if (!alone) {
    const before = text[from - 1]
    const after = text[to]
    if (/[ \t]/.test(before ?? '')) {
      let s = from
      while (s > startOfLine && /[ \t]/.test(text[s - 1])) s--
      return [s === startOfLine ? from : s, to]
    }
    if (/[ \t]/.test(after ?? '')) {
      let e = to
      while (e < endOfLine && /[ \t]/.test(text[e])) e++
      return [from, e]
    }
    const tokenBefore = source.getTokenBefore({ range: [from, to] })
    const tokenAfter = source.getTokenAfter({ range: [from, to] })
    const glued = !inJsx && tokenBefore && tokenAfter && tokenBefore.range[1] === from && tokenAfter.range[0] === to
    return glued ? [from, to, ' '] : [from, to]
  }
  const prevToken = source.getTokenBefore({ range: [from, to] })
  const nextToken = source.getTokenAfter({ range: [from, to] })
  if (prevToken && nextToken && prevToken.value === '{' && nextToken.value === '}' && prevToken.loc.end.line < nextToken.loc.start.line) {
    const between = text.slice(prevToken.range[1], nextToken.range[0])
    if (between.trim() === text.slice(from, to).trim()) return [prevToken.range[1], nextToken.range[0]]
  }
  let s = startOfLine
  let e = endOfLine < text.length ? endOfLine + 1 : endOfLine
  const prevLineStart = s > 0 ? lineStart(text, s - 1) : -1
  const prevBlank = prevLineStart >= 0 && blank(text, prevLineStart, s - 1)
  const nextLineEnd = e < text.length ? lineEnd(text, e) : -1
  const nextBlank = nextLineEnd >= 0 && blank(text, e, nextLineEnd)
  const prevOpens = prevLineStart >= 0 && OPENERS.has(text.slice(prevLineStart, s - 1).trimEnd().at(-1))
  const nextCloses = nextLineEnd >= 0 && CLOSERS.has(text.slice(e, nextLineEnd).trimStart()[0])
  if (nextBlank && (s === 0 || prevBlank || prevOpens)) e = nextLineEnd < text.length ? nextLineEnd + 1 : nextLineEnd
  else if (prevBlank && (nextCloses || e >= text.length)) s = prevLineStart
  return [s, e]
}

export const noComments = {
  meta: { type: 'problem', fixable: 'code', docs: { description: 'guard/no-comments' }, messages: { comment: MESSAGE }, schema: [] },
  create(context) {
    const source = context.sourceCode
    return {
      Program() {
        const comments = source.getAllComments().filter((c) => !isDirective(c))
        for (const group of ownLineGroups(source, comments)) {
          const removal = removalOf(source, group)
          context.report({
            loc: { start: group.start.loc.start, end: group.end.loc.end },
            messageId: 'comment',
            fix: removal && ((fixer) => fixer.replaceTextRange([removal[0], removal[1]], removal[2] ?? '')),
          })
        }
      },
    }
  },
}
