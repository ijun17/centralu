import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const HOST_NODE_FLAGS = ['--max-semi-space-size=1']

export async function bundleHostScript({ root, outfile, buildId }) {
  await build({
    entryPoints: [join(root, 'packages/agent-host/src/main.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    minifyWhitespace: true,
    external: ['better-sqlite3', 'node-pty'],
    alias: {
      '@cc/protocol': join(root, 'packages/protocol/src/index.ts'),
      '@cc/common': join(root, 'packages/common/src/index.ts'),
    },
    define: {
      __CC_BUILD__: JSON.stringify(buildId),
    },
    banner: {
      js: "import { createRequire as __cr } from 'node:module';const require = __cr(import.meta.url);",
    },
    logLevel: 'warning',
  })
}

function protocolVersion(root) {
  const src = readFileSync(join(root, 'packages/protocol/src/envelope.ts'), 'utf8')
  const m = /export const PROTOCOL_VERSION = (\d+)/.exec(src)
  if (!m) throw new Error('could not find PROTOCOL_VERSION in packages/protocol/src/envelope.ts')
  return Number(m[1])
}

function minPeerVersion(root) {
  const src = readFileSync(join(root, 'packages/protocol/src/semver.ts'), 'utf8')
  const m = /export const MIN_SUPPORTED_VERSION = '([^']+)'/.exec(src)
  if (!m) throw new Error('could not find MIN_SUPPORTED_VERSION in packages/protocol/src/semver.ts')
  return m[1]
}

export function bundleInfoText({ root, buildId }) {
  return (
    JSON.stringify(
      {
        commit: buildId,
        protocolVersion: protocolVersion(root),
        minPeerVersion: minPeerVersion(root),
        hostProof: 1,
        tokenOnStdin: 1,
        verifiers: 1,
        keyPairing: 1,
        builtAt: new Date().toISOString(),
        runtime: 'system-node',
        nodeFlags: HOST_NODE_FLAGS,
        platform: process.platform,
        arch: process.arch,
      },
      null,
      2,
    ) + '\n'
  )
}
