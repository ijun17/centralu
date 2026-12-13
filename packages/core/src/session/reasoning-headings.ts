const MASK = /[\p{N}\-_@/+=#]/u
const JOIN = /(\*\*[^*\n]*?)([^*\n])\*\*(?=\*\*([^\s*]))/gu

export function splitRunTogetherHeadings(text: string): string {
  if (!text.includes('****')) return text
  let fence = ''
  return text
    .split('\n')
    .map((line) => {
      const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? ''
      if (fence || mark) {
        if (!fence) fence = mark
        else if (mark[0] === fence[0] && mark.length >= fence.length) fence = ''
        return line
      }
      return line
        .split(/((`+)[^`]*?\2)/)
        .map((p, i) => (i % 3 ? (i % 3 === 1 ? p : '') : p.replace(JOIN, (all, a: string, z: string, n: string) => (MASK.test(z) || MASK.test(n) ? all : `${a}${z}**\n\n`))))
        .join('')
    })
    .join('\n')
}
