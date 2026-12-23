import { ResourceNotFoundError, ResourceTemplate, type McpServer, type ReadResourceResult } from '@modelcontextprotocol/server'
import type { ResourceDoor } from './port.js'
import type { ResourceData } from './reader.js'
import { GIT_TEMPLATE, gitUri, SESSIONS_URI, TRANSCRIPT_TEMPLATE } from './uris.js'

const JSON_TYPE = 'application/json'

const contents = (uri: URL, data: ResourceData | null): ReadResourceResult => {
  if (!data) throw new ResourceNotFoundError(uri.href)
  return { contents: [{ uri: uri.href, mimeType: JSON_TYPE, text: JSON.stringify(data) }] }
}

export function serveResources(server: McpServer, door: ResourceDoor, era: 'legacy' | 'modern'): (uri: string) => void {
  server.registerResource(
    'sessions',
    SESSIONS_URI,
    { description: 'The sessions of the projects this mini app is used in; archived ones are left out', mimeType: JSON_TYPE },
    (uri) => contents(uri, door.sessions()),
  )
  server.registerResource(
    'transcript',
    new ResourceTemplate(TRANSCRIPT_TEMPLATE, { list: undefined }),
    { description: "One session's conversation, by the session's id", mimeType: JSON_TYPE },
    (uri, { id }) => contents(uri, door.transcript(String(id))),
  )
  server.registerResource(
    'git',
    new ResourceTemplate(GIT_TEMPLATE, { list: () => ({ resources: door.projects().map((p) => ({ uri: gitUri(p.id), name: p.name })) }) }),
    { description: "A project's git branch and changed files, by the project's id", mimeType: JSON_TYPE },
    async (uri, { project }) => contents(uri, await door.git(String(project))),
  )
  const wanted = new Set<string>()
  if (era === 'legacy') {
    server.server.setRequestHandler('resources/subscribe', ({ params }) => {
      wanted.add(params.uri)
      return {}
    })
    server.server.setRequestHandler('resources/unsubscribe', ({ params }) => {
      wanted.delete(params.uri)
      return {}
    })
  }
  const due = new Set<string>()
  let sending = false
  const send = async () => {
    if (sending) return
    sending = true
    for (const uri of due) {
      due.delete(uri)
      await server.server.sendResourceUpdated({ uri }).catch(() => {})
    }
    sending = false
  }
  return (uri) => {
    if (era === 'legacy' && !wanted.has(uri)) return
    due.add(uri)
    void send()
  }
}
