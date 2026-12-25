import type { RpcParams } from '@cc/protocol'
import { spliced, tagsOf, type Tag, type Written } from './html-text.js'

export type ReportMode = NonNullable<RpcParams<'reports.frame'>['mode']>

const MODE_QUERY = /\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi

const BOTH_MODES = String.raw`(?:light\s+dark|dark\s+light)(?![\w-])`

const BOTH_DECLARED = new RegExp(String.raw`(?<![\w-])(color-scheme\s*:\s*)${BOTH_MODES}`, 'gi')

const BOTH_NAMED = new RegExp(String.raw`(?<![\w-])${BOTH_MODES}`, 'i')

function edited(html: string, edits: (tag: Tag) => Written[]): string {
  const changes: Written[] = []
  for (const tag of tagsOf(html)) changes.push(...edits(tag))
  return spliced(html, changes)
}

function withStyles({ name, attributes, plainText }: Tag, change: (css: string) => string): Written[] {
  const written: Written[] = []
  for (const [attribute, value] of attributes) if (attribute === 'style' || attribute === 'media') written.push(value)
  if (name === 'style') written.push(plainText)
  return written.map((each) => ({ ...each, value: change(each.value) }))
}

function isSchemeMeta({ name, attributes }: Tag): boolean {
  return name === 'meta' && attributes.get('name')?.value.toLowerCase() === 'color-scheme'
}

export function inMode(html: string, mode: ReportMode): string {
  const settled = (css: string) =>
    css.replace(MODE_QUERY, (_, asked: string) => (asked.toLowerCase() === mode ? '(min-width: 0px)' : '(max-width: 0px)')).replace(BOTH_DECLARED, `$1${mode}`)
  return edited(html, (tag) => {
    const content = isSchemeMeta(tag) && tag.attributes.get('content')
    return content ? [{ ...content, value: content.value.replace(BOTH_NAMED, mode) }] : withStyles(tag, settled)
  })
}
