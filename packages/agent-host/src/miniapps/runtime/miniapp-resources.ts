import type { ListResourcesResult, ReadResourceResult } from '@modelcontextprotocol/client'
import { invalidReason, type AppEntry } from './miniapp-entry.js'
import type { AppLifecycle } from './miniapp-lifecycle.js'
import type { AppRef } from '../rules/ref.js'
import type { RuntimeTiming } from './runtime-types.js'
import { maskedError } from '../process/secrets.js'
import { AppUnavailableError } from '../rules/unavailable.js'
import { resourceUriOf } from '../rules/visibility.js'

export class AppResources {
  constructor(
    private readonly timing: RuntimeTiming,
    private readonly lifecycle: AppLifecycle,
    private readonly require: (ref: AppRef) => AppEntry,
  ) {}

  async readResource(ref: AppRef, uri: string): Promise<ReadResourceResult> {
    const e = this.require(ref)
    return this.lifecycle.use(e, async (proc) => {
      try {
        return await proc.client.readResource({ uri }, { timeout: this.timing.connectTimeoutMs })
      } catch (err) {
        throw maskedError(err, (t) => proc.log.mask(t))
      }
    })
  }

  async listResources(ref: AppRef, maxPages = 20): Promise<ListResourcesResult['resources']> {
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

  async homeView(ref: AppRef): Promise<{ tool: string; resourceUri: string }> {
    const e = this.require(ref)
    if (!e.manifest) throw new AppUnavailableError(invalidReason(e))
    const home = e.manifest.home
    if (!home) throw new AppUnavailableError('This mini app has no screen: its manifest names no home tool')
    const all = await this.lifecycle.use(e, async () => e.life.tools ?? [])
    const found = all.find((t) => t.tool.name === home)
    if (!found) throw new AppUnavailableError(`This mini app has no screen: its home tool "${home}" is not in its tool list`)
    const ui = resourceUriOf(found.tool)
    if (ui.error) throw new AppUnavailableError(`This mini app's screen is declared wrong: ${ui.error}`)
    if (!ui.uri) throw new AppUnavailableError(`This mini app has no screen: its home tool "${home}" declares no _meta.ui.resourceUri`)
    return { tool: home, resourceUri: ui.uri }
  }
}
