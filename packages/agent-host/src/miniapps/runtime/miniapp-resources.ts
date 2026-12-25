import type { ListResourcesResult, ReadResourceResult } from '@modelcontextprotocol/client'
import { invalidReason, type MiniappEntry } from './miniapp-entry.js'
import type { MiniappLifecycle } from './miniapp-lifecycle.js'
import type { MiniappRef } from '../rules/ref.js'
import type { RuntimeTiming } from './runtime-types.js'
import { isTooLarge, resourceTooLarge } from '../process/large-answer.js'
import { maskedError } from '../process/secrets.js'
import { MiniappUnavailableError } from '../rules/unavailable.js'
import { resourceUriOf } from '../rules/visibility.js'

export class MiniappResourceReads {
  constructor(
    private readonly timing: RuntimeTiming,
    private readonly lifecycle: MiniappLifecycle,
    private readonly require: (ref: MiniappRef) => MiniappEntry,
  ) {}

  async readResource(ref: MiniappRef, uri: string): Promise<ReadResourceResult> {
    const e = this.require(ref)
    return this.lifecycle.use(e, async (proc) => {
      try {
        return await proc.client.readResource({ uri }, { timeout: this.timing.connectTimeoutMs })
      } catch (err) {
        throw maskedError(isTooLarge(err) ? new Error(resourceTooLarge(uri)) : err, (t) => proc.log.mask(t))
      }
    })
  }

  async listResources(ref: MiniappRef, maxPages = 20): Promise<ListResourcesResult['resources']> {
    const e = this.require(ref)
    return this.lifecycle.use(e, async (proc) => {
      const out: ListResourcesResult['resources'] = []
      let cursor: string | undefined
      for (let page = 0; page < maxPages; page++) {
        const r = await proc.client.listResources(cursor ? { cursor } : {}, { timeout: this.timing.connectTimeoutMs }).catch((err: unknown) => {
          throw maskedError(err, (t) => proc.log.mask(t))
        })
        out.push(...r.resources)
        cursor = r.nextCursor
        if (!cursor) break
      }
      return out
    })
  }

  async homeView(ref: MiniappRef): Promise<{ tool: string; resourceUri: string }> {
    const e = this.require(ref)
    if (!e.manifest) throw new MiniappUnavailableError(invalidReason(e))
    const home = e.manifest.home
    if (!home) throw new MiniappUnavailableError('This mini app has no screen: its manifest names no home tool')
    const all = await this.lifecycle.use(e, async () => e.life.tools ?? [])
    const found = all.find((t) => t.tool.name === home)
    if (!found) throw new MiniappUnavailableError(`This mini app has no screen: its home tool "${home}" is not in its tool list`)
    const ui = resourceUriOf(found.tool)
    if (ui.error) throw new MiniappUnavailableError(`This mini app's screen is declared wrong: ${ui.error}`)
    if (!ui.uri) throw new MiniappUnavailableError(`This mini app has no screen: its home tool "${home}" declares no _meta.ui.resourceUri`)
    return { tool: home, resourceUri: ui.uri }
  }
}
