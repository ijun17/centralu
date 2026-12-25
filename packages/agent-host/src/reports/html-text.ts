const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? whole
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
  })
}

const COMMENT_OR_TAG = /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(\/?[a-z][^\s/>]*)/gi

const ATTRIBUTE = /[\s/]*([^\s/>=][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\s"'>][^\s>]*)))?/dy

const TEXT_ENDS: Record<string, RegExp> = { script: /<\/script(?=[\s/>])|$/gi, style: /<\/style(?=[\s/>])|$/gi, textarea: /<\/textarea(?=[\s/>])|$/gi, title: /<\/title(?=[\s/>])|$/gi }

export type Written = { value: string; from: number; to: number }

export type Tag = { name: string; attributes: ReadonlyMap<string, Written>; plainText: Written }

export function* tagsOf(html: string): Generator<Tag> {
  const next = new RegExp(COMMENT_OR_TAG)
  for (let m = next.exec(html); m; m = next.exec(html)) {
    const name = m[1]?.toLowerCase()
    if (!name) continue
    const { end, attributes } = attributesFrom(html, next.lastIndex)
    next.lastIndex = endOfText(html, name, end)
    yield { name, attributes, plainText: writtenAt(html, end, next.lastIndex) }
  }
}

function writtenAt(html: string, from: number, to: number): Written {
  return { value: html.slice(from, to), from, to }
}

function endOfText(html: string, tag: string, from: number): number {
  const ends = Object.hasOwn(TEXT_ENDS, tag) ? TEXT_ENDS[tag] : undefined
  if (!ends) return from
  ends.lastIndex = from
  return ends.exec(html)?.index ?? html.length
}

function attributesFrom(html: string, start: number): { end: number; attributes: Map<string, Written> } {
  const attribute = new RegExp(ATTRIBUTE)
  attribute.lastIndex = start
  let end = start
  const attributes = new Map<string, Written>()
  for (let a = attribute.exec(html); a; a = attribute.exec(html)) {
    end = attribute.lastIndex
    const name = a[1]?.toLowerCase()
    if (!name || attributes.has(name)) continue
    const [from, to] = a.indices?.[2] ?? a.indices?.[3] ?? a.indices?.[4] ?? [end, end]
    attributes.set(name, writtenAt(html, from, to))
  }
  return { end, attributes }
}

export function spliced(html: string, changes: Iterable<Written>): string {
  const parts: string[] = []
  let done = 0
  for (const { value, from, to } of changes) {
    parts.push(html.slice(done, from), value)
    done = to
  }
  return parts.join('') + html.slice(done)
}
