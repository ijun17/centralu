import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

export type MarkdownSplit = {
  readonly text: string
  readonly blocks: readonly string[]
  readonly tailStart: number
  readonly scannedTo: number
  readonly whole: boolean
}

const parser = unified().use(remarkParse).use(remarkGfm).freeze()

const holdsDefinition = (node: Block): boolean =>
  node.type === 'definition' || node.type === 'footnoteDefinition' || ('children' in node && node.children.some(holdsDefinition))

const defines = (text: string): boolean => text.includes(']:') && parser.parse(text).children.some(holdsDefinition)

export function wholeSplit(text: string, whole = defines(text)): MarkdownSplit {
  return { text, blocks: [], tailStart: 0, scannedTo: text.length, whole }
}

export function advanceSplit(prev: MarkdownSplit | null, text: string): MarkdownSplit {
  if (!prev) return wholeSplit(text)
  if (prev.text === text) return prev
  if (!text.startsWith(prev.text)) return wholeSplit(text)
  if (prev.whole || defines(text.slice(prev.tailStart))) return wholeSplit(text, true)
  if (!text.includes('\n', prev.scannedTo)) return { ...prev, text }
  const { starts, children } = topLevel(text, prev.tailStart)
  const keep = closedUpTo(text, prev.tailStart, starts, children)
  if (keep === 0) return { ...prev, text, scannedTo: text.length }
  const blocks = [...prev.blocks, text.slice(prev.tailStart, starts[keep])]
  return { text, blocks, tailStart: starts[keep]!, scannedTo: text.length, whole: false }
}

export function piecesOf(split: MarkdownSplit): string[] {
  return split.blocks.length ? [...split.blocks, split.text.slice(split.tailStart)] : [split.text]
}

type Block = ReturnType<typeof parser.parse>['children'][number]

function topLevel(text: string, from: number): { starts: number[]; children: Block[] } {
  const slice = text.slice(from)
  const starts: number[] = []
  const children: Block[] = []
  for (const child of parser.parse(slice).children) {
    const offset = child.position?.start.offset
    if (offset === undefined) break
    starts.push(from + slice.lastIndexOf('\n', offset - 1) + 1)
    children.push(child)
  }
  return { starts, children }
}

function closedUpTo(text: string, from: number, starts: number[], children: Block[]): number {
  let keep = starts.length - 1
  if (keep > 0 && !text.includes('\n', starts[keep])) keep--
  for (; keep > 0; keep--) {
    const before = children[keep - 1]!
    const end = before.position?.end.offset
    if (end === undefined || !endsCleanly(before, text.slice(starts[keep - 1]))) continue
    if (!/\n[ \t]*\n/.test(text.slice(from + end, starts[keep]))) continue
    if (!sameBlocks(parser.parse(text.slice(starts[keep])).children, children.slice(keep))) continue
    if (sameBlocks(parser.parse(text.slice(from, starts[keep])).children, children.slice(0, keep))) return keep
  }
  return 0
}

function endsCleanly(block: Block, source: string): boolean {
  if (block.type === 'code') return /^ {0,3}(`{3,}|~{3,})/.test(source)
  return block.type === 'paragraph' || block.type === 'heading' || block.type === 'thematicBreak' || block.type === 'table'
}

function sameBlocks(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a).filter((k) => k !== 'position')
  const kb = Object.keys(b).filter((k) => k !== 'position')
  if (ka.length !== kb.length) return false
  return ka.every((k) => sameBlocks((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}
