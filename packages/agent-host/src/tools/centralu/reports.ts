import { z } from 'zod'
import { REPORTS_FOLDER } from '../../adapters/contract/system-prompt.js'
import { shown, shownPath } from '../../kernel/place-labels.js'
import { plainQuoted } from '../../kernel/tool-answers.js'
import type { HousekeepingTexts } from '../../sessions/archive/index.js'
import { minuteText } from '../../timing.js'
import { command, flowAnswer } from './command.js'

export const REPORTS = [
  command('reports', {
    name: 'list_reports',
    about:
      'Lists the HTML reports here and on linked machines: title, file and date. Reads only. ' +
      `Make one yourself: one self-contained HTML file (inline CSS, images as data URLs) at ${REPORTS_FOLDER}/<YYYY-MM-DD>-<name>/index.html; writing the same folder again updates it. ` +
      "Linking the file in your reply shows a card under the reply, and the person's Report view lists it with a preview.",
    tags: ['document', 'publish', 'artifact', 'chart', 'page'],
    args: z.object({}),
    run: (_a, ctx) => flowAnswer(ctx.housekeeping.listReports()),
  }),
]

export const REPORT_HOUSEKEEPING_TEXTS = {
  reports: (rows, more) => {
    if (!rows.length) return 'No report yet, here or on a linked machine.'
    const lines = rows.map((r) => `- ${plainQuoted(r.title, 120)}: ${shownPath(r.path)}, updated ${minuteText(r.modifiedAt)} UTC${r.machine ? `, on ${shown(r.machine)}` : ''}`)
    return ['The reports, newest first:', ...lines, ...(more > 0 ? [`- and ${more} more`] : [])].join('\n')
  },
} satisfies Partial<HousekeepingTexts>
