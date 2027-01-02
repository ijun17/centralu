import { fileURLToPath } from 'node:url'

const REPO = new URL('../', import.meta.url)
const r = (p: string) => fileURLToPath(new URL(p, REPO))

export function aliases(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, r(v)])),
    '@cc/protocol/client': r('packages/protocol/src/client.ts'),
    '@cc/protocol/page-names': r('packages/protocol/src/page-names/index.ts'),
    '@cc/protocol/sidebar-layout': r('packages/protocol/src/sidebar-layout/index.ts'),
    '@cc/protocol': r('packages/protocol/src/index.ts'),
    '@cc/common': r('packages/common/src/index.ts'),
    '@cc/core': r('packages/core/src/index.ts'),
    '@cc/platform/ports': r('packages/platform/src/ports/index.ts'),
    '@cc/platform/web': r('packages/platform/src/web/index.ts'),
    '@cc/platform/mock': r('packages/platform/src/mock/index.ts'),
    '@cc/ui': r('packages/ui/src/index.ts'),
  }
}
