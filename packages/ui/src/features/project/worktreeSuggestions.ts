export function installCommandFor(rootFileNames: readonly string[]): string | null {
  const has = (n: string) => rootFileNames.includes(n)
  if (has('pnpm-lock.yaml')) return 'pnpm install'
  if (has('yarn.lock')) return 'yarn install'
  if (has('bun.lock') || has('bun.lockb')) return 'bun install'
  if (has('package-lock.json') || has('npm-shrinkwrap.json')) return 'npm ci'
  return null
}

export function envFilesOf(ignoredPaths: readonly string[]): string[] {
  return ignoredPaths.filter((p) => /^\.env(\.|$)/.test(p))
}
