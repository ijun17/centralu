type DiffRowKind = 'file' | 'add' | 'del' | 'hunk' | 'ctx'
export type DiffRow = { readonly kind: DiffRowKind; readonly marker: string; readonly body: string }

export type DiffPlace = {
  readonly file: string | null
  readonly label: string | null
  readonly line?: number
}

export function toDiffRow(line: string): DiffRow {
  const kind: DiffRowKind = line.startsWith('diff --git ')
    ? 'file'
    : line.startsWith('+') && !line.startsWith('+++')
      ? 'add'
      : line.startsWith('-') && !line.startsWith('---')
        ? 'del'
        : line.startsWith('@@')
          ? 'hunk'
          : 'ctx'
  const marked = kind === 'add' || kind === 'del'
  return { kind, marker: marked ? line.charAt(0) : '', body: marked ? line.slice(1) : line }
}

export function renderableDiffRows(diff: string): readonly DiffRow[] {
  return diff.split('\n').map(toDiffRow)
}

export function diffFileLabel(line: string): string {
  const paths = diffFilePaths(line)
  if (!paths) return line
  return paths.before === paths.after ? paths.after : `${paths.before} → ${paths.after}`
}

function diffFilePaths(line: string): { before: string; after: string } | null {
  const m = /^diff --git a\/(.*) b\/(.*)$/.exec(line)
  if (!m) return null
  return { before: m[1] ?? '', after: m[2] ?? '' }
}

function hunkNewStart(body: string): number | null {
  const m = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(body)
  return m ? Number(m[1]) : null
}

function onNewSide(row: DiffRow): boolean {
  if (row.kind === 'add') return true
  return row.kind === 'ctx' && !row.body.startsWith('\\ ')
}

export function diffPlaceAt(rows: readonly DiffRow[], index: number): DiffPlace {
  if (rows.length === 0) return { file: null, label: null }
  const at = Math.min(Math.max(index, 0), rows.length - 1)
  let newSide = 0
  let line: number | undefined
  let hunkSeen = false
  for (let i = at; i >= 0; i--) {
    const row = rows[i]!
    if (row.kind === 'file') {
      return { file: diffFilePaths(row.body)?.after ?? null, label: diffFileLabel(row.body), line }
    }
    if (hunkSeen) continue
    if (row.kind === 'hunk') {
      hunkSeen = true
      const start = hunkNewStart(row.body)
      if (start !== null) line = start + newSide
    } else if (i !== at && onNewSide(row)) newSide++
  }
  return { file: null, label: null, line }
}
