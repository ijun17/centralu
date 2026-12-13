import { openProbe } from './codex-probe-kit.mjs'

const { client } = await openProbe('cc-codex-models-')
try {
  const answer = await client.request<{ data?: { id?: string; model?: string; multiAgentVersion?: string | null; hidden?: boolean }[] }>('model/list', { includeHidden: true, limit: 100 })
  for (const m of answer.data ?? []) console.log(`${m.id ?? m.model}  multiAgentVersion=${String(m.multiAgentVersion ?? null)}${m.hidden ? '  (hidden)' : ''}`)
} finally {
  await client.dispose()
}
