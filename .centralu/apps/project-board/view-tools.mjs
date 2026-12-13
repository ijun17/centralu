import { centralu, z } from './runtime/centralu-app-runtime.mjs'
import { board, columns, refreshInput, where } from './board.mjs'
import { config } from './config.mjs'
import { forView } from './handlers.mjs'
import { answer } from './reply.mjs'

export const UI = 'ui://project-board/index.html'

export const VIEW_CSP = { resourceDomains: ['https://github.com', 'https://*.githubusercontent.com'] }

export function viewResource(server, name, uri, file, meta) {
  const withMeta = {
    registerResource: (n, u, cfg, read) =>
      server.registerResource(n, u, { ...cfg, _meta: meta }, async (...a) => {
        const r = await read(...a)
        return { ...r, contents: r.contents.map((c) => ({ ...c, _meta: { ...c._meta, ...meta } })) }
      }),
  }
  return centralu.uiResource(withMeta, name, uri, file)
}

export const tools = {
  show: {
    config: {
      title: 'Show the board',
      description: 'Open the board and return the project, its Status/Priority/Area options and its items.',
      inputSchema: z.object({ refresh: refreshInput }),
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: { ui: { resourceUri: UI, visibility: ['app'] } },
    },
    handler: forView(async ({ refresh }) => {
      const b = await board({ fresh: refresh === true })
      return answer(`${b.items.length} items. ${where(b)}.`, {
        ok: true,
        project: b.project,
        repository: config.repository,
        columns: columns(b),
        decisionStatus: config.decisionStatus,
        options: { status: b.fields.status.options.map((o) => o.name), priority: b.fields.priority.options.map((o) => o.name), area: b.fields.area.options.map((o) => o.name) },
        items: b.items,
        fetchedAt: b.fetchedAt,
      })
    }),
  },
}
